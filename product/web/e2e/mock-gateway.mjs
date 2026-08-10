import { createHash } from "node:crypto";
import { createServer } from "node:http";

const runId = "run_01J0E2E";
const conversationId = "conversation_AuvBwtHS2XuBDKpZ0fRa";
const approvalId = "approval_01J0E2E";
const longReply = Array.from(
  { length: 80 },
  (_unused, index) =>
    `第 ${index + 1} 段：这是用于验证长对话滚动行为的回复内容。`,
).join("\n\n");
let stream;
let hasConversation = false;
let selectedConversationId;
let readmeContent = "# EWS-runtime\n";
let gitState = "unstaged";
const project = {
  id: "project_repository",
  name: "EWS-runtime",
  cwd: "/workspace/EWS-Codex",
  expanded: true,
};

const send = (event) =>
  stream?.write(`event: run-event\ndata: ${JSON.stringify(event)}\n\n`);
const versionFor = (content) =>
  createHash("sha256").update(content).digest("hex");

createServer(async (request, response) => {
  if (request.method === "GET" && request.url === "/api/projects") {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        state: {
          projects: [project],
          selectedProjectId: project.id,
          selectedConversationIds: selectedConversationId
            ? { [project.id]: selectedConversationId }
            : {},
          conversations: {},
        },
      }),
    );
    return;
  }

  if (request.method === "GET" && request.url === "/api/runtime") {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        runtime: {
          binaryPath: "/workspace/EWS-Codex/codex-rs/target/release/codex",
          version: "codex-cli 0.137.0",
          sourceCommit: "0123456789abcdef0123456789abcdef01234567",
          buildSource: "current-fork-release",
          runtime: "Codex app-server v2",
          appServerArgs:
            'app-server -c model_provider="ews_chat_bridge" -c model="hy3" --listen stdio://',
          webBuildVersion: "web@0123456789ab",
          modelId: "hy3",
          modelDisplayName: "HY3-Ioa",
          modelProvider: "ews_chat_bridge",
          reasoningEffort: "providerDefault",
          status: "running",
          lastError: null,
        },
      }),
    );
    return;
  }

  if (
    request.method === "GET" &&
    request.url === `/api/projects/${project.id}/capabilities`
  ) {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        skills: [
          {
            name: "research-demo",
            description: "一份简短、结构化的研究简报。",
            enabled: true,
          },
        ],
        mcpServers: [],
        permissionProfiles: [],
      }),
    );
    return;
  }

  if (
    request.method === "GET" &&
    request.url === `/api/projects/${project.id}/files?path=`
  ) {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        directory: {
          path: "",
          entries: [
            {
              name: "product",
              path: "product",
              kind: "directory",
              editable: false,
            },
            {
              name: "README.md",
              path: "README.md",
              kind: "file",
              editable: true,
            },
          ],
        },
      }),
    );
    return;
  }

  if (
    request.method === "GET" &&
    request.url === `/api/projects/${project.id}/file?path=README.md`
  ) {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        file: {
          path: "README.md",
          content: readmeContent,
          language: "markdown",
          version: versionFor(readmeContent),
        },
      }),
    );
    return;
  }

  if (
    request.method === "PUT" &&
    request.url === `/api/projects/${project.id}/file`
  ) {
    let body = "";
    for await (const chunk of request) body += chunk;
    const update = JSON.parse(body);
    if (update.expectedVersion !== versionFor(readmeContent)) {
      response.writeHead(409, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ error: "conflict" }));
      return;
    }
    readmeContent = update.content;
    gitState = "unstaged";
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        file: {
          path: "README.md",
          content: readmeContent,
          language: "markdown",
          version: versionFor(readmeContent),
        },
      }),
    );
    return;
  }

  if (
    request.method === "GET" &&
    request.url === `/api/projects/${project.id}/artifacts`
  ) {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        artifacts: [
          {
            path: "README.md",
            kind: "document",
            mimeType: "text/markdown",
            editable: true,
            size: Buffer.byteLength(readmeContent),
            modifiedAt: "2026-08-09T12:00:00.000Z",
          },
        ],
      }),
    );
    return;
  }

  if (
    request.method === "GET" &&
    request.url === `/api/projects/${project.id}/git/status`
  ) {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        status: {
          isGitRepository: true,
          root: "/workspace/EWS-Codex",
          branch: "main",
          changes:
            gitState === "committed"
              ? []
              : [
                  {
                    path: "README.md",
                    operation: "modified",
                    staged: gitState === "staged",
                    unstaged: gitState === "unstaged",
                  },
                ],
        },
      }),
    );
    return;
  }

  if (
    request.method === "GET" &&
    request.url === `/api/projects/${project.id}/git/details`
  ) {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        details: {
          branches: ["main", "feature/review"],
          upstream: { name: "origin/main", ahead: 0, behind: 0 },
          worktrees: [{ path: project.cwd, branch: "main", current: true }],
        },
      }),
    );
    return;
  }

  if (
    request.method === "GET" &&
    request.url?.startsWith(
      `/api/projects/${project.id}/git/diff?path=README.md&view=`,
    )
  ) {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        diff: {
          path: "README.md",
          view: "unstaged",
          patch: "@@ -1 +1 @@\n-# Before\n+# EWS-runtime\n",
          addedLineCount: 1,
          removedLineCount: 1,
        },
      }),
    );
    return;
  }

  if (
    request.method === "POST" &&
    request.url === `/api/projects/${project.id}/git/stage`
  ) {
    for await (const _chunk of request) {
    }
    gitState = "staged";
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ result: { summary: "已暂存 1 个文件" } }));
    return;
  }

  if (
    request.method === "POST" &&
    request.url === `/api/projects/${project.id}/git/commit`
  ) {
    for await (const _chunk of request) {
    }
    gitState = "committed";
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        result: { summary: "提交已创建", commit: "0123456789ab" },
      }),
    );
    return;
  }

  if (request.method === "GET" && request.url === "/api/skills") {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        skills: [
          {
            name: "research-demo",
            description: "一份简短、结构化的研究简报。",
            enabled: true,
          },
        ],
      }),
    );
    return;
  }

  if (
    request.method === "GET" &&
    request.url === `/api/projects/${project.id}/conversations`
  ) {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        conversations: hasConversation
          ? [
              {
                id: conversationId,
                title: "继续这个分析。",
                createdAt: "2026-08-07T00:00:00.000Z",
                updatedAt: "2026-08-07T00:01:00.000Z",
                cwd: project.cwd,
                modelProvider: "ews_chat_bridge",
                status: "completed",
              },
            ]
          : [],
      }),
    );
    return;
  }

  if (request.method === "POST" && request.url === "/api/runs") {
    for await (const _chunk of request) {
      // Consume the browser request body; its contents are not inspected by this mock.
    }
    hasConversation = true;
    response.writeHead(201, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ runId, conversationId }));
    return;
  }

  if (
    request.method === "POST" &&
    request.url ===
      `/api/projects/${project.id}/conversations/${conversationId}/select`
  ) {
    selectedConversationId = conversationId;
    response.writeHead(204);
    response.end();
    return;
  }

  if (
    request.method === "GET" &&
    request.url ===
      `/api/conversations/${conversationId}?projectId=${project.id}`
  ) {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        conversation: {
          id: conversationId,
          title: "继续这个分析。",
          createdAt: "2026-08-07T00:00:00.000Z",
          updatedAt: "2026-08-07T00:01:00.000Z",
          cwd: project.cwd,
          modelProvider: "ews_chat_bridge",
          status: "completed",
          messages: [
            { role: "user", content: "继续这个分析。" },
            { role: "assistant", content: longReply },
          ],
        },
      }),
    );
    return;
  }

  if (request.method === "GET" && request.url === `/api/runs/${runId}/events`) {
    stream = response;
    response.writeHead(200, {
      "Cache-Control": "no-cache",
      "Connection": "keep-alive",
      "Content-Type": "text/event-stream",
    });
    send({
      type: "run.started",
      runId,
      occurredAt: "2026-08-06T04:30:00.000Z",
    });
    send({
      type: "plan.updated",
      runId,
      occurredAt: "2026-08-06T04:30:00.100Z",
      steps: [
        { step: "任务：检查工作区", status: "completed" },
        { step: "任务：汇总结果", status: "inProgress" },
      ],
    });
    send({
      type: "activity.updated",
      runId,
      occurredAt: "2026-08-06T04:30:00.200Z",
      activityId: "activity_01J0COMMAND",
      kind: "command",
      status: "running",
      label: "正在执行命令",
      command: "pnpm --filter @ews/web test",
      cwd: "/workspace/EWS-Codex",
    });
    send({
      type: "activity.output",
      runId,
      occurredAt: "2026-08-06T04:30:00.300Z",
      activityId: "activity_01J0COMMAND",
      delta: "PASS product/web\n",
    });
    send({
      type: "activity.updated",
      runId,
      occurredAt: "2026-08-06T04:30:00.400Z",
      activityId: "activity_01J0COMMAND",
      kind: "command",
      status: "completed",
      label: "命令执行完成",
      command: "pnpm --filter @ews/web test",
      cwd: "/workspace/EWS-Codex",
      exitCode: 0,
      durationMs: 1_342,
    });
    send({
      type: "activity.updated",
      runId,
      occurredAt: "2026-08-06T04:30:00.500Z",
      activityId: "activity_01J0FILES",
      kind: "fileChange",
      status: "completed",
      label: "文件修改完成",
      fileChanges: [{ path: "product/web/src/App.tsx", operation: "modified" }],
    });
    send({
      type: "activity.updated",
      runId,
      occurredAt: "2026-08-06T04:30:00.600Z",
      activityId: "activity_01J0E2E",
      kind: "searching",
      status: "completed",
      label: "搜索完成",
    });
    send({
      type: "approval.requested",
      runId,
      occurredAt: "2026-08-06T04:30:00.700Z",
      approvalId,
      message: "Allow the requested local action to continue?",
      operationType: "permissions",
      target: "当前项目的额外能力",
      risk: "可能允许额外网络访问或项目外文件访问",
    });
    return;
  }

  if (
    request.method === "POST" &&
    request.url === `/api/runs/${runId}/approve`
  ) {
    for await (const _chunk of request) {
      // Consume the browser request body; its contents are not inspected by this mock.
    }
    send({
      type: "approval.resolved",
      runId,
      occurredAt: "2026-08-06T04:30:00.800Z",
      approvalId,
      operationType: "permissions",
      target: "当前项目的额外能力",
      decision: "accept",
    });
    send({
      type: "assistant.delta",
      runId,
      occurredAt: "2026-08-06T04:30:01.000Z",
      delta: longReply,
    });
    send({
      type: "run.completed",
      runId,
      occurredAt: "2026-08-06T04:30:02.000Z",
      status: "completed",
    });
    stream.end();
    response.writeHead(204);
    response.end();
    return;
  }

  if (
    request.method === "POST" &&
    request.url === `/api/runs/${runId}/interrupt`
  ) {
    response.writeHead(204);
    response.end();
    return;
  }

  response.writeHead(404);
  response.end();
}).listen(
  Number.parseInt(process.env.EWS_GATEWAY_PORT ?? "4318", 10),
  "127.0.0.1",
);
