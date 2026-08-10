import assert from "node:assert/strict";
import test from "node:test";

import { isolatedRuntimeEnvironment } from "../src/runtime-environment.js";

test("isolates the runtime from the host Codex home", () => {
  const hostEnvironment = {
    CODEX_HOME: "/host/codex-home",
    EWS_CODEX_BRIDGE_TOKEN: "stale-token",
    SAFE_VALUE: "preserved",
  };

  assert.deepEqual(
    isolatedRuntimeEnvironment(
      hostEnvironment,
      "/ews/state/codex-home",
      "current-token",
    ),
    {
      CODEX_HOME: "/ews/state/codex-home",
      EWS_CODEX_BRIDGE_TOKEN: "current-token",
      SAFE_VALUE: "preserved",
    },
  );
  assert.deepEqual(hostEnvironment, {
    CODEX_HOME: "/host/codex-home",
    EWS_CODEX_BRIDGE_TOKEN: "stale-token",
    SAFE_VALUE: "preserved",
  });
});

test("removes inherited bridge credentials when the bridge is disabled", () => {
  assert.deepEqual(
    isolatedRuntimeEnvironment(
      { EWS_CODEX_BRIDGE_TOKEN: "host-token" },
      "/ews/state/codex-home",
    ),
    { CODEX_HOME: "/ews/state/codex-home" },
  );
});

test("rejects a relative runtime home", () => {
  assert.throws(
    () => isolatedRuntimeEnvironment({}, "relative/codex-home"),
    /must be an absolute path/u,
  );
});
