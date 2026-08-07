import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ChatCompletionsRunService } from "./chat-completions-service.js";
import { CodexProcess } from "./codex-process.js";
import { createHttpServer } from "./http-server.js";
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

const chatConfiguration = chatConfigurationFrom(process.env);
const { service, closeTransport } = chatConfiguration
  ? {
      service: new ChatCompletionsRunService(chatConfiguration),
      closeTransport: undefined,
    }
  : codexRunService(workspace);
const server = createHttpServer(service);
server.listen(port, "127.0.0.1");

const close = (): void => {
  closeTransport?.();
  server.close();
};
process.once("SIGINT", close);
process.once("SIGTERM", close);

function chatConfigurationFrom(
  environment: NodeJS.ProcessEnv,
): { baseUrl: string; apiKey: string; model: string } | undefined {
  const baseUrl = environment.EWS_CHAT_COMPLETIONS_BASE_URL;
  const apiKey = environment.EWS_CHAT_COMPLETIONS_API_KEY;
  const model = environment.EWS_CHAT_COMPLETIONS_MODEL;
  if (!baseUrl && !apiKey && !model) {
    return undefined;
  }
  if (!baseUrl || !apiKey || !model) {
    throw new Error(
      "EWS_CHAT_COMPLETIONS_BASE_URL, EWS_CHAT_COMPLETIONS_API_KEY, and EWS_CHAT_COMPLETIONS_MODEL must be set together",
    );
  }
  return { baseUrl, apiKey, model };
}

function codexRunService(workspace: string): {
  service: BrowserRunService;
  closeTransport: () => void;
} {
  const directAppServer = process.env.EWS_CODEX_APP_SERVER_COMMAND;
  const transport = CodexProcess.start(
    directAppServer
      ? {
          command: directAppServer,
          args: ["--listen", "stdio://"],
          cwd: workspace,
        }
      : { cwd: workspace },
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
    service: new RunService(transport, { skillCatalog }),
    closeTransport: () => transport.close(),
  };
}
