import { CodexProcess } from "./codex-process.js";
import { createHttpServer } from "./http-server.js";
import { RunService } from "./run-service.js";

const port = Number.parseInt(process.env.EWS_GATEWAY_PORT ?? "4318", 10);
if (!Number.isInteger(port) || port < 0 || port > 65_535) {
  throw new Error("EWS_GATEWAY_PORT must be a valid TCP port");
}

const directAppServer = process.env.EWS_CODEX_APP_SERVER_COMMAND;
const transport = CodexProcess.start(
  directAppServer
    ? {
        command: directAppServer,
        args: ["--listen", "stdio://"],
        cwd: process.cwd(),
      }
    : { cwd: process.cwd() },
);
const server = createHttpServer(new RunService(transport));
server.listen(port, "127.0.0.1");

const close = (): void => {
  transport.close();
  server.close();
};
process.once("SIGINT", close);
process.once("SIGTERM", close);
