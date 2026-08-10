import assert from "node:assert/strict";
import test from "node:test";

import { CodexProcess } from "../src/codex-process.js";

test("rejects pending work and reports an unexpected runtime exit", async () => {
  let reportExit: ((error: Error) => void) | undefined;
  const unexpectedExit = new Promise<Error>((resolve) => {
    reportExit = resolve;
  });
  const transport = CodexProcess.start({
    command: process.execPath,
    args: ["-e", "setTimeout(() => process.exit(7), 20)"],
    onUnexpectedExit: (error) => reportExit?.(error),
  });

  await assert.rejects(
    transport.request("initialize", {}),
    /exited before completing a request/u,
  );
  assert.match((await unexpectedExit).message, /\(7\)/u);
});

test("does not report an intentional runtime shutdown", async () => {
  let reported = false;
  const transport = CodexProcess.start({
    command: process.execPath,
    args: ["-e", "setInterval(() => {}, 1_000)"],
    onUnexpectedExit: () => {
      reported = true;
    },
  });

  transport.close();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(reported, false);
});
