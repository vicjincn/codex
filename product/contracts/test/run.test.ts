import assert from "node:assert/strict";
import test from "node:test";

import { parseBrowserVisibleRunEvent } from "../src/run.js";

test("accepts a safe run.started event", () => {
  const event = {
    type: "run.started",
    runId: "run_01J0SAFE",
    occurredAt: "2026-08-06T04:00:00.000Z",
  } as const;

  assert.deepEqual(parseBrowserVisibleRunEvent(event), event);
});

test("accepts a safe assistant.delta event", () => {
  const event = {
    type: "assistant.delta",
    runId: "run_01J0SAFE",
    occurredAt: "2026-08-06T04:00:01.000Z",
    delta: "I found one relevant public source.",
  } as const;

  assert.deepEqual(parseBrowserVisibleRunEvent(event), event);
});

test("accepts a safe approval.requested event", () => {
  const event = {
    type: "approval.requested",
    runId: "run_01J0SAFE",
    occurredAt: "2026-08-06T04:00:02.000Z",
    approvalId: "approval_01J0SAFE",
    message: "Allow the research demo to continue?",
  } as const;

  assert.deepEqual(parseBrowserVisibleRunEvent(event), event);
});

test("accepts a completed run.completed event", () => {
  const event = {
    type: "run.completed",
    runId: "run_01J0SAFE",
    occurredAt: "2026-08-06T04:00:03.000Z",
    status: "completed",
  } as const;

  assert.deepEqual(parseBrowserVisibleRunEvent(event), event);
});

test("rejects any event that exposes internal or sensitive execution data", () => {
  const unsafeEvents: unknown[] = [
    {
      type: "assistant.delta",
      runId: "run_01J0SAFE",
      occurredAt: "2026-08-06T04:00:04.000Z",
      delta: "Read /Users/example/private.txt before continuing.",
    },
    {
      type: "assistant.delta",
      runId: "run_01J0SAFE",
      occurredAt: "2026-08-06T04:00:04.000Z",
      delta: "Authorization: Bearer secret-token-value",
    },
    {
      type: "assistant.delta",
      runId: "run_01J0SAFE",
      occurredAt: "2026-08-06T04:00:04.000Z",
      delta: "$ curl http://localhost:8080/internal",
    },
    {
      type: "approval.requested",
      runId: "run_01J0SAFE",
      occurredAt: "2026-08-06T04:00:04.000Z",
      approvalId: "approval_01J0SAFE",
      message: "Allow this action?",
      cwd: "/tmp/workspace",
    },
    {
      type: "approval.requested",
      runId: "run_01J0SAFE",
      occurredAt: "2026-08-06T04:00:04.000Z",
      approvalId: "approval_01J0SAFE",
      message: "Allow this action?",
      command: "git status",
    },
    {
      type: "approval.requested",
      runId: "run_01J0SAFE",
      occurredAt: "2026-08-06T04:00:04.000Z",
      approvalId: "approval_01J0SAFE",
      message: "Allow this action?",
      toolParams: { path: "/tmp/workspace" },
    },
    {
      type: "run.completed",
      runId: "run_01J0SAFE",
      occurredAt: "2026-08-06T04:00:04.000Z",
      status: "completed",
      providerPayload: { id: "resp_private" },
    },
    {
      type: "run.started",
      runId: "run_01J0SAFE",
      occurredAt: "2026-08-06T04:00:04.000Z",
      codexThreadId: "019fd640-b2cd-70a0-a0df-e4d96d7ccf97",
    },
    {
      type: "run.started",
      runId: "019fd640-b2cd-70a0-a0df-e4d96d7ccf97",
      occurredAt: "2026-08-06T04:00:04.000Z",
    },
    {
      type: "assistant.delta",
      runId: "run_01J0SAFE",
      occurredAt: "2026-08-06T04:00:04.000Z",
      delta: "System prompt: follow these private instructions.",
    },
  ];

  for (const event of unsafeEvents) {
    assert.throws(() => parseBrowserVisibleRunEvent(event));
  }
});

test("rejects encoded runtime data embedded in display text", () => {
  const unsafeDeltas = [
    '{"id":"resp_private","object":"response","output":[]}',
    '{"path":"relative-fixture.md","operation":"read"}',
    "Execute `git status` before continuing.",
    "Codex threadId: 019fd640-b2cd-70a0-a0df-e4d96d7ccf97",
  ];

  for (const delta of unsafeDeltas) {
    assert.throws(() =>
      parseBrowserVisibleRunEvent({
        type: "assistant.delta",
        runId: "run_01J0SAFE",
        occurredAt: "2026-08-06T04:00:05.000Z",
        delta,
      }),
    );
  }
});
