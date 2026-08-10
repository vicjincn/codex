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
  assert.deepEqual(transport.messages[0], {
    method: "initialize",
    params: {
      clientInfo: {
        name: "expert_workbench",
        title: "EWS-runtime",
        version: "0.0.0",
      },
      capabilities: {
        experimentalApi: true,
        requestAttestation: false,
      },
    },
  });
  assert.deepEqual(service.eventsFor("run_01J0GATEWAY"), [
    {
      type: "run.started",
      runId: "run_01J0GATEWAY",
      occurredAt: "2026-08-06T04:10:00.000Z",
    },
  ]);
  assert.doesNotMatch(JSON.stringify(run), /thread_private/);
});

test("scopes new, listed, and resumed Codex threads to the selected project cwd", async () => {
  const transport = new FakeTransport({
    "thread/list": {
      data: [
        {
          id: "thread_private",
          name: "Project A chat",
          preview: "Project A chat",
          cwd: "/workspace/project-a",
          modelProvider: "ews_chat_bridge",
          status: { type: "idle" },
          createdAt: 1_770_000_000,
          updatedAt: 1_770_000_060,
        },
      ],
    },
  });
  const service = new RunService(transport, {
    createRunId: () => "run_01J0PROJECT",
    projectResolver: {
      project: (projectId) => {
        assert.equal(projectId, "project_a");
        return {
          id: "project_a",
          cwd: "/workspace/project-a",
          name: "Project A",
          expanded: true,
        };
      },
    },
  });

  await service.listConversations("project_a");
  const run = await service.createRun({
    projectId: "project_a",
    request: "Start in project A",
  });
  transport.emitNotification("turn/completed", {
    threadId: "thread_private",
    turn: { status: "completed" },
  });
  await service.createRun({
    projectId: "project_a",
    conversationId: run.conversationId,
    request: "Continue in project A",
  });

  assert.deepEqual(
    transport.messages.filter(
      ({ method }) =>
        method === "thread/list" ||
        method === "thread/start" ||
        method === "thread/resume",
    ),
    [
      {
        method: "thread/list",
        params: { limit: 100, archived: false, cwd: "/workspace/project-a" },
      },
      {
        method: "thread/start",
        params: {
          ephemeral: false,
          approvalPolicy: "on-request",
          approvalsReviewer: "user",
          cwd: "/workspace/project-a",
        },
      },
      {
        method: "thread/resume",
        params: {
          threadId: "thread_private",
          cwd: "/workspace/project-a",
        },
      },
    ],
  );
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
    cwd: "",
    modelProvider: "unknown",
    status: "completed",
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
      "thread/name/set",
      "thread/archive",
    ],
  );
  assert.deepEqual(transport.messages.at(-2), {
    method: "thread/name/set",
    params: { threadId: "thread_private", name: "本周研究会" },
  });
});

test("projects native thread status and safely deletes through app-server", async () => {
  const transport = new FakeTransport({
    "thread/list": {
      data: [
        {
          id: "thread_private",
          preview: "Waiting thread",
          cwd: "/workspace",
          modelProvider: "ews_chat_bridge",
          status: {
            type: "active",
            activeFlags: ["waitingOnApproval"],
          },
          createdAt: 1_770_000_000,
          updatedAt: 1_770_000_060,
        },
      ],
    },
  });
  const service = new RunService(transport);

  const [conversation] = await service.listConversations();
  assert.ok(conversation);
  assert.equal(conversation.status, "waitingApproval");
  assert.equal(conversation.cwd, "/workspace");
  assert.equal(conversation.modelProvider, "ews_chat_bridge");

  await service.deleteConversation(conversation.id);
  assert.deepEqual(transport.messages.at(-1), {
    method: "thread/delete",
    params: { threadId: "thread_private" },
  });
});

test("exposes a safe active run ID so a refreshed browser can reconnect", async () => {
  const transport = new FakeTransport({
    "thread/list": {
      data: [
        {
          id: "thread_private",
          preview: "Background task",
          cwd: "/workspace",
          modelProvider: "ews_chat_bridge",
          status: { type: "active", activeFlags: [] },
          createdAt: 1_770_000_000,
          updatedAt: 1_770_000_060,
        },
      ],
    },
  });
  const service = new RunService(transport, {
    createRunId: () => "run_01J0RECONNECT",
  });
  await service.createRun({ request: "Keep running" });

  const [conversation] = await service.listConversations();
  assert.ok(conversation);
  assert.equal(conversation.activeRunId, "run_01J0RECONNECT");
  assert.equal(conversation.status, "running");
  assert.doesNotMatch(JSON.stringify(conversation), /thread_private/u);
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
    command: "EWS_API_KEY=super-secret pnpm test",
    cwd: "/workspace/EWS-Codex",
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
    operationType: "commandExecution",
    target: "当前项目工作区",
    risk: "可能执行本地命令并改变工作区状态",
    command: "EWS_API_KEY=[REDACTED] pnpm test",
    cwd: "/workspace/EWS-Codex",
  });
  assert.doesNotMatch(JSON.stringify(approval), /thread_private|super-secret/);

  await service.approve(runId, "approval_01J0STREAM");
  assert.deepEqual(transport.responses, [
    { id: 42, result: { decision: "accept" } },
  ]);
  assert.deepEqual(service.eventsFor(runId).at(-1), {
    type: "approval.resolved",
    runId: "run_01J0STREAM",
    occurredAt: "2026-08-06T04:11:00.000Z",
    approvalId: "approval_01J0STREAM",
    operationType: "commandExecution",
    target: "当前项目工作区",
    decision: "accept",
  });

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

test("projects and resolves additional capability permissions", async () => {
  const transport = new FakeTransport();
  const service = new RunService(transport, {
    createRunId: () => "run_01J0PERMISSION",
    createApprovalId: () => "approval_01J0PERMISSION",
    now: () => "2026-08-09T12:00:00.000Z",
  });
  const { runId } = await service.createRun({
    request: "Access documentation.",
  });
  transport.emitRequest(43, "item/permissions/requestApproval", {
    threadId: "thread_private",
    turnId: "turn_private",
    itemId: "item_private",
    cwd: "/workspace/EWS-Codex",
    permissions: {
      network: { enabled: true },
      fileSystem: null,
    },
  });

  assert.deepEqual(service.eventsFor(runId).at(-1), {
    type: "approval.requested",
    runId,
    occurredAt: "2026-08-09T12:00:00.000Z",
    approvalId: "approval_01J0PERMISSION",
    message: "Allow the requested local action to continue?",
    operationType: "permissions",
    target: "当前项目的额外能力",
    risk: "可能允许额外网络访问或项目外文件访问",
    cwd: "/workspace/EWS-Codex",
  });

  await service.approve(runId, "approval_01J0PERMISSION", "acceptForSession");
  assert.deepEqual(transport.responses, [
    {
      id: 43,
      result: {
        permissions: {
          network: { enabled: true },
          fileSystem: null,
        },
        scope: "session",
      },
    },
  ]);
  assert.deepEqual(service.eventsFor(runId).at(-1), {
    type: "approval.resolved",
    runId,
    occurredAt: "2026-08-09T12:00:00.000Z",
    approvalId: "approval_01J0PERMISSION",
    operationType: "permissions",
    target: "当前项目的额外能力",
    decision: "acceptForSession",
  });
});

test("projects command item lifecycle as a safe Agent activity", async () => {
  const transport = new FakeTransport();
  const service = new RunService(transport, {
    createRunId: () => "run_01J0ACTIVITY",
    now: () => "2026-08-09T12:00:00.000Z",
  });
  const { runId } = await service.createRun({
    request: "Inspect the project.",
  });
  const commandItem = {
    type: "commandExecution",
    id: "item_private_command",
    command: "EWS_API_KEY=secret-value pnpm test",
    cwd: "/workspace/EWS-Codex",
    status: "inProgress",
  };

  transport.emitNotification("item/started", {
    threadId: "thread_private",
    turnId: "turn_private",
    item: commandItem,
  });
  transport.emitNotification("item/commandExecution/outputDelta", {
    threadId: "thread_private",
    turnId: "turn_private",
    itemId: "item_private_command",
    delta: "PASS src/App.test.tsx\nEWS_API_KEY=sec",
  });
  transport.emitNotification("item/commandExecution/outputDelta", {
    threadId: "thread_private",
    turnId: "turn_private",
    itemId: "item_private_command",
    delta: "ret-value\n",
  });
  transport.emitNotification("item/completed", {
    threadId: "thread_private",
    turnId: "turn_private",
    item: {
      ...commandItem,
      status: "completed",
      exitCode: 0,
      durationMs: 1_342,
    },
  });

  const activities = service
    .eventsFor(runId)
    .filter((event) => event.type === "activity.updated");
  assert.equal(activities.length, 2);
  const [started, completed] = activities;
  assert.ok(started && completed);
  assert.match(started.activityId, /^activity_[A-Za-z0-9_-]+$/u);
  assert.deepEqual(started, {
    type: "activity.updated",
    runId,
    occurredAt: "2026-08-09T12:00:00.000Z",
    activityId: started.activityId,
    kind: "command",
    status: "running",
    label: "正在执行命令",
    command: "EWS_API_KEY=[REDACTED] pnpm test",
    cwd: "/workspace/EWS-Codex",
  });
  assert.deepEqual(completed, {
    ...started,
    status: "completed",
    label: "命令执行完成",
    exitCode: 0,
    durationMs: 1_342,
  });
  const output = service
    .eventsFor(runId)
    .filter((event) => event.type === "activity.output");
  assert.deepEqual(output, [
    {
      type: "activity.output",
      runId,
      occurredAt: "2026-08-09T12:00:00.000Z",
      activityId: started.activityId,
      delta: "PASS src/App.test.tsx\n",
    },
    {
      type: "activity.output",
      runId,
      occurredAt: "2026-08-09T12:00:00.000Z",
      activityId: started.activityId,
      delta: "EWS_API_KEY=[REDACTED]\n",
    },
  ]);
  assert.doesNotMatch(
    JSON.stringify([...activities, ...output]),
    /thread_private|turn_private|item_private|secret-value/u,
  );
});

test("projects bounded file changes relative to the trusted project", async () => {
  const transport = new FakeTransport();
  const service = new RunService(transport, {
    createRunId: () => "run_01J0FILES",
    now: () => "2026-08-09T12:00:00.000Z",
    projectResolver: {
      project: () => ({
        id: "project_workspace",
        name: "Workspace",
        cwd: "/workspace/EWS-Codex",
        expanded: true,
      }),
    },
  });
  const { runId } = await service.createRun({
    projectId: "project_workspace",
    request: "Update files.",
  });
  transport.emitNotification("item/completed", {
    threadId: "thread_private",
    turnId: "turn_private",
    item: {
      type: "fileChange",
      id: "item_private_files",
      status: "completed",
      changes: [
        {
          path: "/workspace/EWS-Codex/product/web/src/App.tsx",
          kind: { type: "update", move_path: null },
          diff: "private patch",
        },
        {
          path: "/workspace/EWS-Codex/old-name.ts",
          kind: {
            type: "update",
            move_path: "/workspace/EWS-Codex/new-name.ts",
          },
          diff: "private patch",
        },
        {
          path: "/private/outside.txt",
          kind: { type: "delete" },
          diff: "private patch",
        },
      ],
    },
  });

  const event = service.eventsFor(runId).at(-1);
  if (!event || event.type !== "activity.updated") {
    assert.fail("Expected a file change activity event");
  }
  assert.deepEqual(event, {
    type: "activity.updated",
    runId,
    occurredAt: "2026-08-09T12:00:00.000Z",
    activityId: event.activityId,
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
  });
  assert.doesNotMatch(
    JSON.stringify(service.eventsFor(runId)),
    /private patch|outside\.txt|item_private/u,
  );
});

test("projects native turn plans without exposing local execution data", async () => {
  const transport = new FakeTransport();
  const service = new RunService(transport, {
    createRunId: () => "run_01J0PLAN",
    now: () => "2026-08-09T12:00:00.000Z",
  });
  const { runId } = await service.createRun({ request: "Plan the work." });
  transport.emitNotification("turn/plan/updated", {
    threadId: "thread_private",
    turnId: "turn_private",
    explanation: null,
    plan: [
      { step: "Inspect /private/workspace", status: "completed" },
      { step: "Run `pnpm test`", status: "inProgress" },
    ],
  });

  assert.deepEqual(service.eventsFor(runId).at(-1), {
    type: "plan.updated",
    runId,
    occurredAt: "2026-08-09T12:00:00.000Z",
    steps: [
      { step: "任务：Inspect [项目路径]", status: "completed" },
      { step: "任务：Run 'pnpm test'", status: "inProgress" },
    ],
  });
  assert.doesNotMatch(
    JSON.stringify(service.eventsFor(runId)),
    /private\/workspace/u,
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

test("bounds completed in-memory runs while retaining recent event recovery", async () => {
  const transport = new FakeTransport();
  let index = 0;
  const service = new RunService(transport, {
    createRunId: () => `run_${String(++index).padStart(4, "0")}`,
  });
  let latestRunId = "";
  for (let count = 0; count < 105; count += 1) {
    const run = await service.createRun({ request: `Run ${count}` });
    latestRunId = run.runId;
    transport.emitNotification("turn/completed", {
      threadId: "thread_private",
      turn: { status: "completed" },
    });
  }

  assert.throws(() => service.eventsFor("run_0001"), /does not exist/u);
  assert.equal(service.eventsFor(latestRunId).at(-1)?.type, "run.completed");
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

test("sends explicitly attached text, image, and link context through turn/start", async () => {
  const transport = new FakeTransport();
  const service = new RunService(transport, {
    createRunId: () => "run_01J0ATTACH",
  });

  await service.createRun({
    request: "Summarize these materials.",
    attachments: [
      {
        kind: "text",
        name: "notes.md",
        mimeType: "text/markdown",
        content: "# Notes\nA bounded local document.",
      },
      {
        kind: "image",
        name: "diagram.png",
        mimeType: "image/png",
        dataUrl: "data:image/png;base64,iVBORw0KGgo=",
      },
      {
        kind: "link",
        title: "Evidence",
        url: "https://example.com/evidence",
      },
    ],
  });

  const turnStart = transport.messages.find(
    ({ method }) => method === "turn/start",
  );
  assert.deepEqual(turnStart?.params, {
    threadId: "thread_private",
    input: [
      { type: "text", text: "Summarize these materials." },
      {
        type: "text",
        text: '[[EWS-runtime attachment name="notes.md" type="text/markdown"]]\n# Notes\nA bounded local document.',
      },
      {
        type: "text",
        text: '[[EWS-runtime image attachment name="diagram.png" type="image/png"]]',
      },
      { type: "image", url: "data:image/png;base64,iVBORw0KGgo=" },
      {
        type: "text",
        text: '[[EWS-runtime link context title="Evidence"]]\nhttps://example.com/evidence',
      },
    ],
  });
});

test("projects MCP and permission settings without exposing connector secrets", async () => {
  const transport = new FakeTransport({
    "config/read": {
      config: {
        mcp_servers: {
          docs: {
            enabled: true,
            bearer_token_env_var: "PRIVATE_DOCS_TOKEN",
          },
          disabled: {
            enabled: false,
            url: "https://secret.invalid/mcp",
          },
        },
      },
    },
    "mcpServerStatus/list": {
      data: [
        {
          name: "docs",
          serverInfo: { name: "Docs", version: "1.0" },
          tools: { search: {}, open: {} },
          resources: [{}],
          resourceTemplates: [],
          authStatus: "oAuth",
        },
      ],
      nextCursor: null,
    },
    "permissionProfile/list": {
      data: [
        {
          id: ":workspace",
          description: "Read and write this workspace",
          allowed: true,
        },
        { id: ":danger", description: null, allowed: false },
      ],
      nextCursor: null,
    },
  });
  const service = new RunService(transport, {
    createRunId: () => "run_01J0SETTINGS",
    projectResolver: {
      project: () => ({
        id: "project_a",
        name: "Project A",
        cwd: "/workspace/project-a",
        expanded: true,
      }),
    },
  });

  const mcpServers = await service.listMcpServers("project_a");
  assert.deepEqual(mcpServers, [
    {
      name: "disabled",
      enabled: false,
      state: "disabled",
      authStatus: "unknown",
      toolCount: 0,
      resourceCount: 0,
    },
    {
      name: "docs",
      enabled: true,
      state: "ready",
      authStatus: "oAuth",
      toolCount: 2,
      resourceCount: 1,
    },
  ]);
  assert.doesNotMatch(JSON.stringify(mcpServers), /PRIVATE_DOCS_TOKEN|secret/u);
  assert.deepEqual(await service.listPermissionProfiles("project_a"), [
    {
      id: ":workspace",
      description: "Read and write this workspace",
      allowed: true,
    },
    { id: ":danger", description: null, allowed: false },
  ]);

  await service.createRun({
    projectId: "project_a",
    request: "Run with these settings.",
    reasoningEffort: "high",
    permissionProfile: ":workspace",
  });
  const turnStart = transport.messages.find(
    ({ method }) => method === "turn/start",
  );
  assert.deepEqual(turnStart?.params, {
    threadId: "thread_private",
    input: [{ type: "text", text: "Run with these settings." }],
    effort: "high",
    permissions: ":workspace",
  });

  await service.setMcpServerEnabled("docs", false, "project_a");
  assert.deepEqual(transport.messages.slice(-2), [
    {
      method: "config/value/write",
      params: {
        keyPath: "mcp_servers.docs.enabled",
        value: false,
        mergeStrategy: "upsert",
      },
    },
    { method: "config/mcpServer/reload", params: {} },
  ]);
});

test("reports a failed turn start without logging credentials or local paths", async () => {
  const transport = new FakeTransport({
    "turn/start": new Error(
      "Bearer provider-secret token=private-value /Users/example/project",
    ),
  });
  const service = new RunService(transport, {
    createRunId: () => "run_01J0FAILED",
    now: () => "2026-08-10T00:30:00.000Z",
  });
  const logged: string[] = [];
  const originalError = console.error;
  console.error = (...values: unknown[]) => {
    logged.push(values.map(String).join(" "));
  };

  try {
    await service.createRun({ request: "Start a protected turn." });
  } finally {
    console.error = originalError;
  }

  assert.equal(
    service.eventsFor("run_01J0FAILED").at(-1)?.type,
    "run.completed",
  );
  assert.match(logged.join("\n"), /Codex turn\/start failed/u);
  assert.doesNotMatch(
    logged.join("\n"),
    /provider-secret|private-value|Users|example|project/u,
  );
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

    if (this.replies[method] instanceof Error) {
      throw this.replies[method];
    }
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
