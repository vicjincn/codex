import { randomUUID } from "node:crypto";

import {
  parseBrowserVisibleRunEvent,
  type BrowserVisibleRunEvent,
  type RunCompletionStatus,
} from "@ews/contracts";

import type {
  BrowserRunService,
  ConversationMessage,
  PublicRun,
  StartRunInput,
} from "./run-service.js";
import type { BrowserSkill } from "./skill-catalog.js";

const MAX_HISTORY_MESSAGES = 24;
const MAX_HISTORY_CHARACTERS = 32_768;
const MAX_MESSAGE_CHARACTERS = 4_096;

type ChatCompletionsServiceOptions = {
  baseUrl: string;
  apiKey: string;
  model: string;
  createRunId?: () => string;
  now?: () => string;
  fetchFn?: typeof fetch;
};

type ManagedRun = {
  runId: string;
  events: BrowserVisibleRunEvent[];
  listeners: Set<(event: BrowserVisibleRunEvent) => void>;
  terminal: boolean;
};

/** Streams an OpenAI-compatible chat model through the browser-safe run contract. */
export class ChatCompletionsRunService implements BrowserRunService {
  private readonly createRunId: () => string;
  private readonly now: () => string;
  private readonly fetchFn: typeof fetch;
  private readonly endpoint: string;
  private readonly runs = new Map<string, ManagedRun>();

  constructor(private readonly options: ChatCompletionsServiceOptions) {
    this.createRunId = options.createRunId ?? (() => `run_${randomUUID()}`);
    this.now = options.now ?? (() => new Date().toISOString());
    this.fetchFn = options.fetchFn ?? fetch;
    this.endpoint = endpointFor(options.baseUrl);
  }

  async createRun(input: StartRunInput): Promise<PublicRun> {
    const messages = messagesFor(input);
    const runId = this.createRunId();
    this.runs.set(runId, {
      runId,
      events: [],
      listeners: new Set(),
      terminal: false,
    });
    this.emit(runId, {
      type: "run.started",
      runId,
      occurredAt: this.now(),
    });
    void this.stream(runId, messages);
    return { runId };
  }

  eventsFor(runId: string): readonly BrowserVisibleRunEvent[] {
    return this.requireRun(runId).events;
  }

  async listSkills(): Promise<BrowserSkill[]> {
    return [];
  }

  subscribe(
    runId: string,
    listener: (event: BrowserVisibleRunEvent) => void,
  ): () => void {
    const run = this.requireRun(runId);
    run.listeners.add(listener);
    return () => run.listeners.delete(listener);
  }

  async approve(_runId: string, _approvalId: string): Promise<void> {
    throw new Error("This model provider does not request local approvals");
  }

  private async stream(
    runId: string,
    messages: readonly ConversationMessage[],
  ): Promise<void> {
    try {
      const response = await this.fetchFn(this.endpoint, {
        method: "POST",
        headers: {
          "Accept": "text/event-stream",
          "Authorization": `Bearer ${this.options.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: this.options.model,
          messages,
          stream: true,
        }),
      });
      if (!response.ok || !response.body) {
        throw new Error("The model provider did not open a stream");
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let pending = "";
      let streamEnded = false;

      while (!streamEnded) {
        const next = await reader.read();
        pending += decoder.decode(next.value, { stream: !next.done });
        const records = pending.split(/\r?\n\r?\n/u);
        pending = records.pop() ?? "";
        for (const record of records) {
          if (this.projectRecord(runId, record)) {
            streamEnded = true;
            await reader.cancel();
            break;
          }
        }
        if (next.done) {
          break;
        }
      }

      if (pending) {
        this.projectRecord(runId, pending);
      }
      this.complete(runId, "completed");
    } catch {
      this.complete(runId, "failed");
    }
  }

  private projectRecord(runId: string, record: string): boolean {
    for (const line of record.split(/\r?\n/u)) {
      if (!line.startsWith("data:")) {
        continue;
      }
      const payload = line.slice("data:".length).trim();
      if (payload === "[DONE]") {
        return true;
      }
      const delta = contentFromChunk(payload);
      if (delta) {
        this.emit(runId, {
          type: "assistant.delta",
          runId,
          occurredAt: this.now(),
          delta,
        });
      }
    }
    return false;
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
    if (run.terminal && event.type !== "run.completed") {
      return;
    }
    try {
      const validated = parseBrowserVisibleRunEvent(event);
      run.events.push(validated);
      for (const listener of run.listeners) {
        listener(validated);
      }
    } catch {
      this.complete(runId, "failed");
    }
  }

  private requireRun(runId: string): ManagedRun {
    const run = this.runs.get(runId);
    if (!run) {
      throw new Error("Run does not exist");
    }
    return run;
  }
}

function endpointFor(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/u, "");
  if (!/^https:\/\//u.test(trimmed)) {
    throw new Error("Chat completions base URL must use HTTPS");
  }
  return `${trimmed}/chat/completions`;
}

function messagesFor(input: StartRunInput): ConversationMessage[] {
  if (
    typeof input.request !== "string" ||
    !input.request.trim() ||
    input.request.length > MAX_MESSAGE_CHARACTERS
  ) {
    throw new Error("A bounded non-empty request is required");
  }
  if (input.history && input.history.length > MAX_HISTORY_MESSAGES) {
    throw new Error("Conversation history exceeds the local limit");
  }
  const history = input.history ?? [];
  if (
    history.reduce((total, message) => total + message.content.length, 0) >
    MAX_HISTORY_CHARACTERS
  ) {
    throw new Error("Conversation history exceeds the local size limit");
  }
  for (const message of history) {
    if (
      (message.role !== "assistant" && message.role !== "user") ||
      !message.content.trim() ||
      message.content.length > MAX_MESSAGE_CHARACTERS
    ) {
      throw new Error("Conversation history is invalid");
    }
  }
  return [...history, { role: "user", content: input.request.trim() }];
}

function contentFromChunk(payload: string): string | undefined {
  try {
    const value: unknown = JSON.parse(payload);
    if (!isRecord(value) || !Array.isArray(value.choices)) {
      return undefined;
    }
    const choice = value.choices[0];
    if (!isRecord(choice) || !isRecord(choice.delta)) {
      return undefined;
    }
    return typeof choice.delta.content === "string"
      ? choice.delta.content
      : undefined;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
