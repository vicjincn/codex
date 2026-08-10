import { randomUUID } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";

import { chatCompletionDeltaForRecord } from "./chat-completion-stream.js";
import {
  chatProviderProfileFor,
  type ChatProviderProfile,
} from "./chat-provider-profile.js";
import {
  chatMessagesForResponsesRequest,
  chatToolsForResponsesRequest,
} from "./responses-request.js";

const MAX_REQUEST_BYTES = 512 * 1024;
const MAX_UPSTREAM_STREAM_BYTES = 2 * 1024 * 1024;
const MAX_TOOL_CALLS = 128;
const MAX_TOOL_CALL_ARGUMENT_BYTES = 64 * 1024;
const MAX_RESPONSE_TEXT_BYTES = 64 * 1024;

export type BridgeDiagnostic =
  | {
      type: "response.completed";
      profile: ChatProviderProfile["name"];
      completion: "done-marker" | "finish-reason";
    }
  | {
      type: "response.failed";
      profile: ChatProviderProfile["name"];
      reason: "invalid-provider-stream" | "provider-unavailable";
    };

export type ResponsesBridgeOptions = {
  baseUrl: string;
  apiKey: string;
  model: string;
  profile?: ChatProviderProfile;
  onDiagnostic?: (diagnostic: BridgeDiagnostic) => void;
  accessToken?: string;
  createResponseId?: () => string;
  fetchFn?: typeof fetch;
};

type ChatToolCall = {
  id: string;
  name: string;
  arguments: string;
};

/**
 * Makes a Chat Completions-only model available to Codex as a local Responses
 * provider. The bridge is intentionally loopback-only; provider credentials
 * are consumed here and never sent to a browser client.
 */
export function createResponsesBridge(options: ResponsesBridgeOptions): Server {
  const fetchFn = options.fetchFn ?? fetch;
  const endpoint = endpointFor(options.baseUrl);
  const createResponseId =
    options.createResponseId ?? (() => `resp_${randomUUID()}`);
  const profile = options.profile ?? chatProviderProfileFor();

  return createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (request.method !== "POST" || url.pathname !== "/v1/responses") {
      sendJson(response, 404, { error: { message: "Not found" } });
      return;
    }
    if (
      options.accessToken &&
      request.headers.authorization !== `Bearer ${options.accessToken}`
    ) {
      sendJson(response, 401, { error: { message: "Unauthorized" } });
      return;
    }

    try {
      const body = await readJson(request);
      const messages = chatMessagesForResponsesRequest(body);
      const responseId = createResponseId();
      const tools = chatToolsForResponsesRequest(body);
      const upstreamBody = {
        model: options.model,
        messages,
        ...(profile.supportsTools && tools.length ? { tools } : {}),
        stream: true,
      };

      response.writeHead(200, {
        "Cache-Control": "no-cache, no-transform",
        "Connection": "keep-alive",
        "Content-Type": "text/event-stream; charset=utf-8",
      });
      writeEvent(response, {
        type: "response.created",
        response: { id: responseId },
      });

      const upstream = await fetchFn(endpoint, {
        method: "POST",
        headers: {
          "Accept": "text/event-stream",
          "Authorization": `Bearer ${options.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(upstreamBody),
      });
      if (!upstream.ok || !upstream.body) {
        throw new Error("The configured model provider did not open a stream");
      }

      const completion = await projectUpstream(
        upstream.body,
        response,
        responseId,
        profile,
      );
      reportDiagnostic(options.onDiagnostic, {
        type: "response.completed",
        profile: profile.name,
        completion,
      });
    } catch (error) {
      if (!response.headersSent) {
        sendJson(response, 400, {
          error: { message: "Invalid Responses request" },
        });
        return;
      }
      reportDiagnostic(options.onDiagnostic, {
        type: "response.failed",
        profile: profile.name,
        reason:
          error instanceof Error &&
          error.message ===
            "The configured model provider did not open a stream"
            ? "provider-unavailable"
            : "invalid-provider-stream",
      });
      writeEvent(response, {
        type: "response.failed",
        response: {
          error: {
            message:
              error instanceof Error
                ? safeErrorMessage(error.message)
                : "The configured model provider could not complete the request",
          },
        },
      });
    } finally {
      response.end();
    }
  });
}

async function projectUpstream(
  stream: ReadableStream<Uint8Array>,
  response: ServerResponse,
  responseId: string,
  profile: ChatProviderProfile,
): Promise<"done-marker" | "finish-reason"> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const toolCalls = new Map<number, ChatToolCall>();
  let pending = "";
  let text = "";
  let upstreamBytes = 0;
  const messageId = `msg_${randomUUID()}`;
  let messageStarted = false;
  let completion: "done-marker" | "finish-reason" | undefined;
  const appendText = (delta: string): void => {
    if (
      Buffer.byteLength(text) + Buffer.byteLength(delta) >
      MAX_RESPONSE_TEXT_BYTES
    ) {
      throw new Error("The configured model provider returned too much text");
    }
    if (!messageStarted) {
      messageStarted = true;
      writeEvent(response, assistantMessageAddedEvent(messageId));
    }
    text += delta;
  };

  while (!completion) {
    const next = await reader.read();
    upstreamBytes += next.value?.byteLength ?? 0;
    if (upstreamBytes > MAX_UPSTREAM_STREAM_BYTES) {
      throw new Error(
        "The configured model provider returned too much stream data",
      );
    }
    pending += decoder.decode(next.value, { stream: !next.done });
    const records = pending.split(/\r?\n\r?\n/u);
    pending = records.pop() ?? "";
    for (const record of records) {
      const recordCompletion = projectRecord(
        record,
        response,
        toolCalls,
        appendText,
      );
      if (recordCompletion) {
        completion = recordCompletion;
        await reader.cancel();
        break;
      }
    }
    if (next.done) {
      break;
    }
  }

  if (pending) {
    completion ??= projectRecord(pending, response, toolCalls, appendText);
  }
  if (!completion) {
    throw new Error(
      "The configured model provider closed its stream unexpectedly",
    );
  }

  if (text) {
    writeEvent(response, assistantMessageEvent(messageId, text));
  }
  if (!profile.supportsTools && toolCalls.size > 0) {
    throw new Error(
      "The configured model provider does not support tool calls",
    );
  }
  if (!profile.supportsParallelToolCalls && toolCalls.size > 1) {
    throw new Error(
      "The configured model provider does not support parallel tool calls",
    );
  }
  if (toolCalls.size > MAX_TOOL_CALLS) {
    throw new Error(
      "The configured model provider returned too many tool calls",
    );
  }
  for (const toolCall of toolCalls.values()) {
    if (!toolCall.id || !toolCall.name) {
      throw new Error(
        "The configured model provider returned an incomplete tool call",
      );
    }
    if (Buffer.byteLength(toolCall.arguments) > MAX_TOOL_CALL_ARGUMENT_BYTES) {
      throw new Error(
        "The configured model provider returned oversized tool call arguments",
      );
    }
    try {
      if (!isRecord(JSON.parse(toolCall.arguments))) {
        throw new Error("Tool call arguments must be an object");
      }
    } catch {
      throw new Error(
        "The configured model provider returned invalid tool call arguments",
      );
    }
    writeEvent(response, {
      type: "response.output_item.done",
      item: {
        type: "function_call",
        id: `fc_${randomUUID()}`,
        call_id: toolCall.id,
        name: toolCall.name,
        arguments: toolCall.arguments,
      },
    });
  }
  writeEvent(response, {
    type: "response.completed",
    response: {
      id: responseId,
      usage: {
        input_tokens: 0,
        input_tokens_details: null,
        output_tokens: 0,
        output_tokens_details: null,
        total_tokens: 0,
      },
    },
  });
  return completion;
}

function projectRecord(
  record: string,
  response: ServerResponse,
  toolCalls: Map<number, ChatToolCall>,
  onText: (delta: string) => void,
): "done-marker" | "finish-reason" | undefined {
  const delta = chatCompletionDeltaForRecord(record);
  if (!delta) {
    return undefined;
  }
  if (delta.content) {
    onText(delta.content);
    writeEvent(response, {
      type: "response.output_text.delta",
      delta: delta.content,
    });
  }
  for (const call of delta.toolCalls ?? []) {
    const current = toolCalls.get(call.index) ?? {
      id: "",
      name: "",
      arguments: "",
    };
    toolCalls.set(call.index, {
      id: call.id || current.id,
      name: call.name || current.name,
      arguments: `${current.arguments}${call.arguments ?? ""}`,
    });
  }
  return delta.completion;
}

function assistantMessageEvent(
  id: string,
  text: string,
): Record<string, unknown> {
  return {
    type: "response.output_item.done",
    item: {
      type: "message",
      role: "assistant",
      id,
      content: [{ type: "output_text", text }],
    },
  };
}

function assistantMessageAddedEvent(id: string): Record<string, unknown> {
  return {
    type: "response.output_item.added",
    item: {
      type: "message",
      role: "assistant",
      id,
      content: [{ type: "output_text", text: "" }],
    },
  };
}

function endpointFor(baseUrl: string): string {
  return `${baseUrl.replace(/\/$/u, "")}/chat/completions`;
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  let body = "";
  for await (const chunk of request) {
    body += String(chunk);
    if (Buffer.byteLength(body) > MAX_REQUEST_BYTES) {
      throw new Error("Responses request is too large");
    }
  }
  return JSON.parse(body);
}

function writeEvent(
  response: ServerResponse,
  event: Record<string, unknown>,
): void {
  response.write(`data: ${JSON.stringify(event)}\n\n`);
}

function sendJson(
  response: ServerResponse,
  status: number,
  body: unknown,
): void {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
  });
  response.end(JSON.stringify(body));
}

function safeErrorMessage(message: string): string {
  return message
    .replace(/Bearer\s+[^\s]+/giu, "provider credential")
    .replace(
      /\b(?:api[ _-]?key|token|authorization)\b\s*[:=]\s*\S+/giu,
      "provider credential",
    )
    .replace(/([?&](?:api[ _-]?key|token)=)[^&\s]+/giu, "$1provider credential")
    .slice(0, 500);
}

function reportDiagnostic(
  onDiagnostic: ResponsesBridgeOptions["onDiagnostic"],
  diagnostic: BridgeDiagnostic,
): void {
  try {
    onDiagnostic?.(diagnostic);
  } catch {
    // Diagnostics must never interrupt a model response.
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
