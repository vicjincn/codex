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

  assert.deepEqual(run, { runId: "run_01J0GATEWAY" });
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

  async request(method: string, params: unknown): Promise<unknown> {
    this.messages.push({ method, params });

    if (method === "thread/start") {
      return { thread: { id: "thread_private" } };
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
