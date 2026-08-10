import { createHash, randomUUID } from "node:crypto";
import { isAbsolute, relative, resolve, sep } from "node:path";

import {
  parseBrowserVisibleRunEvent,
  type AgentActivityKind,
  type AgentActivityStatus,
  type BrowserVisibleRunEvent,
  type RunCompletionStatus,
} from "@ews/contracts";

import type { BrowserSkill, ResolvedSkill } from "./skill-catalog.js";
import type { ProductProject, ProductState } from "./product-state-store.js";
import {
  RuntimeCapabilities,
  type BrowserMcpServer,
  type BrowserPermissionProfile,
} from "./runtime-capabilities.js";

export type CodexTransport = {
  request(method: string, params: unknown): Promise<unknown>;
  notify(method: string, params: unknown): Promise<void>;
  respond(id: string | number, result: unknown): Promise<void>;
  onNotification(listener: (method: string, params: unknown) => void): void;
  onRequest(
    listener: (id: string | number, method: string, params: unknown) => void,
  ): void;
};

export type ConversationMessage = {
  role: "assistant" | "user";
  content: string;
};

export type ConversationSummary = {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  cwd: string;
  modelProvider: string;
  status: "running" | "waitingApproval" | "completed" | "stopped" | "failed";
  activeRunId?: string;
};

export type Conversation = ConversationSummary & {
  messages: ConversationMessage[];
};

type ImageMimeType = "image/png" | "image/jpeg" | "image/webp" | "image/gif";

export type RunAttachment =
  | {
      kind: "text";
      name: string;
      mimeType: string;
      content: string;
    }
  | {
      kind: "image";
      name: string;
      mimeType: ImageMimeType;
      dataUrl: string;
    }
  | {
      kind: "link";
      title: string;
      url: string;
    };

type RunServiceOptions = {
  createRunId?: () => string;
  createApprovalId?: () => string;
  createActivityId?: () => string;
  now?: () => string;
  skillCatalog?: SkillCatalog;
  conversationModel?: ConversationModel;
  projectResolver?: ProjectResolver;
};

type ProjectResolver = {
  project(projectId: string): ProductProject;
  snapshot?(): ProductState;
  setConversationStatus?(
    conversationId: string,
    status: ConversationSummary["status"],
  ): Promise<void>;
};

type ConversationModel = {
  id: string;
  displayName: string;
  provider: string;
};

export type StartRunInput = {
  request: string;
  projectId?: string;
  conversationId?: string;
  skillName?: string;
  attachments?: RunAttachment[];
  reasoningEffort?: "providerDefault" | "low" | "medium" | "high";
  permissionProfile?: string;
};

type SkillCatalog = {
  list(): Promise<BrowserSkill[]>;
  resolve(name: string): Promise<ResolvedSkill>;
};

export type PublicRun = {
  runId: string;
  conversationId: string;
};

export type ApprovalChoice = "accept" | "acceptForSession" | "decline";

export type BrowserRunService = {
  createRun(input: StartRunInput): Promise<PublicRun>;
  eventsFor(runId: string): readonly BrowserVisibleRunEvent[];
  listConversations(projectId?: string): Promise<ConversationSummary[]>;
  readConversation(conversationId: string): Promise<Conversation>;
  renameConversation(conversationId: string, title: string): Promise<void>;
  archiveConversation(conversationId: string): Promise<void>;
  deleteConversation(conversationId: string): Promise<void>;
  interrupt(runId: string): Promise<void>;
  listSkills(): Promise<BrowserSkill[]>;
  listMcpServers(projectId?: string): Promise<BrowserMcpServer[]>;
  setMcpServerEnabled(
    name: string,
    enabled: boolean,
    projectId?: string,
  ): Promise<void>;
  listPermissionProfiles(
    projectId?: string,
  ): Promise<BrowserPermissionProfile[]>;
  subscribe(
    runId: string,
    listener: (event: BrowserVisibleRunEvent) => void,
  ): () => void;
  approve(
    runId: string,
    approvalId: string,
    decision?: ApprovalChoice,
  ): Promise<void>;
};

type PendingApproval = {
  id: string | number;
  responseType: "decision" | "permissions";
  permissions?: Record<string, unknown>;
  operationType: "commandExecution" | "fileChange" | "permissions";
  target: string;
};

type ManagedRun = {
  runId: string;
  codexThreadId: string;
  codexTurnId: string;
  events: BrowserVisibleRunEvent[];
  listeners: Set<(event: BrowserVisibleRunEvent) => void>;
  approvals: Map<string, PendingApproval>;
  activities: Map<string, string>;
  activityOutputBuffers: Map<string, string>;
  activityOutputBytes: Map<string, number>;
  terminal: boolean;
};

const MAX_ACTIVITY_OUTPUT_BYTES = 32 * 1024;
const MAX_ACTIVITY_OUTPUT_EVENT_BYTES = 8 * 1024;
const MAX_RETAINED_RUNS = 100;

/**
 * Browser-safe projection over Codex app-server threads. The browser receives
 * stable product IDs while Codex thread and turn IDs remain inside the Gateway.
 */
export class RunService implements BrowserRunService {
  private readonly createRunId: () => string;
  private readonly createApprovalId: () => string;
  private readonly createActivityId: () => string;
  private readonly now: () => string;
  private readonly skillCatalog: SkillCatalog | undefined;
  private readonly conversationModel: ConversationModel | undefined;
  private readonly projectResolver: ProjectResolver | undefined;
  private readonly capabilities: RuntimeCapabilities;
  private readonly runs = new Map<string, ManagedRun>();
  private readonly threadByConversationId = new Map<
    string,
    { threadId: string; cwd?: string }
  >();
  private initialization: Promise<void> | undefined;

  constructor(
    private readonly transport: CodexTransport,
    options: RunServiceOptions = {},
  ) {
    this.capabilities = new RuntimeCapabilities(transport);
    this.createRunId = options.createRunId ?? (() => `run_${randomUUID()}`);
    this.createApprovalId =
      options.createApprovalId ?? (() => `approval_${randomUUID()}`);
    this.createActivityId =
      options.createActivityId ?? (() => `activity_${randomUUID()}`);
    this.now = options.now ?? (() => new Date().toISOString());
    this.skillCatalog = options.skillCatalog;
    this.conversationModel = options.conversationModel;
    this.projectResolver = options.projectResolver;

    this.transport.onNotification((method, params) => {
      this.handleNotification(method, params);
    });
    this.transport.onRequest((id, method, params) => {
      this.handleServerRequest(id, method, params);
    });
  }

  async createRun(input: StartRunInput): Promise<PublicRun> {
    if (!isNonEmptyString(input.request)) {
      throw new Error("A non-empty request is required");
    }

    await this.ensureInitialized();
    this.pruneCompletedRuns();
    const attachments = parseRunAttachments(input.attachments);
    const selectedSkill = input.skillName
      ? await this.requireSkillCatalog().resolve(input.skillName)
      : undefined;
    const project = input.projectId
      ? this.requireProjectResolver().project(input.projectId)
      : undefined;
    const reasoningEffort = parseReasoningEffort(input.reasoningEffort);
    if (input.permissionProfile) {
      await this.capabilities.assertPermissionProfileAllowed(
        input.permissionProfile,
        project?.cwd,
      );
    }
    const codexThreadId = input.conversationId
      ? await this.resumeConversation(input.conversationId, project)
      : await this.startConversation(project?.cwd);
    const conversationId = conversationIdFor(codexThreadId);
    this.threadByConversationId.set(conversationId, {
      threadId: codexThreadId,
      ...(project ? { cwd: project.cwd } : {}),
    });
    this.persistConversationStatus(conversationId, "running");

    const runId = this.createRunId();
    const run: ManagedRun = {
      runId,
      codexThreadId,
      codexTurnId: "",
      events: [],
      listeners: new Set(),
      approvals: new Map(),
      activities: new Map(),
      activityOutputBuffers: new Map(),
      activityOutputBytes: new Map(),
      terminal: false,
    };
    this.runs.set(runId, run);
    this.emit(runId, {
      type: "run.started",
      runId,
      occurredAt: this.now(),
    });

    try {
      const turnStart = await this.transport.request("turn/start", {
        threadId: codexThreadId,
        input: turnInput(input.request, selectedSkill, attachments),
        ...(reasoningEffort === "providerDefault"
          ? {}
          : { effort: reasoningEffort }),
        ...(input.permissionProfile
          ? { permissions: input.permissionProfile }
          : {}),
      });
      run.codexTurnId = turnIdFrom(turnStart);
    } catch (error) {
      console.error(`Codex turn/start failed: ${safeRuntimeError(error)}`);
      this.complete(runId, "failed");
    }

    return { runId, conversationId };
  }

  eventsFor(runId: string): readonly BrowserVisibleRunEvent[] {
    return this.requireRun(runId).events;
  }

  async listConversations(projectId?: string): Promise<ConversationSummary[]> {
    await this.ensureInitialized();
    const project = projectId
      ? this.requireProjectResolver().project(projectId)
      : undefined;
    const threads: unknown[] = [];
    let cursor: string | undefined;
    do {
      const response = await this.transport.request("thread/list", {
        limit: 100,
        archived: false,
        ...(cursor ? { cursor } : {}),
        ...(project ? { cwd: project.cwd } : {}),
        ...(this.conversationModel
          ? { modelProviders: [this.conversationModel.provider] }
          : {}),
      });
      if (!isRecord(response) || !Array.isArray(response.data)) {
        break;
      }
      threads.push(...response.data);
      cursor =
        typeof response.nextCursor === "string"
          ? response.nextCursor
          : undefined;
    } while (cursor);
    return threads.flatMap((thread) => {
      const summary = conversationSummaryFromThread(thread);
      if (summary && isRecord(thread) && typeof thread.id === "string") {
        this.threadByConversationId.set(summary.id, {
          threadId: thread.id,
          ...(typeof thread.cwd === "string" ? { cwd: thread.cwd } : {}),
        });
        const persisted =
          this.projectResolver?.snapshot?.().conversations[summary.id];
        const activeRun = this.runForThread(thread.id);
        const effectiveSummary =
          persisted?.status === "stopped" || persisted?.status === "failed"
            ? { ...summary, status: persisted.status }
            : summary;
        return [
          activeRun
            ? { ...effectiveSummary, activeRunId: activeRun.runId }
            : effectiveSummary,
        ];
      }
      return [];
    });
  }

  async readConversation(conversationId: string): Promise<Conversation> {
    await this.ensureInitialized();
    const codexThreadId = await this.codexThreadIdFor(conversationId);
    const response = await this.transport.request("thread/read", {
      threadId: codexThreadId,
      includeTurns: true,
    });
    if (!isRecord(response) || !isRecord(response.thread)) {
      throw new Error("Codex did not return the requested thread");
    }
    const summary = conversationSummaryFromThread(response.thread);
    if (!summary) {
      throw new Error("Codex returned an invalid thread");
    }
    this.threadByConversationId.set(summary.id, {
      threadId: codexThreadId,
      ...(typeof response.thread.cwd === "string"
        ? { cwd: response.thread.cwd }
        : {}),
    });
    return { ...summary, messages: messagesFromThread(response.thread) };
  }

  async renameConversation(
    conversationId: string,
    title: string,
  ): Promise<void> {
    const name = title.trim().slice(0, 120);
    if (!name) {
      throw new Error("A conversation title is required");
    }
    await this.transport.request("thread/name/set", {
      threadId: await this.codexThreadIdFor(conversationId),
      name,
    });
  }

  async archiveConversation(conversationId: string): Promise<void> {
    const codexThreadId = await this.codexThreadIdFor(conversationId);
    await this.transport.request("thread/archive", { threadId: codexThreadId });
    this.threadByConversationId.delete(conversationId);
  }

  async deleteConversation(conversationId: string): Promise<void> {
    const codexThreadId = await this.codexThreadIdFor(conversationId);
    await this.transport.request("thread/delete", { threadId: codexThreadId });
    this.threadByConversationId.delete(conversationId);
  }

  async interrupt(runId: string): Promise<void> {
    const run = this.requireRun(runId);
    if (run.terminal || !run.codexTurnId) {
      return;
    }
    await this.transport.request("turn/interrupt", {
      threadId: run.codexThreadId,
      turnId: run.codexTurnId,
    });
  }

  async listSkills(): Promise<BrowserSkill[]> {
    await this.ensureInitialized();
    return this.requireSkillCatalog().list();
  }

  async listMcpServers(projectId?: string): Promise<BrowserMcpServer[]> {
    await this.ensureInitialized();
    const cwd = projectId
      ? this.requireProjectResolver().project(projectId).cwd
      : undefined;
    return this.capabilities.listMcpServers(cwd);
  }

  async setMcpServerEnabled(
    name: string,
    enabled: boolean,
    projectId?: string,
  ): Promise<void> {
    await this.ensureInitialized();
    const cwd = projectId
      ? this.requireProjectResolver().project(projectId).cwd
      : undefined;
    await this.capabilities.setMcpServerEnabled(name, enabled, cwd);
  }

  async listPermissionProfiles(
    projectId?: string,
  ): Promise<BrowserPermissionProfile[]> {
    await this.ensureInitialized();
    const cwd = projectId
      ? this.requireProjectResolver().project(projectId).cwd
      : undefined;
    return this.capabilities.listPermissionProfiles(cwd);
  }

  subscribe(
    runId: string,
    listener: (event: BrowserVisibleRunEvent) => void,
  ): () => void {
    const run = this.requireRun(runId);
    run.listeners.add(listener);
    return () => run.listeners.delete(listener);
  }

  async approve(
    runId: string,
    approvalId: string,
    decision: ApprovalChoice = "accept",
  ): Promise<void> {
    const run = this.requireRun(runId);
    const pending = run.approvals.get(approvalId);
    if (!pending) {
      throw new Error("Approval is not pending for this run");
    }

    const result =
      pending.responseType === "permissions"
        ? {
            permissions:
              decision === "decline" ? {} : (pending.permissions ?? {}),
            scope: decision === "acceptForSession" ? "session" : "turn",
          }
        : { decision };
    await this.transport.respond(pending.id, result);
    run.approvals.delete(approvalId);
    this.persistConversationStatus(
      conversationIdFor(run.codexThreadId),
      "running",
    );
    this.emit(runId, {
      type: "approval.resolved",
      runId,
      occurredAt: this.now(),
      approvalId,
      operationType: pending.operationType,
      target: pending.target,
      decision,
    });
  }

  private async startConversation(cwd?: string): Promise<string> {
    const threadStart = await this.transport.request("thread/start", {
      ephemeral: false,
      approvalPolicy: "on-request",
      approvalsReviewer: "user",
      ...(cwd ? { cwd } : {}),
      ...this.conversationModelOverrides(),
    });
    return threadIdFrom(threadStart);
  }

  private async resumeConversation(
    conversationId: string,
    project?: ProductProject,
  ): Promise<string> {
    const codexThreadId = await this.codexThreadIdFor(
      conversationId,
      project?.cwd,
      project?.id,
    );
    await this.transport.request("thread/resume", {
      threadId: codexThreadId,
      ...(project ? { cwd: project.cwd } : {}),
      ...this.conversationModelOverrides(),
    });
    return codexThreadId;
  }

  private conversationModelOverrides(): Record<string, string> {
    if (!this.conversationModel) {
      return {};
    }
    const { id, displayName, provider } = this.conversationModel;
    return {
      model: id,
      modelProvider: provider,
      developerInstructions: `This EWS-runtime thread is running model "${displayName}" (provider model ID "${id}") through provider "${provider}". The user's ~/.codex/config.toml contains defaults for another Codex App and does not describe this thread. When asked about the active model, report this thread metadata and do not infer it from ~/.codex/config.toml.`,
    };
  }

  private async codexThreadIdFor(
    conversationId: string,
    expectedCwd?: string,
    projectId?: string,
  ): Promise<string> {
    if (!isConversationId(conversationId)) {
      throw new Error("Unknown conversation");
    }
    const known = this.threadByConversationId.get(conversationId);
    if (known) {
      if (expectedCwd && known.cwd && known.cwd !== expectedCwd) {
        throw new Error("Conversation belongs to another project");
      }
      return known.threadId;
    }
    if (expectedCwd) {
      await this.listConversations(projectId);
    } else {
      await this.listConversations();
    }
    const resolved = this.threadByConversationId.get(conversationId);
    if (!resolved) {
      throw new Error("Unknown conversation");
    }
    if (expectedCwd && resolved.cwd && resolved.cwd !== expectedCwd) {
      throw new Error("Conversation belongs to another project");
    }
    return resolved.threadId;
  }

  private ensureInitialized(): Promise<void> {
    this.initialization ??= this.initialize();
    return this.initialization;
  }

  private async initialize(): Promise<void> {
    await this.transport.request("initialize", {
      clientInfo: {
        name: "expert_workbench",
        title: "EWS-runtime",
        version: "0.0.0",
      },
      capabilities: {
        experimentalApi: true,
        requestAttestation: false,
      },
    });
    await this.transport.notify("initialized", {});
  }

  private handleNotification(method: string, params: unknown): void {
    this.capabilities.observeNotification(method, params);
    if (!isRecord(params)) {
      return;
    }

    const run = this.runForThread(params.threadId);
    if (!run) {
      return;
    }

    if (
      method === "item/agentMessage/delta" &&
      typeof params.delta === "string"
    ) {
      this.emit(run.runId, {
        type: "assistant.delta",
        runId: run.runId,
        occurredAt: this.now(),
        delta: params.delta,
      });
      return;
    }

    if (
      (method === "item/commandExecution/outputDelta" ||
        method === "item/fileChange/outputDelta") &&
      typeof params.itemId === "string" &&
      typeof params.delta === "string"
    ) {
      this.appendActivityOutput(run, params.itemId, params.delta);
      return;
    }

    if (method === "turn/plan/updated" && Array.isArray(params.plan)) {
      this.emit(run.runId, {
        type: "plan.updated",
        runId: run.runId,
        occurredAt: this.now(),
        steps: planStepsForBrowser(params.plan),
      });
      return;
    }

    if (
      (method === "item/started" || method === "item/completed") &&
      isRecord(params.item) &&
      typeof params.item.id === "string"
    ) {
      const kind = activityKindFrom(params.item);
      if (!kind) {
        return;
      }
      const activityId =
        run.activities.get(params.item.id) ?? this.createActivityId();
      const status =
        method === "item/started"
          ? "running"
          : activityCompletionStatus(params.item);
      const command =
        kind === "command" && typeof params.item.command === "string"
          ? redactCommandForBrowser(params.item.command)
          : undefined;
      const cwd =
        kind === "command"
          ? boundedWorkingDirectory(params.item.cwd)
          : undefined;
      const exitCode =
        kind === "command" &&
        Number.isSafeInteger(params.item.exitCode) &&
        Number(params.item.exitCode) >= -2_147_483_648 &&
        Number(params.item.exitCode) <= 2_147_483_647
          ? Number(params.item.exitCode)
          : undefined;
      const durationMs =
        kind === "command" &&
        Number.isSafeInteger(params.item.durationMs) &&
        Number(params.item.durationMs) >= 0 &&
        Number(params.item.durationMs) <= 604_800_000
          ? Number(params.item.durationMs)
          : undefined;
      const fileChanges =
        kind === "fileChange"
          ? fileChangesForBrowser(
              params.item,
              this.threadByConversationId.get(
                conversationIdFor(run.codexThreadId),
              )?.cwd,
            )
          : undefined;
      if (method === "item/started") {
        run.activities.set(params.item.id, activityId);
        run.activityOutputBuffers.set(params.item.id, "");
        run.activityOutputBytes.set(params.item.id, 0);
      } else {
        this.flushActivityOutput(run, params.item.id, activityId, true);
        run.activities.delete(params.item.id);
        run.activityOutputBuffers.delete(params.item.id);
        run.activityOutputBytes.delete(params.item.id);
      }
      this.emit(run.runId, {
        type: "activity.updated",
        runId: run.runId,
        occurredAt: this.now(),
        activityId,
        kind,
        status,
        label: activityLabel(kind, status),
        ...(command ? { command } : {}),
        ...(cwd ? { cwd } : {}),
        ...(exitCode !== undefined ? { exitCode } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(fileChanges?.length ? { fileChanges } : {}),
      });
      return;
    }

    if (method === "turn/completed" && isRecord(params.turn)) {
      this.complete(run.runId, completionStatus(params.turn.status));
    }
  }

  private appendActivityOutput(
    run: ManagedRun,
    itemId: string,
    delta: string,
  ): void {
    const activityId = run.activities.get(itemId);
    if (!activityId || !delta) return;
    const received = run.activityOutputBytes.get(itemId) ?? 0;
    const accepted = takeUtf8Prefix(
      delta,
      MAX_ACTIVITY_OUTPUT_BYTES - received,
    );
    if (!accepted) return;
    run.activityOutputBytes.set(
      itemId,
      received + new TextEncoder().encode(accepted).byteLength,
    );
    run.activityOutputBuffers.set(
      itemId,
      (run.activityOutputBuffers.get(itemId) ?? "") + accepted,
    );
    this.flushActivityOutput(run, itemId, activityId, false);
  }

  private flushActivityOutput(
    run: ManagedRun,
    itemId: string,
    activityId: string,
    flushAll: boolean,
  ): void {
    const buffer = run.activityOutputBuffers.get(itemId) ?? "";
    const boundary = flushAll ? buffer.length : buffer.lastIndexOf("\n") + 1;
    if (boundary <= 0) return;
    const output = redactActivityOutput(buffer.slice(0, boundary));
    run.activityOutputBuffers.set(itemId, buffer.slice(boundary));
    for (const delta of utf8Chunks(output, MAX_ACTIVITY_OUTPUT_EVENT_BYTES)) {
      this.emit(run.runId, {
        type: "activity.output",
        runId: run.runId,
        occurredAt: this.now(),
        activityId,
        delta,
      });
    }
  }

  private handleServerRequest(
    id: string | number,
    method: string,
    params: unknown,
  ): void {
    if (
      (method !== "item/commandExecution/requestApproval" &&
        method !== "item/fileChange/requestApproval" &&
        method !== "item/permissions/requestApproval") ||
      !isRecord(params)
    ) {
      return;
    }

    const run = this.runForThread(params.threadId);
    if (!run || run.terminal) {
      return;
    }

    const approvalId = this.createApprovalId();
    const operationType =
      method === "item/fileChange/requestApproval"
        ? "fileChange"
        : method === "item/permissions/requestApproval"
          ? "permissions"
          : "commandExecution";
    const target =
      operationType === "permissions" ? "当前项目的额外能力" : "当前项目工作区";
    run.approvals.set(approvalId, {
      id,
      responseType:
        operationType === "permissions" ? "permissions" : "decision",
      ...(operationType === "permissions" && isRecord(params.permissions)
        ? { permissions: params.permissions }
        : {}),
      operationType,
      target,
    });
    this.persistConversationStatus(
      conversationIdFor(run.codexThreadId),
      "waitingApproval",
    );
    const command =
      method === "item/commandExecution/requestApproval" &&
      typeof params.command === "string"
        ? redactCommandForBrowser(params.command)
        : undefined;
    const cwd = boundedWorkingDirectory(params.cwd);
    this.emit(run.runId, {
      type: "approval.requested",
      runId: run.runId,
      occurredAt: this.now(),
      approvalId,
      message: "Allow the requested local action to continue?",
      operationType,
      target,
      risk:
        operationType === "fileChange"
          ? "可能修改当前项目中的本地文件"
          : operationType === "permissions"
            ? "可能允许额外网络访问或项目外文件访问"
            : "可能执行本地命令并改变工作区状态",
      ...(command ? { command } : {}),
      ...(cwd ? { cwd } : {}),
    });
  }

  private complete(runId: string, status: RunCompletionStatus): void {
    const run = this.requireRun(runId);
    if (run.terminal) {
      return;
    }

    run.terminal = true;
    this.persistConversationStatus(
      conversationIdFor(run.codexThreadId),
      status === "completed"
        ? "completed"
        : status === "cancelled"
          ? "stopped"
          : "failed",
    );
    this.emit(runId, {
      type: "run.completed",
      runId,
      occurredAt: this.now(),
      status,
    });
  }

  private emit(runId: string, event: BrowserVisibleRunEvent): void {
    const run = this.requireRun(runId);
    try {
      const validated = parseBrowserVisibleRunEvent(event);
      run.events.push(validated);
      for (const listener of run.listeners) {
        listener(validated);
      }
    } catch {
      if (!run.terminal && event.type !== "assistant.delta") {
        this.complete(runId, "failed");
      }
    }
  }

  private requireRun(runId: string): ManagedRun {
    const run = this.runs.get(runId);
    if (!run) {
      throw new Error("Run does not exist");
    }
    return run;
  }

  private pruneCompletedRuns(): void {
    while (this.runs.size >= MAX_RETAINED_RUNS) {
      const completed = [...this.runs].find(([, run]) => run.terminal);
      if (!completed) return;
      this.runs.delete(completed[0]);
    }
  }

  private requireSkillCatalog(): SkillCatalog {
    if (!this.skillCatalog) {
      throw new Error("Skills are not configured for this Gateway");
    }
    return this.skillCatalog;
  }

  private requireProjectResolver(): ProjectResolver {
    if (!this.projectResolver) {
      throw new Error("Projects are not configured for this Gateway");
    }
    return this.projectResolver;
  }

  private persistConversationStatus(
    conversationId: string,
    status: ConversationSummary["status"],
  ): void {
    const persistence = this.projectResolver?.setConversationStatus?.(
      conversationId,
      status,
    );
    if (persistence) {
      void persistence.catch(() => undefined);
    }
  }

  private runForThread(threadId: unknown): ManagedRun | undefined {
    if (typeof threadId !== "string") {
      return undefined;
    }

    let activeRun: ManagedRun | undefined;
    for (const run of this.runs.values()) {
      if (run.codexThreadId === threadId && !run.terminal) {
        activeRun = run;
      }
    }
    return activeRun;
  }
}

function activityKindFrom(
  item: Record<string, unknown>,
): AgentActivityKind | undefined {
  switch (item.type) {
    case "plan":
    case "reasoning":
      return "planning";
    case "imageView":
      return "reading";
    case "webSearch":
      return "searching";
    case "commandExecution":
      return "command";
    case "fileChange":
      return "fileChange";
    case "mcpToolCall":
      return "mcp";
    case "dynamicToolCall":
    case "collabAgentToolCall":
    case "imageGeneration":
      return "tool";
    default:
      return undefined;
  }
}

function planStepsForBrowser(value: unknown[]): Array<{
  step: string;
  status: "pending" | "inProgress" | "completed";
}> {
  return value.slice(0, 50).flatMap((entry) => {
    if (
      !isRecord(entry) ||
      typeof entry.step !== "string" ||
      (entry.status !== "pending" &&
        entry.status !== "inProgress" &&
        entry.status !== "completed")
    ) {
      return [];
    }
    const redacted = redactActivityOutput(entry.step)
      .replace(/(^|\s)\/(?:[^/\s]+\/)*[^/\s]+/gu, "$1[项目路径]")
      .replace(/(^|\s)[A-Za-z]:\\[^\s]+/gu, "$1[项目路径]")
      .replaceAll("`", "'")
      .replace(/[\r\n]+/gu, " ")
      .trim()
      .slice(0, 230);
    return redacted
      ? [{ step: `任务：${redacted}`, status: entry.status }]
      : [];
  });
}

function activityCompletionStatus(
  item: Record<string, unknown>,
): AgentActivityStatus {
  return item.status === "failed" || item.status === "declined" || item.error
    ? "failed"
    : "completed";
}

function fileChangesForBrowser(
  item: Record<string, unknown>,
  trustedCwd: string | undefined,
): NonNullable<
  Extract<BrowserVisibleRunEvent, { type: "activity.updated" }>["fileChanges"]
> {
  if (!trustedCwd || !Array.isArray(item.changes)) return [];
  const changes: NonNullable<
    Extract<BrowserVisibleRunEvent, { type: "activity.updated" }>["fileChanges"]
  > = [];
  for (const value of item.changes.slice(0, 100)) {
    if (!isRecord(value) || !isRecord(value.kind)) continue;
    const path = projectRelativePath(value.path, trustedCwd);
    if (!path) continue;
    if (value.kind.type === "add") {
      changes.push({ path, operation: "added" });
      continue;
    }
    if (value.kind.type === "delete") {
      changes.push({ path, operation: "deleted" });
      continue;
    }
    if (value.kind.type !== "update") continue;
    if (typeof value.kind.move_path === "string") {
      const destination = projectRelativePath(value.kind.move_path, trustedCwd);
      if (destination) {
        changes.push({ path, operation: "renamed", destination });
      }
      continue;
    }
    changes.push({ path, operation: "modified" });
  }
  return changes;
}

function projectRelativePath(
  value: unknown,
  trustedCwd: string,
): string | undefined {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 4_096 ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    return undefined;
  }
  const absolutePath = isAbsolute(value)
    ? resolve(value)
    : resolve(trustedCwd, value);
  const scoped = relative(resolve(trustedCwd), absolutePath);
  if (
    !scoped ||
    scoped === ".." ||
    scoped.startsWith(`..${sep}`) ||
    isAbsolute(scoped)
  ) {
    return undefined;
  }
  return scoped.split(sep).join("/");
}

function activityLabel(
  kind: AgentActivityKind,
  status: AgentActivityStatus,
): string {
  const labels: Record<AgentActivityKind, [string, string, string]> = {
    planning: ["正在规划", "规划完成", "规划失败"],
    reading: ["正在读取文件", "文件读取完成", "文件读取失败"],
    searching: ["正在搜索", "搜索完成", "搜索失败"],
    command: ["正在执行命令", "命令执行完成", "命令执行失败"],
    fileChange: ["正在修改文件", "文件修改完成", "文件修改失败"],
    tool: ["正在调用工具", "工具调用完成", "工具调用失败"],
    mcp: ["正在调用 MCP", "MCP 调用完成", "MCP 调用失败"],
  };
  const index = status === "running" ? 0 : status === "completed" ? 1 : 2;
  return labels[kind][index];
}

function conversationSummaryFromThread(
  value: unknown,
): ConversationSummary | undefined {
  if (
    !isRecord(value) ||
    !isNonEmptyString(value.id) ||
    typeof value.createdAt !== "number" ||
    typeof value.updatedAt !== "number"
  ) {
    return undefined;
  }
  const preview = typeof value.preview === "string" ? value.preview.trim() : "";
  const name = typeof value.name === "string" ? value.name.trim() : "";
  return {
    id: conversationIdFor(value.id),
    title: (name || preview || "新的对话").slice(0, 120),
    createdAt: new Date(value.createdAt * 1_000).toISOString(),
    updatedAt: new Date(value.updatedAt * 1_000).toISOString(),
    cwd: typeof value.cwd === "string" ? value.cwd : "",
    modelProvider:
      typeof value.modelProvider === "string" ? value.modelProvider : "unknown",
    status: conversationStatus(value.status),
  };
}

function conversationStatus(value: unknown): ConversationSummary["status"] {
  if (!isRecord(value) || typeof value.type !== "string") {
    return "completed";
  }
  if (value.type === "systemError") {
    return "failed";
  }
  if (value.type === "active") {
    return Array.isArray(value.activeFlags) &&
      value.activeFlags.includes("waitingOnApproval")
      ? "waitingApproval"
      : "running";
  }
  return "completed";
}

function messagesFromThread(
  thread: Record<string, unknown>,
): ConversationMessage[] {
  if (!Array.isArray(thread.turns)) {
    return [];
  }
  return thread.turns.flatMap((turn) => {
    if (!isRecord(turn) || !Array.isArray(turn.items)) {
      return [];
    }
    return turn.items.flatMap(messageFromItem);
  });
}

function messageFromItem(value: unknown): ConversationMessage[] {
  if (!isRecord(value)) {
    return [];
  }
  if (value.type === "agentMessage" && typeof value.text === "string") {
    return [{ role: "assistant", content: value.text }];
  }
  if (value.type === "userMessage" && Array.isArray(value.content)) {
    const content = value.content
      .filter(isRecord)
      .map((part) => (typeof part.text === "string" ? part.text : ""))
      .filter(
        (text) =>
          text.length > 0 &&
          !text.startsWith("[[EWS-runtime attachment ") &&
          !text.startsWith("[[EWS-runtime image attachment ") &&
          !text.startsWith("[[EWS-runtime link context "),
      )
      .join("\n");
    return content ? [{ role: "user", content }] : [];
  }
  return [];
}

function conversationIdFor(codexThreadId: string): string {
  const digest = createHash("sha256").update(codexThreadId).digest("base64url");
  return `conversation_${digest.slice(0, 20)}`;
}

function isConversationId(value: string): boolean {
  return /^conversation_[A-Za-z0-9_-]{20}$/u.test(value);
}

function safeRuntimeError(error: unknown): string {
  const message =
    error instanceof Error ? error.message : "unknown runtime error";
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

function threadIdFrom(value: unknown): string {
  if (
    !isRecord(value) ||
    !isRecord(value.thread) ||
    !isNonEmptyString(value.thread.id)
  ) {
    throw new Error("app-server thread/start did not return a thread ID");
  }
  return value.thread.id;
}

function turnIdFrom(value: unknown): string {
  if (
    !isRecord(value) ||
    !isRecord(value.turn) ||
    !isNonEmptyString(value.turn.id)
  ) {
    throw new Error("app-server turn/start did not return a turn ID");
  }
  return value.turn.id;
}

function completionStatus(value: unknown): RunCompletionStatus {
  if (value === "completed") {
    return "completed";
  }
  if (value === "interrupted") {
    return "cancelled";
  }
  return "failed";
}

function parseReasoningEffort(
  value: StartRunInput["reasoningEffort"],
): NonNullable<StartRunInput["reasoningEffort"]> {
  if (value === undefined || value === "providerDefault") {
    return "providerDefault";
  }
  if (value === "low" || value === "medium" || value === "high") {
    return value;
  }
  throw new Error("Invalid reasoning effort");
}

function turnInput(
  request: string,
  skill: ResolvedSkill | undefined,
  attachments: RunAttachment[],
): unknown[] {
  const input: unknown[] = skill
    ? [
        { type: "text", text: `$${skill.name}` },
        { type: "skill", name: skill.name, path: skill.path },
        { type: "text", text: request },
      ]
    : [{ type: "text", text: request }];
  for (const attachment of attachments) {
    if (attachment.kind === "text") {
      input.push({
        type: "text",
        text: `[[EWS-runtime attachment name="${escapeAttachmentAttribute(attachment.name)}" type="${escapeAttachmentAttribute(attachment.mimeType)}"]]\n${attachment.content}`,
      });
    } else if (attachment.kind === "image") {
      input.push({
        type: "text",
        text: `[[EWS-runtime image attachment name="${escapeAttachmentAttribute(attachment.name)}" type="${attachment.mimeType}"]]`,
      });
      input.push({ type: "image", url: attachment.dataUrl });
    } else {
      input.push({
        type: "text",
        text: `[[EWS-runtime link context title="${escapeAttachmentAttribute(attachment.title)}"]]\n${attachment.url}`,
      });
    }
  }
  return input;
}

const MAX_ATTACHMENTS = 8;
const MAX_TEXT_ATTACHMENT_BYTES = 24 * 1024;
const MAX_TOTAL_TEXT_ATTACHMENT_BYTES = 48 * 1024;
const MAX_IMAGE_ATTACHMENT_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_IMAGE_DATA_URL_BYTES = 6 * 1024 * 1024;
const IMAGE_MIME_TYPES = new Set<ImageMimeType>([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

export function parseRunAttachments(value: unknown): RunAttachment[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value) || value.length > MAX_ATTACHMENTS) {
    throw new Error("Invalid run attachments");
  }
  let textBytes = 0;
  let imageDataUrlBytes = 0;
  return value.map((entry) => {
    if (!isRecord(entry) || typeof entry.kind !== "string") {
      throw new Error("Invalid run attachment");
    }
    if (entry.kind === "text") {
      assertExactAttachmentKeys(entry, ["kind", "name", "mimeType", "content"]);
      const name = requireAttachmentLabel(entry.name, "attachment name");
      const mimeType = requireMimeType(entry.mimeType);
      if (typeof entry.content !== "string") {
        throw new Error("Invalid text attachment content");
      }
      const size = Buffer.byteLength(entry.content);
      textBytes += size;
      if (
        size > MAX_TEXT_ATTACHMENT_BYTES ||
        textBytes > MAX_TOTAL_TEXT_ATTACHMENT_BYTES ||
        entry.content.includes("\u0000")
      ) {
        throw new Error("Text attachment is too large or not text");
      }
      return { kind: "text", name, mimeType, content: entry.content };
    }
    if (entry.kind === "image") {
      assertExactAttachmentKeys(entry, ["kind", "name", "mimeType", "dataUrl"]);
      const name = requireAttachmentLabel(entry.name, "attachment name");
      if (
        typeof entry.mimeType !== "string" ||
        !isImageMimeType(entry.mimeType) ||
        typeof entry.dataUrl !== "string" ||
        !entry.dataUrl.startsWith(`data:${entry.mimeType};base64,`)
      ) {
        throw new Error("Invalid image attachment");
      }
      const encoded = entry.dataUrl.slice(entry.dataUrl.indexOf(",") + 1);
      if (!/^[A-Za-z0-9+/]*={0,2}$/u.test(encoded)) {
        throw new Error("Invalid image attachment data");
      }
      const decodedBytes = Buffer.from(encoded, "base64").byteLength;
      imageDataUrlBytes += Buffer.byteLength(entry.dataUrl);
      if (
        decodedBytes > MAX_IMAGE_ATTACHMENT_BYTES ||
        imageDataUrlBytes > MAX_TOTAL_IMAGE_DATA_URL_BYTES
      ) {
        throw new Error("Image attachment is too large");
      }
      return {
        kind: "image",
        name,
        mimeType: entry.mimeType,
        dataUrl: entry.dataUrl,
      };
    }
    if (entry.kind === "link") {
      assertExactAttachmentKeys(entry, ["kind", "title", "url"]);
      const title = requireAttachmentLabel(entry.title, "link title");
      if (typeof entry.url !== "string" || entry.url.length > 2_048) {
        throw new Error("Invalid attachment link");
      }
      const url = new URL(entry.url);
      if (
        (url.protocol !== "http:" && url.protocol !== "https:") ||
        url.username ||
        url.password
      ) {
        throw new Error("Invalid attachment link");
      }
      return { kind: "link", title, url: url.href };
    }
    throw new Error("Invalid run attachment kind");
  });
}

function assertExactAttachmentKeys(
  value: Record<string, unknown>,
  keys: string[],
): void {
  if (Object.keys(value).some((key) => !keys.includes(key))) {
    throw new Error("Invalid run attachment fields");
  }
}

function requireAttachmentLabel(value: unknown, field: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 128 ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    throw new Error(`Invalid ${field}`);
  }
  return value;
}

function requireMimeType(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length > 100 ||
    !/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/iu.test(value)
  ) {
    throw new Error("Invalid attachment MIME type");
  }
  return value;
}

function isImageMimeType(value: string): value is ImageMimeType {
  return IMAGE_MIME_TYPES.has(value as ImageMimeType);
}

function escapeAttachmentAttribute(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function redactCommandForBrowser(command: string): string | undefined {
  const redacted = command
    .slice(0, 2_000)
    .replace(
      /((?:[A-Za-z0-9_]*(?:api[_-]?key|token|secret|password)[A-Za-z0-9_]*)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|\S+)/giu,
      "$1[REDACTED]",
    )
    .replace(/(\bbearer\s+)\S+/giu, "$1[REDACTED]")
    .replace(
      /\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{8,})\b/giu,
      "[REDACTED]",
    )
    .replace(/\b(?:thread|turn|item)_[A-Za-z0-9_-]+\b/giu, "[REDACTED]")
    .replace(/\bprivate\s+prompt\b/giu, "[REDACTED]")
    .trim();
  return redacted || undefined;
}

function redactActivityOutput(value: string): string {
  return value
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/gu, "")
    .replace(/[\u0000\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, "")
    .replace(
      /((?:[A-Za-z0-9_]*(?:api[_-]?key|token|secret|password)[A-Za-z0-9_]*)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|\S+)/giu,
      "$1[REDACTED]",
    )
    .replace(/(\bbearer\s+)\S+/giu, "$1[REDACTED]")
    .replace(
      /\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{8,})\b/giu,
      "[REDACTED]",
    )
    .replace(/\b(?:thread|turn|item)_[A-Za-z0-9_-]+\b/giu, "[REDACTED]")
    .replace(
      /\b(?:codex\s+)?thread(?:\s*id|id)?\s*[:=]\s*\S+/giu,
      "threadId: [REDACTED]",
    )
    .replace(/\b(?:system|developer)\s+prompt\s*:[^\r\n]*/giu, "[REDACTED]")
    .replace(/\bprivate\s+prompt\b/giu, "[REDACTED]");
}

function takeUtf8Prefix(value: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  let bytes = 0;
  let result = "";
  const encoder = new TextEncoder();
  for (const character of value) {
    const size = encoder.encode(character).byteLength;
    if (bytes + size > maxBytes) break;
    bytes += size;
    result += character;
  }
  return result;
}

function utf8Chunks(value: string, maxBytes: number): string[] {
  const chunks: string[] = [];
  let remaining = value;
  while (remaining) {
    const chunk = takeUtf8Prefix(remaining, maxBytes);
    if (!chunk) break;
    chunks.push(chunk);
    remaining = remaining.slice(chunk.length);
  }
  return chunks;
}

function boundedWorkingDirectory(value: unknown): string | undefined {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 1_024 ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    return undefined;
  }
  return value;
}
