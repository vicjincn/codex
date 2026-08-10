import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";

import {
  parseRunAttachments,
  type BrowserRunService,
  type StartRunInput,
} from "./run-service.js";
import type { ProductStateStore } from "./product-state-store.js";
import type { RuntimeDiagnostic } from "./runtime-binary.js";
import { WorkspaceHttp } from "./workspace-http.js";

const MAX_BODY_BYTES = 64 * 1024;
const MAX_RUN_BODY_BYTES = 7 * 1024 * 1024;

type HttpServerOptions = {
  projectStore?: ProductStateStore;
  runtimeDiagnostic?: RuntimeDiagnostic;
};

export function createHttpServer(
  service: BrowserRunService,
  options: HttpServerOptions = {},
): Server {
  const workspaceHttp = options.projectStore
    ? new WorkspaceHttp(options.projectStore)
    : undefined;
  return createServer(async (request, response) => {
    try {
      await handleRequest(
        service,
        options.projectStore,
        options.runtimeDiagnostic,
        workspaceHttp,
        request,
        response,
      );
    } catch (error) {
      const safeMessage = safeErrorMessage(error);
      if (options.runtimeDiagnostic) {
        options.runtimeDiagnostic.lastError = safeMessage;
      }
      console.error(`Gateway product request failed: ${safeMessage}`);
      sendJson(response, 400, { error: "Invalid product request" });
    }
  });
}

async function handleRequest(
  service: BrowserRunService,
  projectStore: ProductStateStore | undefined,
  runtimeDiagnostic: RuntimeDiagnostic | undefined,
  workspaceHttp: WorkspaceHttp | undefined,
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
  const conversationOrganizationMatch = url.pathname.match(
    /^\/api\/conversations\/(conversation_[A-Za-z0-9_-]{20})\/organization$/u,
  );
  const projectMatch = url.pathname.match(
    /^\/api\/projects\/(project_[A-Za-z0-9_-]+)$/u,
  );
  const projectSelectMatch = url.pathname.match(
    /^\/api\/projects\/(project_[A-Za-z0-9_-]+)\/select$/u,
  );
  const projectConversationsMatch = url.pathname.match(
    /^\/api\/projects\/(project_[A-Za-z0-9_-]+)\/conversations$/u,
  );
  const projectCapabilitiesMatch = url.pathname.match(
    /^\/api\/projects\/(project_[A-Za-z0-9_-]+)\/capabilities$/u,
  );
  const projectMcpMatch = url.pathname.match(
    /^\/api\/projects\/(project_[A-Za-z0-9_-]+)\/mcp\/([A-Za-z0-9_-]{1,64})$/u,
  );
  const projectConversationSelectMatch = url.pathname.match(
    /^\/api\/projects\/(project_[A-Za-z0-9_-]+)\/conversations\/(conversation_[A-Za-z0-9_-]{20})\/select$/u,
  );

  if (workspaceHttp && (await workspaceHttp.handle(url, request, response))) {
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/runtime") {
    if (!runtimeDiagnostic) {
      sendJson(response, 503, { error: "Runtime diagnostic is unavailable" });
      return;
    }
    sendJson(response, 200, { runtime: runtimeDiagnostic });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/projects") {
    sendJson(response, 200, {
      state: requireProjectStore(projectStore).snapshot(),
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/projects") {
    const project = await requireProjectStore(projectStore).addProject(
      parseAddProjectBody(await readJson(request)),
    );
    sendJson(response, 201, { project });
    return;
  }

  if (request.method === "PUT" && url.pathname === "/api/projects/order") {
    await requireProjectStore(projectStore).reorderProjects(
      parseProjectOrderBody(await readJson(request)),
    );
    sendJson(response, 204);
    return;
  }

  const projectId = projectMatch?.[1];
  if (request.method === "PATCH" && typeof projectId === "string") {
    const updates = parseProjectPatchBody(await readJson(request));
    const store = requireProjectStore(projectStore);
    if (updates.name !== undefined) {
      await store.renameProject(projectId, updates.name);
    }
    if (updates.expanded !== undefined) {
      await store.setProjectExpanded(projectId, updates.expanded);
    }
    sendJson(response, 204);
    return;
  }

  if (request.method === "DELETE" && typeof projectId === "string") {
    await requireProjectStore(projectStore).removeProject(projectId);
    sendJson(response, 204);
    return;
  }

  const selectedProjectId = projectSelectMatch?.[1];
  if (request.method === "POST" && typeof selectedProjectId === "string") {
    await requireProjectStore(projectStore).selectProject(selectedProjectId);
    sendJson(response, 204);
    return;
  }

  const conversationsProjectId = projectConversationsMatch?.[1];
  if (request.method === "GET" && typeof conversationsProjectId === "string") {
    requireProjectStore(projectStore).project(conversationsProjectId);
    const conversations = await service.listConversations(
      conversationsProjectId,
    );
    sendJson(response, 200, { conversations });
    return;
  }

  const capabilitiesProjectId = projectCapabilitiesMatch?.[1];
  if (request.method === "GET" && typeof capabilitiesProjectId === "string") {
    requireProjectStore(projectStore).project(capabilitiesProjectId);
    const [skills, mcpServers, permissionProfiles] = await Promise.all([
      service.listSkills(),
      service.listMcpServers(capabilitiesProjectId),
      service.listPermissionProfiles(capabilitiesProjectId),
    ]);
    sendJson(response, 200, { skills, mcpServers, permissionProfiles });
    return;
  }

  const mcpProjectId = projectMcpMatch?.[1];
  const mcpName = projectMcpMatch?.[2];
  if (
    request.method === "PATCH" &&
    typeof mcpProjectId === "string" &&
    typeof mcpName === "string"
  ) {
    requireProjectStore(projectStore).project(mcpProjectId);
    const enabled = parseMcpUpdate(await readJson(request));
    await service.setMcpServerEnabled(mcpName, enabled, mcpProjectId);
    sendJson(response, 204);
    return;
  }

  const selectedConversationProjectId = projectConversationSelectMatch?.[1];
  const selectedConversationId = projectConversationSelectMatch?.[2];
  if (
    request.method === "POST" &&
    typeof selectedConversationProjectId === "string" &&
    typeof selectedConversationId === "string"
  ) {
    const store = requireProjectStore(projectStore);
    if (
      store.snapshot().selectedConversationIds[
        selectedConversationProjectId
      ] === selectedConversationId
    ) {
      sendJson(response, 204);
      return;
    }
    const conversations = await service.listConversations(
      selectedConversationProjectId,
    );
    if (!conversations.some(({ id }) => id === selectedConversationId)) {
      throw new Error("Conversation does not belong to this project");
    }
    await store.selectConversation(
      selectedConversationProjectId,
      selectedConversationId,
    );
    sendJson(response, 204);
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/skills") {
    const skills = await service.listSkills();
    sendJson(response, 200, { skills });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/conversations") {
    if (projectStore) {
      throw new Error("A project-scoped conversation route is required");
    }
    const conversations = await service.listConversations();
    sendJson(response, 200, { conversations });
    return;
  }

  const conversationId = conversationMatch?.[1];
  if (request.method === "GET" && typeof conversationId === "string") {
    await requireConversationScope(url, service, projectStore, conversationId);
    const conversation = await service.readConversation(conversationId);
    sendJson(response, 200, { conversation });
    return;
  }

  if (request.method === "PATCH" && typeof conversationId === "string") {
    await requireConversationScope(url, service, projectStore, conversationId);
    const body = await readJson(request);
    await service.renameConversation(conversationId, parseTitleBody(body));
    sendJson(response, 204);
    return;
  }

  if (request.method === "DELETE" && typeof conversationId === "string") {
    await requireConversationScope(url, service, projectStore, conversationId);
    await service.deleteConversation(conversationId);
    await projectStore?.removeConversation(conversationId);
    sendJson(response, 204);
    return;
  }

  const organizationConversationId = conversationOrganizationMatch?.[1];
  if (
    request.method === "PATCH" &&
    typeof organizationConversationId === "string"
  ) {
    await requireConversationScope(
      url,
      service,
      projectStore,
      organizationConversationId,
    );
    await requireProjectStore(projectStore).updateConversation(
      organizationConversationId,
      parseConversationOrganization(await readJson(request)),
    );
    sendJson(response, 204);
    return;
  }

  const archiveConversationId = conversationArchiveMatch?.[1];
  if (request.method === "POST" && typeof archiveConversationId === "string") {
    await requireConversationScope(
      url,
      service,
      projectStore,
      archiveConversationId,
    );
    await service.archiveConversation(archiveConversationId);
    await projectStore?.removeConversation(archiveConversationId);
    sendJson(response, 204);
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/runs") {
    const body = await readJson(request, MAX_RUN_BODY_BYTES);
    const input = parseCreateRunBody(body);
    if (projectStore) {
      if (!input.projectId) {
        throw new Error("A project ID is required");
      }
      projectStore.project(input.projectId);
    }
    const run = await service.createRun(input);
    if (projectStore && input.projectId) {
      await projectStore.selectConversation(
        input.projectId,
        run.conversationId,
      );
    }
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
    const approval = parseApprovalBody(body);
    await service.approve(
      approvalRunId,
      approval.approvalId,
      approval.decision,
    );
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

async function requireConversationScope(
  url: URL,
  service: BrowserRunService,
  projectStore: ProductStateStore | undefined,
  conversationId: string,
): Promise<void> {
  if (!projectStore) return;
  const entries = [...url.searchParams.entries()];
  const projectId =
    entries.length === 1 && entries[0]?.[0] === "projectId"
      ? entries[0][1]
      : undefined;
  if (!projectId || !/^project_[A-Za-z0-9_-]+$/u.test(projectId)) {
    throw new Error("A valid project ID is required for this conversation");
  }
  projectStore.project(projectId);
  if (
    projectStore.snapshot().selectedConversationIds[projectId] ===
    conversationId
  ) {
    return;
  }
  const conversations = await service.listConversations(projectId);
  if (!conversations.some(({ id }) => id === conversationId)) {
    throw new Error("Conversation does not belong to this project");
  }
}

function parseConversationOrganization(value: unknown): {
  pinned: boolean;
  order: number;
} {
  if (
    !isRecord(value) ||
    Object.keys(value).some((key) => key !== "pinned" && key !== "order") ||
    typeof value.pinned !== "boolean" ||
    !Number.isSafeInteger(value.order) ||
    (value.order as number) < 0
  ) {
    throw new Error("Invalid conversation organization");
  }
  return { pinned: value.pinned, order: value.order as number };
}

function streamEvents(
  request: IncomingMessage,
  response: ServerResponse,
  service: BrowserRunService,
  runId: string,
): void {
  const lastEventId = request.headers["last-event-id"];
  let lastEventIndex = -1;
  if (typeof lastEventId === "string") {
    const eventPrefix = `${runId}:`;
    if (lastEventId.startsWith(eventPrefix)) {
      const parsedIndex = Number.parseInt(
        lastEventId.slice(eventPrefix.length),
        10,
      );
      if (Number.isSafeInteger(parsedIndex) && parsedIndex >= 0) {
        lastEventIndex = parsedIndex;
      }
    }
  }
  response.writeHead(200, {
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
    "Content-Type": "text/event-stream; charset=utf-8",
  });
  const events = service.eventsFor(runId);
  for (const [index, event] of events.entries()) {
    if (index <= lastEventIndex) {
      continue;
    }
    writeSse(response, event, runId, index);
    if (event.type === "run.completed") {
      response.end();
      return;
    }
  }
  let nextEventIndex = events.length;
  const unsubscribe = service.subscribe(runId, (event) => {
    writeSse(response, event, runId, nextEventIndex);
    nextEventIndex += 1;
    if (event.type === "run.completed") {
      unsubscribe();
      response.end();
    }
  });
  request.on("close", unsubscribe);
}

function writeSse(
  response: ServerResponse,
  event: unknown,
  runId: string,
  eventIndex: number,
): void {
  response.write(
    `id: ${runId}:${eventIndex}\nevent: run-event\ndata: ${JSON.stringify(event)}\n\n`,
  );
}

async function readJson(
  request: IncomingMessage,
  maxBytes = MAX_BODY_BYTES,
): Promise<unknown> {
  let body = "";
  for await (const chunk of request) {
    body += String(chunk);
    if (Buffer.byteLength(body) > maxBytes) {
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
        key !== "request" &&
        key !== "projectId" &&
        key !== "skillName" &&
        key !== "conversationId" &&
        key !== "attachments" &&
        key !== "reasoningEffort" &&
        key !== "permissionProfile",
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
  if (value.projectId !== undefined && !isProjectId(value.projectId)) {
    throw new Error("Invalid project ID");
  }
  if (
    value.conversationId !== undefined &&
    !isConversationId(value.conversationId)
  ) {
    throw new Error("Invalid conversation ID");
  }
  if (
    value.reasoningEffort !== undefined &&
    value.reasoningEffort !== "providerDefault" &&
    value.reasoningEffort !== "low" &&
    value.reasoningEffort !== "medium" &&
    value.reasoningEffort !== "high"
  ) {
    throw new Error("Invalid reasoning effort");
  }
  if (
    value.permissionProfile !== undefined &&
    (typeof value.permissionProfile !== "string" ||
      !/^:[A-Za-z0-9_-]{1,64}$/u.test(value.permissionProfile))
  ) {
    throw new Error("Invalid permission profile");
  }
  return {
    request: value.request,
    ...(value.projectId === undefined ? {} : { projectId: value.projectId }),
    ...(value.skillName === undefined ? {} : { skillName: value.skillName }),
    ...(value.conversationId === undefined
      ? {}
      : { conversationId: value.conversationId }),
    ...(value.attachments === undefined
      ? {}
      : { attachments: parseRunAttachments(value.attachments) }),
    ...(value.reasoningEffort === undefined
      ? {}
      : { reasoningEffort: value.reasoningEffort }),
    ...(value.permissionProfile === undefined
      ? {}
      : { permissionProfile: value.permissionProfile }),
  };
}

function parseMcpUpdate(value: unknown): boolean {
  if (
    !isRecord(value) ||
    Object.keys(value).length !== 1 ||
    typeof value.enabled !== "boolean"
  ) {
    throw new Error("Invalid MCP server update");
  }
  return value.enabled;
}

function parseAddProjectBody(value: unknown): { cwd: string; name?: string } {
  if (
    !isRecord(value) ||
    typeof value.cwd !== "string" ||
    (value.name !== undefined && typeof value.name !== "string") ||
    Object.keys(value).some((key) => key !== "cwd" && key !== "name")
  ) {
    throw new Error("Invalid project body");
  }
  return {
    cwd: value.cwd,
    ...(value.name === undefined ? {} : { name: value.name }),
  };
}

function parseProjectPatchBody(value: unknown): {
  name?: string;
  expanded?: boolean;
} {
  if (
    !isRecord(value) ||
    Object.keys(value).length === 0 ||
    Object.keys(value).some((key) => key !== "name" && key !== "expanded") ||
    (value.name !== undefined && typeof value.name !== "string") ||
    (value.expanded !== undefined && typeof value.expanded !== "boolean")
  ) {
    throw new Error("Invalid project update");
  }
  return {
    ...(value.name === undefined ? {} : { name: value.name }),
    ...(value.expanded === undefined ? {} : { expanded: value.expanded }),
  };
}

function parseProjectOrderBody(value: unknown): string[] {
  if (
    !isRecord(value) ||
    Object.keys(value).some((key) => key !== "projectIds") ||
    !Array.isArray(value.projectIds) ||
    !value.projectIds.every(isProjectId)
  ) {
    throw new Error("Invalid project order");
  }
  return value.projectIds;
}

function requireProjectStore(
  projectStore: ProductStateStore | undefined,
): ProductStateStore {
  if (!projectStore) {
    throw new Error("Project management is not configured");
  }
  return projectStore;
}

function isSkillName(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9-]+$/u.test(value);
}

function parseApprovalBody(value: unknown): {
  approvalId: string;
  decision: "accept" | "acceptForSession" | "decline";
} {
  if (
    !isRecord(value) ||
    Object.keys(value).some((key) => key !== "approvalId" && key !== "decision")
  ) {
    throw new Error("Invalid approval body");
  }
  if (typeof value.approvalId !== "string") {
    throw new Error("Invalid approval ID");
  }
  const decision = value.decision ?? "accept";
  if (
    decision !== "accept" &&
    decision !== "acceptForSession" &&
    decision !== "decline"
  ) {
    throw new Error("Invalid approval decision");
  }
  return { approvalId: value.approvalId, decision };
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

function isProjectId(value: unknown): value is string {
  return typeof value === "string" && /^project_[A-Za-z0-9_-]+$/u.test(value);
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

export function safeErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : "unknown error";
  return message
    .replace(/Bearer\s+[^\s]+/giu, "Bearer [REDACTED]")
    .replace(
      /((?:[A-Za-z0-9_]*(?:api[_-]?key|token|secret|password)[A-Za-z0-9_]*)\s*[:=]\s*)\S+/giu,
      "$1[REDACTED]",
    )
    .replace(
      /\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{8,})\b/giu,
      "[REDACTED]",
    )
    .replace(/(?:[A-Za-z]:)?\/[\w./-]+/gu, "local path")
    .slice(0, 500);
}
