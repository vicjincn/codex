import { randomUUID } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";

const MAX_REQUEST_BYTES = 512 * 1024;

type ResponsesBridgeOptions = {
  baseUrl: string;
  apiKey: string;
  model: string;
  accessToken?: string;
  createResponseId?: () => string;
  fetchFn?: typeof fetch;
};

type ChatToolCall = {
  id: string;
  name: string;
  arguments: string;
};

type ChatDelta = {
  content?: string;
  toolCalls?: Array<{
    index: number;
    id?: string;
    name?: string;
    arguments?: string;
  }>;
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
      const messages = messagesFor(body);
      const responseId = createResponseId();
      const tools = toolsFor(body);
      const upstreamBody = {
        model: options.model,
        messages,
        ...(tools.length ? { tools } : {}),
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

      await projectUpstream(upstream.body, response, responseId);
    } catch (error) {
      if (!response.headersSent) {
        sendJson(response, 400, {
          error: { message: "Invalid Responses request" },
        });
        return;
      }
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
): Promise<void> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const toolCalls = new Map<number, ChatToolCall>();
  let pending = "";
  let text = "";
  const messageId = `msg_${randomUUID()}`;
  let messageStarted = false;
  let completed = false;

  while (!completed) {
    const next = await reader.read();
    pending += decoder.decode(next.value, { stream: !next.done });
    const records = pending.split(/\r?\n\r?\n/u);
    pending = records.pop() ?? "";
    for (const record of records) {
      const done = projectRecord(record, response, toolCalls, (delta) => {
        if (!messageStarted) {
          messageStarted = true;
          writeEvent(response, assistantMessageAddedEvent(messageId));
        }
        text += delta;
      });
      if (done) {
        completed = true;
        await reader.cancel();
        break;
      }
    }
    if (next.done) {
      break;
    }
  }

  if (pending) {
    completed ||= projectRecord(pending, response, toolCalls, (delta) => {
      if (!messageStarted) {
        messageStarted = true;
        writeEvent(response, assistantMessageAddedEvent(messageId));
      }
      text += delta;
    });
  }
  if (!completed) {
    throw new Error(
      "The configured model provider closed its stream unexpectedly",
    );
  }

  if (text) {
    writeEvent(response, assistantMessageEvent(messageId, text));
  }
  for (const toolCall of toolCalls.values()) {
    if (!toolCall.id || !toolCall.name) {
      throw new Error(
        "The configured model provider returned an incomplete tool call",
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
}

function projectRecord(
  record: string,
  response: ServerResponse,
  toolCalls: Map<number, ChatToolCall>,
  onText: (delta: string) => void,
): boolean {
  for (const line of record.split(/\r?\n/u)) {
    if (!line.startsWith("data:")) {
      continue;
    }
    const payload = line.slice("data:".length).trim();
    if (payload === "[DONE]") {
      return true;
    }
    const delta = deltaFor(payload);
    if (!delta) {
      continue;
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
        id: call.id ?? current.id,
        name: call.name ?? current.name,
        arguments: `${current.arguments}${call.arguments ?? ""}`,
      });
    }
  }
  return false;
}

function deltaFor(payload: string): ChatDelta | undefined {
  try {
    const value: unknown = JSON.parse(payload);
    if (!isRecord(value) || !Array.isArray(value.choices)) {
      return undefined;
    }
    const choice = value.choices[0];
    if (!isRecord(choice) || !isRecord(choice.delta)) {
      return undefined;
    }
    const toolCalls = Array.isArray(choice.delta.tool_calls)
      ? choice.delta.tool_calls
          .map(chatToolCallDelta)
          .filter(
            (call): call is NonNullable<ReturnType<typeof chatToolCallDelta>> =>
              Boolean(call),
          )
      : undefined;
    return {
      ...(typeof choice.delta.content === "string"
        ? { content: choice.delta.content }
        : {}),
      ...(toolCalls?.length ? { toolCalls } : {}),
    };
  } catch {
    return undefined;
  }
}

function chatToolCallDelta(
  value: unknown,
):
  | { index: number; id?: string; name?: string; arguments?: string }
  | undefined {
  if (
    !isRecord(value) ||
    typeof value.index !== "number" ||
    !Number.isInteger(value.index)
  ) {
    return undefined;
  }
  const functionValue = isRecord(value.function) ? value.function : undefined;
  return {
    index: value.index,
    ...(typeof value.id === "string" ? { id: value.id } : {}),
    ...(typeof functionValue?.name === "string"
      ? { name: functionValue.name }
      : {}),
    ...(typeof functionValue?.arguments === "string"
      ? { arguments: functionValue.arguments }
      : {}),
  };
}

function messagesFor(value: unknown): Array<Record<string, unknown>> {
  if (!isRecord(value) || !Array.isArray(value.input)) {
    throw new Error("Responses input must be an array");
  }
  const messages: Array<Record<string, unknown>> = [];
  if (typeof value.instructions === "string" && value.instructions.trim()) {
    messages.push({ role: "system", content: value.instructions });
  }
  for (const item of value.input) {
    const message = chatMessageFor(item);
    if (message) {
      messages.push(message);
    }
  }
  if (!messages.length) {
    throw new Error("Responses input must contain text or a tool result");
  }
  return messages;
}

function chatMessageFor(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  if (value.type === "message" && typeof value.role === "string") {
    const content = textForContent(value.content);
    if (!content) {
      return undefined;
    }
    return {
      role: value.role === "developer" ? "system" : value.role,
      content,
    };
  }
  if (
    value.type === "function_call" &&
    typeof value.call_id === "string" &&
    typeof value.name === "string"
  ) {
    return {
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: value.call_id,
          type: "function",
          function: {
            name: value.name,
            arguments:
              typeof value.arguments === "string" ? value.arguments : "{}",
          },
        },
      ],
    };
  }
  if (
    value.type === "function_call_output" &&
    typeof value.call_id === "string"
  ) {
    return {
      role: "tool",
      tool_call_id: value.call_id,
      content: textForContent(value.output) ?? "",
    };
  }
  return undefined;
}

function textForContent(value: unknown): string | undefined {
  if (typeof value === "string") {
    return value;
  }
  if (!Array.isArray(value)) {
    return undefined;
  }
  const text = value
    .filter(isRecord)
    .map((part) => {
      if (typeof part.text === "string") {
        return part.text;
      }
      if (typeof part.content === "string") {
        return part.content;
      }
      return "";
    })
    .join("\n");
  return text || undefined;
}

function toolsFor(value: unknown): Array<Record<string, unknown>> {
  if (!isRecord(value) || !Array.isArray(value.tools)) {
    return [];
  }
  return value.tools.flatMap((tool) => {
    if (
      !isRecord(tool) ||
      tool.type !== "function" ||
      typeof tool.name !== "string"
    ) {
      return [];
    }
    return [
      {
        type: "function",
        function: {
          name: tool.name,
          ...(typeof tool.description === "string"
            ? { description: tool.description }
            : {}),
          ...(isRecord(tool.parameters) ? { parameters: tool.parameters } : {}),
        },
      },
    ];
  });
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
  return message.replace(/Bearer\s+[^\s]+/giu, "provider credential");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
