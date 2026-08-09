import assert from "node:assert/strict";
import test from "node:test";

import { RunService, type CodexTransport } from "../src/run-service.js";

test("starts a run with the required app-server handshake without exposing a Codex thread ID", async () => {
  const transport = new FakeTransport();
  const service = new RunService(transport, {
    createRunId: () => "run_01J0GATEWAY",
    now: () => "2026-08-06T04:10:00.000Z",
  });

  const run = await service.createRun({
    request: "Give me a concise status update.",
  });

  assert.equal(run.runId, "run_01J0GATEWAY");
  assert.match(run.conversationId, /^conversation_[A-Za-z0-9_-]+$/u);
  assert.deepEqual(
    transport.messages.map(({ method }) => method),
    ["initialize", "initialized", "thread/start", "turn/start"],
  );
  assert.deepEqual(service.eventsFor("run_01J0GATEWAY"), [
    {
      type: "run.started",
      runId: "run_01J0GATEWAY",
      occurredAt: "2026-08-06T04:10:00.000Z",
    },
  ]);
  assert.doesNotMatch(JSON.stringify(run), /thread_private/);
});

test("uses persisted Codex threads for history, resume, rename, and archive", async () => {
  const transport = new FakeTransport({
    "thread/list": {
      data: [
        {
          id: "thread_private",
          name: "周五研究会",
          preview: "研究计划的第一步",
          createdAt: 1_770_000_000,
          updatedAt: 1_770_000_060,
          path: "/private/rollout.jsonl",
        },
      ],
    },
    "thread/read": {
      thread: {
        id: "thread_private",
        name: "周五研究会",
        preview: "研究计划的第一步",
        createdAt: 1_770_000_000,
        updatedAt: 1_770_000_060,
        turns: [
          {
            items: [
              {
                type: "userMessage",
                id: "item_private_user",
                content: [{ type: "text", text: "第一轮问题" }],
              },
              {
                type: "agentMessage",
                id: "item_private_assistant",
                text: "第一轮回答",
              },
            ],
          },
        ],
      },
    },
  });
  const service = new RunService(transport, {
    createRunId: () => "run_01J0PERSISTED",
    now: () => "2026-08-07T06:00:00.000Z",
  });

  const [conversation] = await service.listConversations();
  assert.deepEqual(conversation, {
    id: "conversation_AuvBwtHS2XuBDKpZ0fRa",
    title: "周五研究会",
    createdAt: "2026-02-02T02:40:00.000Z",
    updatedAt: "2026-02-02T02:41:00.000Z",
  });
  assert.doesNotMatch(JSON.stringify(conversation), /thread_private|rollout/u);

  assert.deepEqual(await service.readConversation(conversation.id), {
    ...conversation,
    messages: [
      { role: "user", content: "第一轮问题" },
      { role: "assistant", content: "第一轮回答" },
    ],
  });

  await service.createRun({
    conversationId: conversation.id,
    request: "继续回答",
  });
  await service.renameConversation(conversation.id, "本周研究会");
  await service.archiveConversation(conversation.id);

  assert.deepEqual(
    transport.messages.map(({ method }) => method),
    [
      "initialize",
      "initialized",
      "thread/list",
      "thread/read",
      "thread/resume",
      "turn/start",
      "thread/setName",
      "thread/archive",
    ],
  );
  assert.deepEqual(transport.messages.at(-2), {
    method: "thread/setName",
    params: { threadId: "thread_private", name: "本周研究会" },
  });
});

test("pins the external model identity for new and resumed conversations", async () => {
  const transport = new FakeTransport();
  const runIds = ["run_01J0MODELSTART", "run_01J0MODELRESUME"];
  const service = new RunService(transport, {
    createRunId: () => runIds.shift()!,
    conversationModel: {
      id: "hy3",
      displayName: "HY3-Ioa",
      provider: "ews_chat_bridge",
    },
  });

  const firstRun = await service.createRun({ request: "你是什么模型？" });
  transport.emitNotification("turn/completed", {
    threadId: "thread_private",
    turn: { status: "completed" },
  });
  await service.createRun({
    conversationId: firstRun.conversationId,
    request: "再确认一次。",
  });

  const developerInstructions =
    'This EWS-runtime thread is running model "HY3-Ioa" (provider model ID "hy3") through provider "ews_chat_bridge". The user\'s ~/.codex/config.toml contains defaults for another Codex App and does not describe this thread. When asked about the active model, report this thread metadata and do not infer it from ~/.codex/config.toml.';
  assert.deepEqual(
    transport.messages.filter(
      ({ method }) => method === "thread/start" || method === "thread/resume",
    ),
    [
      {
        method: "thread/start",
        params: {
          ephemeral: false,
          approvalPolicy: "on-request",
          approvalsReviewer: "user",
          model: "hy3",
          modelProvider: "ews_chat_bridge",
          developerInstructions,
        },
      },
      {
        method: "thread/resume",
        params: {
          threadId: "thread_private",
          model: "hy3",
          modelProvider: "ews_chat_bridge",
          developerInstructions,
        },
      },
    ],
  );
});

test("projects streaming events and resolves an approval without leaking app-server data", async () => {
  const transport = new FakeTransport();
  const ids = ["run_01J0STREAM", "approval_01J0STREAM"];
  const service = new RunService(transport, {
    createRunId: () => ids.shift()!,
    createApprovalId: () => ids.shift()!,
    now: () => "2026-08-06T04:11:00.000Z",
  });
  const { runId } = await service.createRun({ request: "Continue the demo." });

  transport.emitNotification("item/agentMessage/delta", {
    threadId: "thread_private",
    delta: "The fixture is ready.",
  });
  transport.emitRequest(42, "item/commandExecution/requestApproval", {
    threadId: "thread_private",
    command: "private command that must not reach the browser",
    cwd: "/private/workspace",
  });

  const approval = service
    .eventsFor(runId)
    .find((event) => event.type === "approval.requested");
  assert.deepEqual(approval, {
    type: "approval.requested",
    runId: "run_01J0STREAM",
    occurredAt: "2026-08-06T04:11:00.000Z",
    approvalId: "approval_01J0STREAM",
    message: "Allow the requested local action to continue?",
  });
  assert.doesNotMatch(
    JSON.stringify(approval),
    /thread_private|private command|workspace/,
  );

  await service.approve(runId, "approval_01J0STREAM");
  assert.deepEqual(transport.responses, [
    { id: 42, result: { decision: "accept" } },
  ]);

  transport.emitNotification("turn/completed", {
    threadId: "thread_private",
    turn: { status: "completed" },
  });
  transport.emitNotification("turn/completed", {
    threadId: "thread_private",
    turn: { status: "completed" },
  });

  assert.deepEqual(service.eventsFor(runId).at(-1), {
    type: "run.completed",
    runId: "run_01J0STREAM",
    occurredAt: "2026-08-06T04:11:00.000Z",
    status: "completed",
  });
  assert.equal(
    service.eventsFor(runId).filter((event) => event.type === "run.completed")
      .length,
    1,
  );
});

test("routes a continued conversation to its latest active run", async () => {
  const transport = new FakeTransport();
  const runIds = ["run_01J0FIRST", "run_01J0SECOND"];
  const service = new RunService(transport, {
    createRunId: () => runIds.shift()!,
    now: () => "2026-08-09T08:00:00.000Z",
  });

  const firstRun = await service.createRun({ request: "第一轮问题" });
  transport.emitNotification("turn/completed", {
    threadId: "thread_private",
    turn: { status: "completed" },
  });

  const secondRun = await service.createRun({
    conversationId: firstRun.conversationId,
    request: "第二轮问题",
  });
  transport.emitNotification("item/agentMessage/delta", {
    threadId: "thread_private",
    delta: "第二轮回答",
  });
  transport.emitNotification("turn/completed", {
    threadId: "thread_private",
    turn: { status: "completed" },
  });

  assert.deepEqual(service.eventsFor(secondRun.runId), [
    {
      type: "run.started",
      runId: "run_01J0SECOND",
      occurredAt: "2026-08-09T08:00:00.000Z",
    },
    {
      type: "assistant.delta",
      runId: "run_01J0SECOND",
      occurredAt: "2026-08-09T08:00:00.000Z",
      delta: "第二轮回答",
    },
    {
      type: "run.completed",
      runId: "run_01J0SECOND",
      occurredAt: "2026-08-09T08:00:00.000Z",
      status: "completed",
    },
  ]);
});

test("drops unsafe assistant deltas without failing the active turn", async () => {
  const transport = new FakeTransport();
  const service = new RunService(transport, {
    createRunId: () => "run_01J0EMPTY",
    now: () => "2026-08-07T09:45:00.000Z",
  });
  const { runId } = await service.createRun({ request: "整理项目计划" });

  transport.emitNotification("item/agentMessage/delta", {
    threadId: "thread_private",
    delta: "/initial-foundation",
  });
  transport.emitNotification("item/agentMessage/delta", {
    threadId: "thread_private",
    delta: "计划已整理。",
  });
  transport.emitNotification("turn/completed", {
    threadId: "thread_private",
    turn: { status: "completed" },
  });

  assert.deepEqual(service.eventsFor(runId), [
    {
      type: "run.started",
      runId: "run_01J0EMPTY",
      occurredAt: "2026-08-07T09:45:00.000Z",
    },
    {
      type: "assistant.delta",
      runId: "run_01J0EMPTY",
      occurredAt: "2026-08-07T09:45:00.000Z",
      delta: "计划已整理。",
    },
    {
      type: "run.completed",
      runId: "run_01J0EMPTY",
      occurredAt: "2026-08-07T09:45:00.000Z",
      status: "completed",
    },
  ]);
});

test("starts an allowlisted Skill with a fixed path and explicit invocation inputs", async () => {
  const transport = new FakeTransport();
  const service = new RunService(transport, {
    createRunId: () => "run_01J0SKILL",
    now: () => "2026-08-06T04:12:00.000Z",
    skillCatalog: {
      list: async () => [],
      resolve: async (name) => {
        assert.equal(name, "research-demo");
        return {
          name: "research-demo",
          description: "Fixture research Skill.",
          enabled: true,
          path: "/workspace/product/skills/research-demo/SKILL.md",
        };
      },
    },
  });

  await service.createRun({
    request: "Compare the public evidence.",
    skillName: "research-demo",
  });

  const turnStart = transport.messages.find(
    ({ method }) => method === "turn/start",
  );
  assert.deepEqual(turnStart?.params, {
    threadId: "thread_private",
    input: [
      { type: "text", text: "$research-demo" },
      {
        type: "skill",
        name: "research-demo",
        path: "/workspace/product/skills/research-demo/SKILL.md",
      },
      { type: "text", text: "Compare the public evidence." },
    ],
  });
});

class FakeTransport implements CodexTransport {
  readonly messages: Array<{ method: string; params: unknown }> = [];
  readonly responses: Array<{ id: string | number; result: unknown }> = [];
  private notificationListener:
    | ((method: string, params: unknown) => void)
    | undefined;
  private requestListener:
    | ((id: string | number, method: string, params: unknown) => void)
    | undefined;

  constructor(private readonly replies: Record<string, unknown> = {}) {}

  async request(method: string, params: unknown): Promise<unknown> {
    this.messages.push({ method, params });

    if (method === "thread/start") {
      return { thread: { id: "thread_private" } };
    }
    if (method === "turn/start") {
      return { turn: { id: "turn_private" } };
    }
    if (method in this.replies) {
      return this.replies[method];
    }

    return {};
  }

  async notify(method: string, params: unknown): Promise<void> {
    this.messages.push({ method, params });
  }

  async respond(id: string | number, result: unknown): Promise<void> {
    this.responses.push({ id, result });
  }

  onNotification(listener: (method: string, params: unknown) => void): void {
    this.notificationListener = listener;
  }

  onRequest(
    listener: (id: string | number, method: string, params: unknown) => void,
  ): void {
    this.requestListener = listener;
  }

  emitNotification(method: string, params: unknown): void {
    this.notificationListener?.(method, params);
  }

  emitRequest(id: string | number, method: string, params: unknown): void {
    this.requestListener?.(id, method, params);
  }
}
