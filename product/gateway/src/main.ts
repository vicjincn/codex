import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { CodexProcess } from "./codex-process.js";
import { chatProviderProfileFor } from "./chat-provider-profile.js";
import { createDokiSecretVerifier } from "./doki-auth.js";
import { createHttpServer } from "./http-server.js";
import { createResponsesBridge } from "./responses-bridge.js";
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

void startGateway();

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
  const { service, closeTransport } = codexRunService(
    workspace,
    chatConfiguration && bridgeBaseUrl && bridgeToken
      ? {
          baseUrl: bridgeBaseUrl,
          model: chatConfiguration.model,
          modelDisplayName: chatConfiguration.modelDisplayName,
          token: bridgeToken,
        }
      : undefined,
  );
  const server = createHttpServer(service, {
    verifyDokiSecret: createDokiSecretVerifier(),
  });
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
  const directAppServer = process.env.EWS_CODEX_APP_SERVER_COMMAND;
  const codexCommand = codexCommandFrom(process.env);
  if (bridge && directAppServer) {
    throw new Error(
      "EWS_CODEX_APP_SERVER_COMMAND cannot be used with EWS_CHAT_COMPLETIONS_*; configure a Codex CLI command instead",
    );
  }
  const transport = CodexProcess.start(
    directAppServer
      ? {
          command: directAppServer,
          args: ["--listen", "stdio://"],
          cwd: workspace,
        }
      : bridge
        ? {
            command: codexCommand,
            cwd: workspace,
            args: codexBridgeArgs(bridge),
            env: { ...process.env, EWS_CODEX_BRIDGE_TOKEN: bridge.token },
          }
        : { command: codexCommand, cwd: workspace },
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

function codexCommandFrom(environment: NodeJS.ProcessEnv): string | undefined {
  const command = environment.EWS_CODEX_COMMAND;
  if (!command) {
    return undefined;
  }
  if (!isAbsolute(command)) {
    throw new Error("EWS_CODEX_COMMAND must be an absolute path");
  }
  if (!existsSync(command)) {
    throw new Error("EWS_CODEX_COMMAND must point to an existing Codex binary");
  }
  return command;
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
