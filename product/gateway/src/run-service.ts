import { createHash, randomUUID } from "node:crypto";

import {
  parseBrowserVisibleRunEvent,
  type BrowserVisibleRunEvent,
  type RunCompletionStatus,
} from "@ews/contracts";

import type { BrowserSkill, ResolvedSkill } from "./skill-catalog.js";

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
};

export type Conversation = ConversationSummary & {
  messages: ConversationMessage[];
};

type RunServiceOptions = {
  createRunId?: () => string;
  createApprovalId?: () => string;
  now?: () => string;
  skillCatalog?: SkillCatalog;
  conversationModel?: ConversationModel;
};

type ConversationModel = {
  id: string;
  displayName: string;
  provider: string;
};

export type StartRunInput = {
  request: string;
  conversationId?: string;
  skillName?: string;
};

type SkillCatalog = {
  list(): Promise<BrowserSkill[]>;
  resolve(name: string): Promise<ResolvedSkill>;
};

export type PublicRun = {
  runId: string;
  conversationId: string;
};

export type BrowserRunService = {
  createRun(input: StartRunInput): Promise<PublicRun>;
  eventsFor(runId: string): readonly BrowserVisibleRunEvent[];
  listConversations(): Promise<ConversationSummary[]>;
  readConversation(conversationId: string): Promise<Conversation>;
  renameConversation(conversationId: string, title: string): Promise<void>;
  archiveConversation(conversationId: string): Promise<void>;
  interrupt(runId: string): Promise<void>;
  listSkills(): Promise<BrowserSkill[]>;
  subscribe(
    runId: string,
    listener: (event: BrowserVisibleRunEvent) => void,
  ): () => void;
  approve(runId: string, approvalId: string): Promise<void>;
};

type PendingApproval = {
  id: string | number;
};

type ManagedRun = {
  runId: string;
  codexThreadId: string;
  codexTurnId: string;
  events: BrowserVisibleRunEvent[];
  listeners: Set<(event: BrowserVisibleRunEvent) => void>;
  approvals: Map<string, PendingApproval>;
  terminal: boolean;
};

/**
 * Browser-safe projection over Codex app-server threads. The browser receives
 * stable product IDs while Codex thread and turn IDs remain inside the Gateway.
 */
export class RunService implements BrowserRunService {
  private readonly createRunId: () => string;
  private readonly createApprovalId: () => string;
  private readonly now: () => string;
  private readonly skillCatalog: SkillCatalog | undefined;
  private readonly conversationModel: ConversationModel | undefined;
  private readonly runs = new Map<string, ManagedRun>();
  private readonly threadByConversationId = new Map<string, string>();
  private initialization: Promise<void> | undefined;

  constructor(
    private readonly transport: CodexTransport,
    options: RunServiceOptions = {},
  ) {
    this.createRunId = options.createRunId ?? (() => `run_${randomUUID()}`);
    this.createApprovalId =
      options.createApprovalId ?? (() => `approval_${randomUUID()}`);
    this.now = options.now ?? (() => new Date().toISOString());
    this.skillCatalog = options.skillCatalog;
    this.conversationModel = options.conversationModel;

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
    const selectedSkill = input.skillName
      ? await this.requireSkillCatalog().resolve(input.skillName)
      : undefined;
    const codexThreadId = input.conversationId
      ? await this.resumeConversation(input.conversationId)
      : await this.startConversation();
    const conversationId = conversationIdFor(codexThreadId);
    this.threadByConversationId.set(conversationId, codexThreadId);

    const runId = this.createRunId();
    const run: ManagedRun = {
      runId,
      codexThreadId,
      codexTurnId: "",
      events: [],
      listeners: new Set(),
      approvals: new Map(),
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
        input: turnInput(input.request, selectedSkill),
      });
      run.codexTurnId = turnIdFrom(turnStart);
    } catch {
      this.complete(runId, "failed");
    }

    return { runId, conversationId };
  }

  eventsFor(runId: string): readonly BrowserVisibleRunEvent[] {
    return this.requireRun(runId).events;
  }

  async listConversations(): Promise<ConversationSummary[]> {
    await this.ensureInitialized();
    const response = await this.transport.request("thread/list", {
      limit: 100,
      archived: false,
      ...(this.conversationModel
        ? { modelProviders: [this.conversationModel.provider] }
        : {}),
    });
    const threads =
      isRecord(response) && Array.isArray(response.data) ? response.data : [];
    return threads.flatMap((thread) => {
      const summary = conversationSummaryFromThread(thread);
      if (summary) {
        this.threadByConversationId.set(summary.id, thread.id as string);
        return [summary];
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
    this.threadByConversationId.set(summary.id, codexThreadId);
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
    await this.transport.request("thread/setName", {
      threadId: await this.codexThreadIdFor(conversationId),
      name,
    });
  }

  async archiveConversation(conversationId: string): Promise<void> {
    const codexThreadId = await this.codexThreadIdFor(conversationId);
    await this.transport.request("thread/archive", { threadId: codexThreadId });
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

  subscribe(
    runId: string,
    listener: (event: BrowserVisibleRunEvent) => void,
  ): () => void {
    const run = this.requireRun(runId);
    run.listeners.add(listener);
    return () => run.listeners.delete(listener);
  }

  async approve(runId: string, approvalId: string): Promise<void> {
    const run = this.requireRun(runId);
    const pending = run.approvals.get(approvalId);
    if (!pending) {
      throw new Error("Approval is not pending for this run");
    }

    run.approvals.delete(approvalId);
    await this.transport.respond(pending.id, { decision: "accept" });
  }

  private async startConversation(): Promise<string> {
    const threadStart = await this.transport.request("thread/start", {
      ephemeral: false,
      approvalPolicy: "on-request",
      approvalsReviewer: "user",
      ...this.conversationModelOverrides(),
    });
    return threadIdFrom(threadStart);
  }

  private async resumeConversation(conversationId: string): Promise<string> {
    const codexThreadId = await this.codexThreadIdFor(conversationId);
    await this.transport.request("thread/resume", {
      threadId: codexThreadId,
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

  private async codexThreadIdFor(conversationId: string): Promise<string> {
    if (!isConversationId(conversationId)) {
      throw new Error("Unknown conversation");
    }
    const known = this.threadByConversationId.get(conversationId);
    if (known) {
      return known;
    }
    await this.listConversations();
    const resolved = this.threadByConversationId.get(conversationId);
    if (!resolved) {
      throw new Error("Unknown conversation");
    }
    return resolved;
  }

  private ensureInitialized(): Promise<void> {
    this.initialization ??= this.initialize();
    return this.initialization;
  }

  private async initialize(): Promise<void> {
    await this.transport.request("initialize", {
      clientInfo: {
        name: "expert_workbench",
        title: "Expert Workbench",
        version: "0.0.0",
      },
    });
    await this.transport.notify("initialized", {});
  }

  private handleNotification(method: string, params: unknown): void {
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

    if (method === "turn/completed" && isRecord(params.turn)) {
      this.complete(run.runId, completionStatus(params.turn.status));
    }
  }

  private handleServerRequest(
    id: string | number,
    method: string,
    params: unknown,
  ): void {
    if (
      (method !== "item/commandExecution/requestApproval" &&
        method !== "item/fileChange/requestApproval") ||
      !isRecord(params)
    ) {
      return;
    }

    const run = this.runForThread(params.threadId);
    if (!run || run.terminal) {
      return;
    }

    const approvalId = this.createApprovalId();
    run.approvals.set(approvalId, { id });
    this.emit(run.runId, {
      type: "approval.requested",
      runId: run.runId,
      occurredAt: this.now(),
      approvalId,
      message: "Allow the requested local action to continue?",
    });
  }

  private complete(runId: string, status: RunCompletionStatus): void {
    const run = this.requireRun(runId);
    if (run.terminal) {
      return;
    }

    run.terminal = true;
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

  private requireSkillCatalog(): SkillCatalog {
    if (!this.skillCatalog) {
      throw new Error("Skills are not configured for this Gateway");
    }
    return this.skillCatalog;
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
  };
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
      .filter(Boolean)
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

function turnInput(
  request: string,
  skill: ResolvedSkill | undefined,
): unknown[] {
  if (!skill) {
    return [{ type: "text", text: request }];
  }
  return [
    { type: "text", text: `$${skill.name}` },
    { type: "skill", name: skill.name, path: skill.path },
    { type: "text", text: request },
  ];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}
