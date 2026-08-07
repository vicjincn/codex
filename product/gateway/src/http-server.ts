import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";

import type { BrowserRunService, StartRunInput } from "./run-service.js";

const MAX_BODY_BYTES = 64 * 1024;

export function createHttpServer(service: BrowserRunService): Server {
  return createServer(async (request, response) => {
    try {
      await handleRequest(service, request, response);
    } catch (error) {
      console.error(
        `Gateway product request failed: ${safeErrorMessage(error)}`,
      );
      sendJson(response, 400, { error: "Invalid product request" });
    }
  });
}

async function handleRequest(
  service: BrowserRunService,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  const runEventsMatch = url.pathname.match(
    /^\/api\/runs\/(run_[A-Za-z0-9_-]+)\/events$/u,
  );
  const runApprovalMatch = url.pathname.match(
    /^\/api\/runs\/(run_[A-Za-z0-9_-]+)\/approve$/u,
  );
  const runInterruptMatch = url.pathname.match(
    /^\/api\/runs\/(run_[A-Za-z0-9_-]+)\/interrupt$/u,
  );
  const conversationMatch = url.pathname.match(
    /^\/api\/conversations\/(conversation_[A-Za-z0-9_-]{20})$/u,
  );
  const conversationArchiveMatch = url.pathname.match(
    /^\/api\/conversations\/(conversation_[A-Za-z0-9_-]{20})\/archive$/u,
  );

  if (request.method === "GET" && url.pathname === "/api/skills") {
    const skills = await service.listSkills();
    sendJson(response, 200, { skills });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/conversations") {
    const conversations = await service.listConversations();
    sendJson(response, 200, { conversations });
    return;
  }

  const conversationId = conversationMatch?.[1];
  if (request.method === "GET" && typeof conversationId === "string") {
    const conversation = await service.readConversation(conversationId);
    sendJson(response, 200, { conversation });
    return;
  }

  if (request.method === "PATCH" && typeof conversationId === "string") {
    const body = await readJson(request);
    await service.renameConversation(conversationId, parseTitleBody(body));
    sendJson(response, 204);
    return;
  }

  const archiveConversationId = conversationArchiveMatch?.[1];
  if (request.method === "POST" && typeof archiveConversationId === "string") {
    await service.archiveConversation(archiveConversationId);
    sendJson(response, 204);
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/runs") {
    const body = await readJson(request);
    const run = await service.createRun(parseCreateRunBody(body));
    sendJson(response, 201, run);
    return;
  }

  const eventsRunId = runEventsMatch?.[1];
  if (request.method === "GET" && typeof eventsRunId === "string") {
    streamEvents(request, response, service, eventsRunId);
    return;
  }

  const approvalRunId = runApprovalMatch?.[1];
  if (request.method === "POST" && typeof approvalRunId === "string") {
    const body = await readJson(request);
    const approvalId = parseApprovalBody(body);
    await service.approve(approvalRunId, approvalId);
    sendJson(response, 204);
    return;
  }

  const interruptRunId = runInterruptMatch?.[1];
  if (request.method === "POST" && typeof interruptRunId === "string") {
    await service.interrupt(interruptRunId);
    sendJson(response, 204);
    return;
  }

  sendJson(response, 404, { error: "Not found" });
}

function streamEvents(
  request: IncomingMessage,
  response: ServerResponse,
  service: BrowserRunService,
  runId: string,
): void {
  response.writeHead(200, {
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
    "Content-Type": "text/event-stream; charset=utf-8",
  });
  for (const event of service.eventsFor(runId)) {
    writeSse(response, event);
    if (event.type === "run.completed") {
      response.end();
      return;
    }
  }
  const unsubscribe = service.subscribe(runId, (event) => {
    writeSse(response, event);
    if (event.type === "run.completed") {
      unsubscribe();
      response.end();
    }
  });
  request.on("close", unsubscribe);
}

function writeSse(response: ServerResponse, event: unknown): void {
  response.write(`event: run-event\ndata: ${JSON.stringify(event)}\n\n`);
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  let body = "";
  for await (const chunk of request) {
    body += String(chunk);
    if (Buffer.byteLength(body) > MAX_BODY_BYTES) {
      throw new Error("Request body is too large");
    }
  }
  return JSON.parse(body);
}

function parseCreateRunBody(value: unknown): StartRunInput {
  if (
    !isRecord(value) ||
    Object.keys(value).some(
      (key) =>
        key !== "request" && key !== "skillName" && key !== "conversationId",
    )
  ) {
    throw new Error("Invalid create-run body");
  }
  if (typeof value.request !== "string") {
    throw new Error("Invalid request text");
  }
  if (value.skillName !== undefined && !isSkillName(value.skillName)) {
    throw new Error("Invalid Skill name");
  }
  if (
    value.conversationId !== undefined &&
    !isConversationId(value.conversationId)
  ) {
    throw new Error("Invalid conversation ID");
  }
  return {
    request: value.request,
    ...(value.skillName === undefined ? {} : { skillName: value.skillName }),
    ...(value.conversationId === undefined
      ? {}
      : { conversationId: value.conversationId }),
  };
}

function isSkillName(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9-]+$/u.test(value);
}

function parseApprovalBody(value: unknown): string {
  if (
    !isRecord(value) ||
    Object.keys(value).some((key) => key !== "approvalId")
  ) {
    throw new Error("Invalid approval body");
  }
  if (typeof value.approvalId !== "string") {
    throw new Error("Invalid approval ID");
  }
  return value.approvalId;
}

function parseTitleBody(value: unknown): string {
  if (
    !isRecord(value) ||
    Object.keys(value).some((key) => key !== "title") ||
    typeof value.title !== "string"
  ) {
    throw new Error("Invalid conversation title");
  }
  return value.title;
}

function isConversationId(value: unknown): value is string {
  return (
    typeof value === "string" && /^conversation_[A-Za-z0-9_-]{20}$/u.test(value)
  );
}

function sendJson(
  response: ServerResponse,
  status: number,
  body?: unknown,
): void {
  if (body === undefined) {
    response.writeHead(status);
    response.end();
    return;
  }
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
  });
  response.end(JSON.stringify(body));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : "unknown error";
  return message
    .replace(/Bearer\s+[^\s]+/giu, "provider credential")
    .replace(/(?:[A-Za-z]:)?\/[\w./-]+/gu, "local path")
    .slice(0, 500);
}
