import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";

import { RunService } from "./run-service.js";

const MAX_BODY_BYTES = 64 * 1024;

export function createHttpServer(service: RunService): Server {
  return createServer(async (request, response) => {
    try {
      await handleRequest(service, request, response);
    } catch {
      sendJson(response, 400, { error: "Invalid product request" });
    }
  });
}

async function handleRequest(
  service: RunService,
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

  if (request.method === "GET" && url.pathname === "/api/skills") {
    const skills = await service.listSkills();
    sendJson(response, 200, { skills });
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

  sendJson(response, 404, { error: "Not found" });
}

function streamEvents(
  request: IncomingMessage,
  response: ServerResponse,
  service: RunService,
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

function parseCreateRunBody(value: unknown): {
  request: string;
  skillName?: string;
} {
  if (
    !isRecord(value) ||
    Object.keys(value).some((key) => key !== "request" && key !== "skillName")
  ) {
    throw new Error("Invalid create-run body");
  }
  if (typeof value.request !== "string") {
    throw new Error("Invalid request text");
  }
  if (value.skillName === undefined) {
    return { request: value.request };
  }
  if (
    typeof value.skillName !== "string" ||
    !/^[a-z0-9-]+$/u.test(value.skillName)
  ) {
    throw new Error("Invalid Skill name");
  }
  return { request: value.request, skillName: value.skillName };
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
