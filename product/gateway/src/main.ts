import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { CodexProcess } from "./codex-process.js";
import { chatProviderProfileFor } from "./chat-provider-profile.js";
import { createHttpServer } from "./http-server.js";
import { ProductStateStore } from "./product-state-store.js";
import { createResponsesBridge } from "./responses-bridge.js";
import { verifyForkRuntime } from "./runtime-binary.js";
import { isolatedRuntimeEnvironment } from "./runtime-environment.js";
import { RunService, type BrowserRunService } from "./run-service.js";
import { CodexSkillCatalog } from "./skill-catalog.js";

const workspace = resolve(
  fileURLToPath(new URL("../../../../", import.meta.url)),
);
const localEnvironment = resolve(workspace, ".env.local");
if (existsSync(localEnvironment)) {
  process.loadEnvFile(localEnvironment);
}

const port = Number.parseInt(process.env.EWS_GATEWAY_PORT ?? "4318", 10);
if (!Number.isInteger(port) || port < 0 || port > 65_535) {
  throw new Error("EWS_GATEWAY_PORT must be a valid TCP port");
}

void startGateway().catch((error: unknown) => {
  const message =
    error instanceof Error ? error.message : "unknown startup error";
  console.error(
    `EWS-runtime Gateway failed to start: ${redactLogMessage(message)}`,
  );
  process.exitCode = 1;
});

function chatConfigurationFrom(environment: NodeJS.ProcessEnv):
  | {
      baseUrl: string;
      apiKey: string;
      model: string;
      modelDisplayName: string;
      profile: ReturnType<typeof chatProviderProfileFor>;
    }
  | undefined {
  const baseUrl = environment.EWS_CHAT_COMPLETIONS_BASE_URL;
  const apiKey = environment.EWS_CHAT_COMPLETIONS_API_KEY;
  const model = environment.EWS_CHAT_COMPLETIONS_MODEL;
  const modelDisplayName = environment.EWS_CHAT_COMPLETIONS_MODEL_NAME;
  const profileName = environment.EWS_CHAT_COMPLETIONS_PROFILE;
  if (!baseUrl && !apiKey && !model && !profileName) {
    return undefined;
  }
  if (!baseUrl || !apiKey || !model) {
    throw new Error(
      "EWS_CHAT_COMPLETIONS_BASE_URL, EWS_CHAT_COMPLETIONS_API_KEY, and EWS_CHAT_COMPLETIONS_MODEL must be set together",
    );
  }
  return {
    baseUrl,
    apiKey,
    model,
    modelDisplayName: modelDisplayName || model,
    profile: chatProviderProfileFor(profileName),
  };
}

async function startGateway(): Promise<void> {
  const chatConfiguration = chatConfigurationFrom(process.env);
  const stateDirectory = resolve(
    process.env.EWS_RUNTIME_STATE_DIR ?? resolve(homedir(), ".ews-runtime"),
  );
  const runtimeHome = resolve(stateDirectory, "codex-home");
  await mkdir(runtimeHome, { recursive: true, mode: 0o700 });
  const bridgeToken = chatConfiguration ? randomUUID() : undefined;
  const bridge = chatConfiguration
    ? createResponsesBridge({
        ...chatConfiguration,
        accessToken: bridgeToken,
        onDiagnostic: (diagnostic) => {
          console.info(
            `Chat Completions bridge diagnostic: ${JSON.stringify(diagnostic)}`,
          );
        },
      })
    : undefined;
  const bridgeBaseUrl = bridge ? await listen(bridge) : undefined;
  const appServerArgs =
    chatConfiguration && bridgeBaseUrl
      ? codexBridgeArgs({
          baseUrl: bridgeBaseUrl,
          model: chatConfiguration.model,
        })
      : ["app-server", "--listen", "stdio://"];
  const runtimeDiagnostic = await verifyForkRuntime({
    workspace,
    environment: process.env,
    appServerArgs,
    ...(chatConfiguration
      ? {
          model: {
            id: chatConfiguration.model,
            displayName: chatConfiguration.modelDisplayName,
            provider: "ews_chat_bridge",
          },
        }
      : {}),
  });
  console.info(`EWS-runtime diagnostic: ${JSON.stringify(runtimeDiagnostic)}`);
  console.info(`EWS-runtime isolated Codex home: ${runtimeHome}`);
  const projectStore = await ProductStateStore.open({
    stateFile: resolve(stateDirectory, "product-state.json"),
    defaultProject: { cwd: workspace, name: "EWS-runtime" },
  });
  const { service, closeTransport } = codexRunService(
    workspace,
    runtimeDiagnostic.binaryPath,
    appServerArgs,
    projectStore,
    runtimeHome,
    chatConfiguration && bridgeBaseUrl && bridgeToken
      ? {
          baseUrl: bridgeBaseUrl,
          model: chatConfiguration.model,
          modelDisplayName: chatConfiguration.modelDisplayName,
          token: bridgeToken,
        }
      : undefined,
  );
  const server = createHttpServer(service, { projectStore, runtimeDiagnostic });
  server.listen(port, "127.0.0.1");

  const close = (): void => {
    closeTransport();
    bridge?.close();
    server.close();
  };
  process.once("SIGINT", close);
  process.once("SIGTERM", close);
}

function codexRunService(
  workspace: string,
  codexCommand: string,
  appServerArgs: string[],
  projectStore: ProductStateStore,
  runtimeHome: string,
  bridge:
    | {
        baseUrl: string;
        model: string;
        modelDisplayName: string;
        token: string;
      }
    | undefined,
): {
  service: BrowserRunService;
  closeTransport: () => void;
} {
  const transport = CodexProcess.start(
    bridge
      ? {
          command: codexCommand,
          cwd: workspace,
          args: appServerArgs,
          env: isolatedRuntimeEnvironment(
            process.env,
            runtimeHome,
            bridge.token,
          ),
          onUnexpectedExit: stopGatewayAfterRuntimeFailure,
        }
      : {
          command: codexCommand,
          cwd: workspace,
          args: appServerArgs,
          env: isolatedRuntimeEnvironment(process.env, runtimeHome),
          onUnexpectedExit: stopGatewayAfterRuntimeFailure,
        },
  );
  const fixtureRoot = resolve(workspace, "product", "skills");
  const skillCatalog = new CodexSkillCatalog(transport, {
    cwd: workspace,
    fixtureRoot,
    allowlist: {
      "research-demo": resolve(fixtureRoot, "research-demo", "SKILL.md"),
    },
  });
  return {
    service: new RunService(transport, {
      skillCatalog,
      projectResolver: projectStore,
      ...(bridge
        ? {
            conversationModel: {
              id: bridge.model,
              displayName: bridge.modelDisplayName,
              provider: "ews_chat_bridge",
            },
          }
        : {}),
    }),
    closeTransport: () => transport.close(),
  };
}

function stopGatewayAfterRuntimeFailure(error: Error): void {
  console.error(
    `Current-fork Codex runtime stopped unexpectedly: ${redactLogMessage(error.message)}`,
  );
  process.exitCode = 1;
  setImmediate(() => process.exit(1));
}

function redactLogMessage(value: string): string {
  return value
    .replace(/Bearer\s+\S+/giu, "Bearer [REDACTED]")
    .replace(
      /((?:api[_-]?key|token|secret|password)\s*[:=]\s*)\S+/giu,
      "$1[REDACTED]",
    )
    .replace(
      /\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{8,})\b/giu,
      "[REDACTED]",
    )
    .slice(0, 500);
}

function codexBridgeArgs(bridge: { baseUrl: string; model: string }): string[] {
  return [
    "app-server",
    "-c",
    'model_provider="ews_chat_bridge"',
    "-c",
    `model=${tomlString(bridge.model)}`,
    "-c",
    'model_providers.ews_chat_bridge.name="EWS Chat bridge"',
    "-c",
    `model_providers.ews_chat_bridge.base_url=${tomlString(`${bridge.baseUrl}/v1`)}`,
    "-c",
    'model_providers.ews_chat_bridge.env_key="EWS_CODEX_BRIDGE_TOKEN"',
    "-c",
    'model_providers.ews_chat_bridge.wire_api="responses"',
    "--listen",
    "stdio://",
  ];
}

function tomlString(value: string): string {
  return JSON.stringify(value);
}

async function listen(
  server: ReturnType<typeof createResponsesBridge>,
): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("The local Responses bridge did not bind a TCP port");
  }
  return `http://127.0.0.1:${address.port}`;
}
