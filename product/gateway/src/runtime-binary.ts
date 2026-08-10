import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

type RuntimeModel = {
  id: string;
  displayName: string;
  provider: string;
};

type VerifyOptions = {
  workspace: string;
  environment: NodeJS.ProcessEnv;
  readVersion?: (binaryPath: string) => Promise<string>;
  readSourceCommit?: (workspace: string) => Promise<string>;
  appServerArgs?: string[];
  model?: RuntimeModel;
};

export type RuntimeDiagnostic = {
  binaryPath: string;
  version: string;
  sourceCommit: string;
  buildSource: "current-fork-release";
  runtime: "Codex app-server v2";
  appServerArgs: string;
  webBuildVersion: string;
  modelId: string;
  modelDisplayName: string;
  modelProvider: string;
  reasoningEffort: string;
  status: "running";
  lastError: string | null;
};

export async function verifyForkRuntime(
  options: VerifyOptions,
): Promise<RuntimeDiagnostic> {
  if (options.environment.EWS_CODEX_APP_SERVER_COMMAND) {
    throw new Error(
      "EWS_CODEX_APP_SERVER_COMMAND is not supported; EWS-runtime always starts the current fork release binary",
    );
  }
  const binaryPath = resolve(
    options.workspace,
    "codex-rs",
    "target",
    "release",
    "codex",
  );
  const configured = options.environment.EWS_CODEX_COMMAND;
  if (configured && resolve(configured) !== binaryPath) {
    throw new Error(
      "EWS_CODEX_COMMAND must be the release binary built from this checkout",
    );
  }

  try {
    if (!(await stat(binaryPath)).isFile()) {
      throw new Error("not a file");
    }
    await access(binaryPath, constants.X_OK);
  } catch {
    throw new Error(
      "The current fork release binary is missing; rebuild codex-rs/target/release/codex before starting EWS-runtime",
    );
  }

  const version = (
    await (options.readVersion ?? readCodexVersion)(binaryPath)
  ).trim();
  const sourceCommit = (
    await (options.readSourceCommit ?? readGitCommit)(options.workspace)
  ).trim();
  if (!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/u.test(sourceCommit)) {
    throw new Error("Cannot verify the current EWS-runtime source commit");
  }
  const appServerArgs = summarizeAppServerArgs(
    options.appServerArgs ?? ["app-server", "--listen", "stdio://"],
  );
  const model = options.model ?? {
    id: "runtime-configured",
    displayName: "Runtime configured model",
    provider: "runtime-configured",
  };
  return {
    binaryPath,
    version,
    sourceCommit,
    buildSource: "current-fork-release",
    runtime: "Codex app-server v2",
    appServerArgs,
    webBuildVersion: `web@${sourceCommit.slice(0, 12)}`,
    modelId: model.id,
    modelDisplayName: model.displayName,
    modelProvider: model.provider,
    reasoningEffort:
      options.environment.EWS_REASONING_EFFORT ?? "providerDefault",
    status: "running",
    lastError: null,
  };
}

async function readCodexVersion(binaryPath: string): Promise<string> {
  const { stdout } = await execFileAsync(binaryPath, ["--version"], {
    encoding: "utf8",
  });
  return stdout;
}

async function readGitCommit(workspace: string): Promise<string> {
  const { stdout } = await execFileAsync(
    "git",
    ["-C", workspace, "rev-parse", "HEAD"],
    { encoding: "utf8" },
  );
  return stdout;
}

function summarizeAppServerArgs(args: string[]): string {
  if (
    args[0] !== "app-server" ||
    !args.some(
      (argument, index) =>
        argument === "--listen" && args[index + 1] === "stdio://",
    )
  ) {
    throw new Error(
      "EWS-runtime must start the current fork in app-server stdio mode",
    );
  }
  const summary = args
    .join(" ")
    .replace(
      /((?:api[_-]?key|token|secret|password)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|\S+)/giu,
      "$1[REDACTED]",
    )
    .replace(/(\bbearer\s+)\S+/giu, "$1[REDACTED]");
  if (summary.length > 8_192 || /[\u0000-\u001f\u007f]/u.test(summary)) {
    throw new Error("Invalid app-server argument summary");
  }
  return summary;
}
