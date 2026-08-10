import assert from "node:assert/strict";
import type { SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import test from "node:test";

import { GatewaySupervisor } from "../src/gateway-supervisor.js";

class FakeChild extends EventEmitter {
  killed = false;

  kill(): boolean {
    this.killed = true;
    return true;
  }
}

test("starts only the checkout Gateway with the checkout release runtime", async () => {
  const calls: Array<{
    command: string;
    args: string[];
    options: SpawnOptions;
  }> = [];
  const child = new FakeChild();
  const statuses: string[] = [];
  const supervisor = new GatewaySupervisor({
    electronExecutable:
      "/Applications/EWS-runtime.app/Contents/MacOS/EWS-runtime",
    paths: {
      workspace: "/workspace/EWS-Codex",
      runtimeBinary: "/workspace/EWS-Codex/codex-rs/target/release/codex",
      gatewayEntry: "/workspace/EWS-Codex/product/gateway/dist/src/main.js",
      webRoot: "/workspace/EWS-Codex/product/web/dist",
    },
    environment: { EWS_CHAT_COMPLETIONS_MODEL: "hy3" },
    verifyPaths: async () => undefined,
    waitUntilHealthy: async (origin) => {
      assert.equal(origin, "http://127.0.0.1:4318");
    },
    spawnProcess: (command, args, options) => {
      calls.push({ command, args, options });
      return child;
    },
    onStatus: (status) => statuses.push(status),
  });

  await supervisor.start();

  assert.equal(calls.length, 1);
  assert.equal(
    calls[0]?.command,
    "/Applications/EWS-runtime.app/Contents/MacOS/EWS-runtime",
  );
  assert.deepEqual(calls[0]?.args, [
    "/workspace/EWS-Codex/product/gateway/dist/src/main.js",
  ]);
  assert.equal(calls[0]?.options.cwd, "/workspace/EWS-Codex");
  assert.equal(
    calls[0]?.options.env?.EWS_CODEX_COMMAND,
    "/workspace/EWS-Codex/codex-rs/target/release/codex",
  );
  assert.equal(calls[0]?.options.env?.ELECTRON_RUN_AS_NODE, "1");
  assert.deepEqual(statuses, ["starting", "running"]);

  supervisor.stop();
  assert.equal(child.killed, true);
});

test("limits automatic Gateway restarts and reports a terminal failure", async () => {
  const children: FakeChild[] = [];
  const statuses: string[] = [];
  const supervisor = new GatewaySupervisor({
    electronExecutable: "/ews-runtime",
    paths: {
      workspace: "/workspace/EWS-Codex",
      runtimeBinary: "/workspace/EWS-Codex/codex-rs/target/release/codex",
      gatewayEntry: "/workspace/EWS-Codex/product/gateway/dist/src/main.js",
      webRoot: "/workspace/EWS-Codex/product/web/dist",
    },
    environment: {},
    restartDelays: [0, 0],
    verifyPaths: async () => undefined,
    waitUntilHealthy: async () => undefined,
    spawnProcess: () => {
      const child = new FakeChild();
      children.push(child);
      return child;
    },
    onStatus: (status) => statuses.push(status),
  });

  await supervisor.start();
  children[0]?.emit("exit", 1, null);
  await new Promise((resolve) => setTimeout(resolve, 5));
  children[1]?.emit("exit", 1, null);
  await new Promise((resolve) => setTimeout(resolve, 5));
  children[2]?.emit("exit", 1, null);
  await new Promise((resolve) => setTimeout(resolve, 5));

  assert.equal(children.length, 3);
  assert.equal(statuses.at(-1), "failed");
  supervisor.stop();
});

test("stops an unhealthy checkout Gateway instead of leaving an orphan", async () => {
  const child = new FakeChild();
  const statuses: string[] = [];
  const supervisor = new GatewaySupervisor({
    electronExecutable: "/ews-runtime",
    paths: {
      workspace: "/workspace/EWS-Codex",
      runtimeBinary: "/workspace/EWS-Codex/codex-rs/target/release/codex",
      gatewayEntry: "/workspace/EWS-Codex/product/gateway/dist/src/main.js",
      webRoot: "/workspace/EWS-Codex/product/web/dist",
    },
    environment: {},
    verifyPaths: async () => undefined,
    waitUntilHealthy: async () => {
      throw new Error("wrong runtime identity");
    },
    spawnProcess: () => child,
    onStatus: (status) => statuses.push(status),
  });

  await assert.rejects(supervisor.start(), /wrong runtime identity/u);
  assert.equal(child.killed, true);
  assert.deepEqual(statuses, ["starting", "failed"]);
});
