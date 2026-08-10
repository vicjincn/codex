import { isAbsolute } from "node:path";

export function isolatedRuntimeEnvironment(
  environment: NodeJS.ProcessEnv,
  codexHome: string,
  bridgeToken?: string,
): NodeJS.ProcessEnv {
  if (!isAbsolute(codexHome)) {
    throw new Error("EWS-runtime Codex home must be an absolute path");
  }

  const isolated: NodeJS.ProcessEnv = {
    ...environment,
    CODEX_HOME: codexHome,
  };
  if (bridgeToken) {
    isolated.EWS_CODEX_BRIDGE_TOKEN = bridgeToken;
  } else {
    delete isolated.EWS_CODEX_BRIDGE_TOKEN;
  }
  return isolated;
}
