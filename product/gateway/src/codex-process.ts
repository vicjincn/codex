import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";

import type { CodexTransport } from "./run-service.js";

type RpcId = string | number;

type RpcMessage = {
  id?: unknown;
  method?: unknown;
  params?: unknown;
  result?: unknown;
  error?: unknown;
};

type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
};

export type CodexProcessOptions = {
  command?: string;
  args?: readonly string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
};

/** A JSONL JSON-RPC client for a locally spawned `codex app-server` process. */
export class CodexProcess implements CodexTransport {
  private readonly pending = new Map<RpcId, PendingRequest>();
  private nextId = 1;
  private notificationListener:
    | ((method: string, params: unknown) => void)
    | undefined;
  private requestListener:
    | ((id: string | number, method: string, params: unknown) => void)
    | undefined;

  private constructor(private readonly child: ChildProcessWithoutNullStreams) {
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on("line", (line) => this.handleLine(line));
    child.on("error", (error) => this.rejectPending(error));
    child.on("exit", (code, signal) => {
      this.rejectPending(
        new Error(
          `codex app-server exited before completing a request (${code ?? signal ?? "unknown"})`,
        ),
      );
    });
  }

  static start(options: CodexProcessOptions = {}): CodexProcess {
    const child = spawn(
      options.command ?? "codex",
      options.args ?? ["app-server", "--stdio"],
      {
        cwd: options.cwd,
        env: options.env,
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    return new CodexProcess(child);
  }

  request(method: string, params: unknown): Promise<unknown> {
    const id = this.nextId++;
    return new Promise<unknown>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.send({ id, method, params });
    });
  }

  async notify(method: string, params: unknown): Promise<void> {
    this.send({ method, params });
  }

  async respond(id: RpcId, result: unknown): Promise<void> {
    this.send({ id, result });
  }

  onNotification(listener: (method: string, params: unknown) => void): void {
    this.notificationListener = listener;
  }

  onRequest(
    listener: (id: string | number, method: string, params: unknown) => void,
  ): void {
    this.requestListener = listener;
  }

  close(): void {
    this.child.kill();
  }

  private send(message: Record<string, unknown>): void {
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private handleLine(line: string): void {
    let message: RpcMessage;
    try {
      message = JSON.parse(line) as RpcMessage;
    } catch {
      return;
    }

    if (isRpcId(message.id) && ("result" in message || "error" in message)) {
      const pending = this.pending.get(message.id);
      if (!pending) {
        return;
      }
      this.pending.delete(message.id);
      if (message.error !== undefined) {
        pending.reject(
          new Error(
            `codex app-server rejected the request: ${rpcErrorMessage(message.error)}`,
          ),
        );
      } else {
        pending.resolve(message.result);
      }
      return;
    }

    if (isRpcId(message.id) && typeof message.method === "string") {
      this.requestListener?.(message.id, message.method, message.params);
      return;
    }

    if (typeof message.method === "string") {
      this.notificationListener?.(message.method, message.params);
    }
  }

  private rejectPending(error: Error): void {
    for (const pending of this.pending.values()) {
      pending.reject(error);
    }
    this.pending.clear();
  }
}

function isRpcId(value: unknown): value is RpcId {
  return typeof value === "string" || typeof value === "number";
}

function rpcErrorMessage(value: unknown): string {
  if (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as Record<string, unknown>).message === "string"
  ) {
    return (value as Record<string, unknown>).message as string;
  }
  return "unknown app-server error";
}
