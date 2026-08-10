import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { verifyForkRuntime } from "../src/runtime-binary.js";

test("accepts only the current checkout release binary and records safe diagnostics", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "ews-runtime-binary-"));
  const binary = join(workspace, "codex-rs", "target", "release", "codex");
  await mkdir(join(workspace, "codex-rs", "target", "release"), {
    recursive: true,
  });
  await writeFile(binary, "fixture");
  await chmod(binary, 0o700);

  try {
    assert.deepEqual(
      await verifyForkRuntime({
        workspace,
        environment: { EWS_CODEX_COMMAND: binary },
        readVersion: async (path) => {
          assert.equal(path, binary);
          return "codex-cli 0.137.0";
        },
        readSourceCommit: async (path) => {
          assert.equal(path, workspace);
          return "0123456789abcdef0123456789abcdef01234567";
        },
        appServerArgs: [
          "app-server",
          "-c",
          'model_provider="ews_chat_bridge"',
          "--listen",
          "stdio://",
        ],
        model: {
          id: "hy3",
          displayName: "HY3-Ioa",
          provider: "ews_chat_bridge",
        },
      }),
      {
        binaryPath: binary,
        version: "codex-cli 0.137.0",
        sourceCommit: "0123456789abcdef0123456789abcdef01234567",
        buildSource: "current-fork-release",
        runtime: "Codex app-server v2",
        appServerArgs:
          'app-server -c model_provider="ews_chat_bridge" --listen stdio://',
        webBuildVersion: "web@0123456789ab",
        modelId: "hy3",
        modelDisplayName: "HY3-Ioa",
        modelProvider: "ews_chat_bridge",
        reasoningEffort: "providerDefault",
        status: "running",
        lastError: null,
      },
    );

    await assert.rejects(
      verifyForkRuntime({
        workspace,
        environment: { EWS_CODEX_COMMAND: "/usr/local/bin/codex" },
        readVersion: async () => "unexpected",
      }),
      /must be the release binary built from this checkout/u,
    );
    await assert.rejects(
      verifyForkRuntime({
        workspace,
        environment: { EWS_CODEX_APP_SERVER_COMMAND: binary },
        readVersion: async () => "unexpected",
      }),
      /not supported/u,
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("fails explicitly when the current fork release binary is missing", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "ews-runtime-binary-"));
  try {
    await assert.rejects(
      verifyForkRuntime({
        workspace,
        environment: {},
        readVersion: async () => "unexpected",
      }),
      /rebuild codex-rs\/target\/release\/codex/u,
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
