import { randomUUID } from "node:crypto";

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

type RunServiceOptions = {
  createRunId?: () => string;
  createApprovalId?: () => string;
  now?: () => string;
  skillCatalog?: SkillCatalog;
};

export type StartRunInput = {
  request: string;
  skillName?: string;
  history?: readonly ConversationMessage[];
};

type SkillCatalog = {
  list(): Promise<BrowserSkill[]>;
  resolve(name: string): Promise<ResolvedSkill>;
};

export type PublicRun = {
  runId: string;
};

export type BrowserRunService = {
  createRun(input: StartRunInput): Promise<PublicRun>;
  eventsFor(runId: string): readonly BrowserVisibleRunEvent[];
  listSkills(): Promise<BrowserSkill[]>;
  subscribe(
    runId: string,
    listener: (event: BrowserVisibleRunEvent) => void,
  ): () => void;
  approve(runId: string, approvalId: string): Promise<void>;
};

type PendingApproval = {
  id: string | number;
  method: string;
};

type ManagedRun = {
  runId: string;
  codexThreadId: string;
  events: BrowserVisibleRunEvent[];
  listeners: Set<(event: BrowserVisibleRunEvent) => void>;
  approvals: Map<string, PendingApproval>;
  terminal: boolean;
};

export class RunService implements BrowserRunService {
  private readonly createRunId: () => string;
  private readonly createApprovalId: () => string;
  private readonly now: () => string;
  private readonly skillCatalog: SkillCatalog | undefined;
  private readonly runs = new Map<string, ManagedRun>();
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
    const threadStart = await this.transport.request("thread/start", {
      ephemeral: true,
      approvalPolicy: "on-request",
      approvalsReviewer: "user",
    });
    const codexThreadId = threadIdFrom(threadStart);
    const runId = this.createRunId();
    const run: ManagedRun = {
      runId,
      codexThreadId,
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
      await this.transport.request("turn/start", {
        threadId: codexThreadId,
        input: turnInput(input.request, selectedSkill),
      });
    } catch {
      this.complete(runId, "failed");
    }

    return { runId };
  }

  eventsFor(runId: string): readonly BrowserVisibleRunEvent[] {
    return this.requireRun(runId).events;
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
    if (!run || run.terminal) {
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
    run.approvals.set(approvalId, { id, method });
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
      if (!run.terminal) {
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

    for (const run of this.runs.values()) {
      if (run.codexThreadId === threadId) {
        return run;
      }
    }

    return undefined;
  }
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
