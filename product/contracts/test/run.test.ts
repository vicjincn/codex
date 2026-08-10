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

test("accepts a safe Agent activity event", () => {
  const event = {
    type: "activity.updated",
    runId: "run_01J0SAFE",
    occurredAt: "2026-08-06T04:00:01.000Z",
    activityId: "activity_01J0SAFE",
    kind: "command",
    status: "running",
    label: "正在执行命令",
  } as const;

  assert.deepEqual(parseBrowserVisibleRunEvent(event), event);
});

test("accepts bounded command execution details without runtime internals", () => {
  const event = {
    type: "activity.updated",
    runId: "run_01J0SAFE",
    occurredAt: "2026-08-06T04:00:01.000Z",
    activityId: "activity_01J0SAFE",
    kind: "command",
    status: "completed",
    label: "命令执行完成",
    command: "EWS_API_KEY=[REDACTED] pnpm test",
    cwd: "/workspace/EWS-Codex",
    exitCode: 0,
    durationMs: 1_234,
  } as const;

  assert.deepEqual(parseBrowserVisibleRunEvent(event), event);
});

test("accepts bounded project-relative file change summaries", () => {
  const event = {
    type: "activity.updated",
    runId: "run_01J0SAFE",
    occurredAt: "2026-08-06T04:00:01.000Z",
    activityId: "activity_01J0SAFE",
    kind: "fileChange",
    status: "completed",
    label: "文件修改完成",
    fileChanges: [
      { path: "product/web/src/App.tsx", operation: "modified" },
      {
        path: "old-name.ts",
        operation: "renamed",
        destination: "new-name.ts",
      },
    ],
  } as const;

  assert.deepEqual(parseBrowserVisibleRunEvent(event), event);
});

test("accepts bounded redacted Agent activity output", () => {
  const event = {
    type: "activity.output",
    runId: "run_01J0SAFE",
    occurredAt: "2026-08-06T04:00:01.000Z",
    activityId: "activity_01J0SAFE",
    delta: "PASS src/App.test.tsx\nEWS_API_KEY=[REDACTED]\n",
  } as const;

  assert.deepEqual(parseBrowserVisibleRunEvent(event), event);
});

test("accepts a bounded task plan", () => {
  const event = {
    type: "plan.updated",
    runId: "run_01J0SAFE",
    occurredAt: "2026-08-06T04:00:01.000Z",
    steps: [
      { step: "审计当前实现", status: "completed" },
      { step: "验证浏览器流程", status: "inProgress" },
      { step: "汇总诊断结果", status: "pending" },
    ],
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
    operationType: "commandExecution",
    target: "Current project workspace",
    risk: "May execute a local command",
  } as const;

  assert.deepEqual(parseBrowserVisibleRunEvent(event), event);
});

test("accepts redacted command and cwd approval details", () => {
  const event = {
    type: "approval.requested",
    runId: "run_01J0SAFE",
    occurredAt: "2026-08-06T04:00:02.000Z",
    approvalId: "approval_01J0SAFE",
    message: "Allow the requested local action to continue?",
    operationType: "commandExecution",
    target: "Current project workspace",
    risk: "May execute a local command",
    command: "EWS_API_KEY=[REDACTED] pnpm test",
    cwd: "/workspace/EWS-Codex",
  } as const;

  assert.deepEqual(parseBrowserVisibleRunEvent(event), event);
});

test("accepts an external permission request and its audit result", () => {
  const requested = {
    type: "approval.requested",
    runId: "run_01J0SAFE",
    occurredAt: "2026-08-06T04:00:02.000Z",
    approvalId: "approval_01J0PERMISSION",
    message: "Allow additional local capability?",
    operationType: "permissions",
    target: "Current project capabilities",
    risk: "May allow network or additional file access",
  } as const;
  const resolved = {
    type: "approval.resolved",
    runId: "run_01J0SAFE",
    occurredAt: "2026-08-06T04:00:03.000Z",
    approvalId: "approval_01J0PERMISSION",
    operationType: "permissions",
    target: "Current project capabilities",
    decision: "acceptForSession",
  } as const;

  assert.deepEqual(parseBrowserVisibleRunEvent(requested), requested);
  assert.deepEqual(parseBrowserVisibleRunEvent(resolved), resolved);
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
    {
      type: "activity.output",
      runId: "run_01J0SAFE",
      occurredAt: "2026-08-06T04:00:04.000Z",
      activityId: "activity_01J0SAFE",
      delta: "Authorization: Bearer secret-token-value",
    },
    {
      type: "activity.updated",
      runId: "run_01J0SAFE",
      occurredAt: "2026-08-06T04:00:04.000Z",
      activityId: "activity_01J0SAFE",
      kind: "command",
      status: "running",
      label: "正在执行命令",
      command: "EWS_API_KEY=secret-token-value pnpm test",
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
