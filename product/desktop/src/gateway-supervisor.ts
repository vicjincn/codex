import { spawn, type SpawnOptions } from "node:child_process";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { resolve } from "node:path";

import type { DesktopWorkspacePaths } from "./security.js";

export type GatewayStatus = "starting" | "running" | "restarting" | "failed";

type GatewayChild = {
  kill(): boolean;
  once(
    event: "exit",
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): unknown;
};

type GatewaySupervisorOptions = {
  electronExecutable: string;
  paths: DesktopWorkspacePaths;
  environment: NodeJS.ProcessEnv;
  port?: number;
  restartDelays?: number[];
  verifyPaths?: (paths: DesktopWorkspacePaths) => Promise<void>;
  waitUntilHealthy?: (origin: string) => Promise<void>;
  spawnProcess?: (
    command: string,
    args: string[],
    options: SpawnOptions,
  ) => GatewayChild;
  onStatus?: (status: GatewayStatus) => void;
};

/** Supervises the checkout Gateway without resolving a runtime from PATH. */
export class GatewaySupervisor {
  private child: GatewayChild | undefined;
  private restartIndex = 0;
  private restartTimer: NodeJS.Timeout | undefined;
  private stopping = false;
  private readonly port: number;
  private readonly restartDelays: number[];

  constructor(private readonly options: GatewaySupervisorOptions) {
    this.port = options.port ?? 4_318;
    this.restartDelays = options.restartDelays ?? [500, 1_500, 4_000];
  }

  async start(): Promise<void> {
    this.stopping = false;
    this.restartIndex = 0;
    await (this.options.verifyPaths ?? verifyDesktopPaths)(this.options.paths);
    try {
      await this.launch();
    } catch (error) {
      this.options.onStatus?.("failed");
      throw error;
    }
  }

  stop(): void {
    this.stopping = true;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = undefined;
    this.child?.kill();
    this.child = undefined;
  }

  private async launch(): Promise<void> {
    this.options.onStatus?.("starting");
    const child = (this.options.spawnProcess ?? spawnGateway)(
      this.options.electronExecutable,
      [this.options.paths.gatewayEntry],
      {
        cwd: this.options.paths.workspace,
        env: {
          ...this.options.environment,
          ELECTRON_RUN_AS_NODE: "1",
          EWS_CODEX_COMMAND: this.options.paths.runtimeBinary,
          EWS_GATEWAY_PORT: String(this.port),
          EWS_WORKSPACE_ROOT: this.options.paths.workspace,
        },
        stdio: "inherit",
        windowsHide: true,
      },
    );
    this.child = child;
    child.once("exit", () => this.handleUnexpectedExit(child));
    const origin = `http://127.0.0.1:${this.port}`;
    try {
      await (
        this.options.waitUntilHealthy ??
        ((value) => waitForGateway(value, this.options.paths.runtimeBinary))
      )(origin);
    } catch (error) {
      if (this.child === child) this.child = undefined;
      child.kill();
      throw error;
    }
    if (!this.stopping && this.child === child) {
      this.options.onStatus?.("running");
    }
  }

  private handleUnexpectedExit(child: GatewayChild): void {
    if (this.stopping || this.child !== child) return;
    this.child = undefined;
    const delay = this.restartDelays[this.restartIndex];
    if (delay === undefined) {
      this.options.onStatus?.("failed");
      return;
    }
    this.restartIndex += 1;
    this.options.onStatus?.("restarting");
    this.restartTimer = setTimeout(() => {
      this.restartTimer = undefined;
      void this.launch().catch(() => this.options.onStatus?.("failed"));
    }, delay);
  }
}

async function verifyDesktopPaths(paths: DesktopWorkspacePaths): Promise<void> {
  if (
    resolve(paths.workspace, "codex-rs", "target", "release", "codex") !==
    paths.runtimeBinary
  ) {
    throw new Error("Desktop runtime path is not owned by this checkout");
  }
  await access(paths.runtimeBinary, constants.X_OK);
  if (!(await stat(paths.gatewayEntry)).isFile()) {
    throw new Error("Built EWS Gateway entry is missing");
  }
  if (!(await stat(resolve(paths.webRoot, "index.html"))).isFile()) {
    throw new Error("Built EWS Web renderer is missing");
  }
}

async function waitForGateway(
  origin: string,
  expectedBinary: string,
): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const response = await fetch(`${origin}/api/runtime`);
      const value = (await response.json()) as {
        runtime?: { binaryPath?: unknown; appServerArgs?: unknown };
      };
      if (
        response.ok &&
        value.runtime?.binaryPath === expectedBinary &&
        typeof value.runtime.appServerArgs === "string" &&
        value.runtime.appServerArgs.startsWith("app-server ") &&
        value.runtime.appServerArgs.endsWith("--listen stdio://")
      ) {
        return;
      }
    } catch {
      // The supervised Gateway may still be starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("The checkout Gateway did not become healthy");
}

function spawnGateway(
  command: string,
  args: string[],
  options: SpawnOptions,
): GatewayChild {
  return spawn(command, args, options);
}
