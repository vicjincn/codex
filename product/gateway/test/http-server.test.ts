import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";

import type { BrowserVisibleRunEvent } from "@ews/contracts";

import { createHttpServer, safeErrorMessage } from "../src/http-server.js";
import { ProductStateStore } from "../src/product-state-store.js";
import type { RuntimeDiagnostic } from "../src/runtime-binary.js";
import type {
  BrowserRunService,
  Conversation,
  ConversationSummary,
  PublicRun,
  StartRunInput,
} from "../src/run-service.js";
import type { BrowserSkill } from "../src/skill-catalog.js";

const execFileAsync = promisify(execFile);

test("redacts credentials and local paths from Gateway log messages", () => {
  const message = safeErrorMessage(
    new Error(
      "Bearer provider-token API_KEY=super-secret sk-1234567890 /Users/example/private.txt",
    ),
  );
  assert.doesNotMatch(
    message,
    /provider-token|super-secret|sk-1234567890|Users/u,
  );
  assert.match(message, /\[REDACTED\]|local path/u);
});

test("reports the latest bounded safe Gateway error in runtime diagnostics", async () => {
  const runtimeDiagnostic: RuntimeDiagnostic = {
    binaryPath: "/workspace/EWS-Codex/codex-rs/target/release/codex",
    version: "codex-cli 0.137.0",
    sourceCommit: "0123456789abcdef0123456789abcdef01234567",
    buildSource: "current-fork-release",
    runtime: "Codex app-server v2",
    appServerArgs: "app-server --listen stdio://",
    webBuildVersion: "web@0123456789ab",
    modelId: "hy3",
    modelDisplayName: "HY3-Ioa",
    modelProvider: "ews_chat_bridge",
    reasoningEffort: "providerDefault",
    status: "running",
    lastError: null,
  };
  const server = createHttpServer(new CapturingService(), {
    runtimeDiagnostic,
  });
  const origin = await listen(server);

  try {
    const rejected = await fetch(`${origin}/api/runs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request: "test",
        attachments: [{ localPath: "/Users/example/private.txt" }],
      }),
    });
    assert.equal(rejected.status, 400);

    const response = await fetch(`${origin}/api/runtime`);
    const payload = (await response.json()) as {
      runtime: RuntimeDiagnostic;
    };
    assert.equal(response.status, 200);
    assert.equal(payload.runtime.lastError, "Invalid run attachment");
    assert.doesNotMatch(
      JSON.stringify(payload),
      /Users\/example|private\.txt|secret/u,
    );
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("accepts a product conversation ID without accepting browser-supplied history", async () => {
  const service = new CapturingService();
  const server = createHttpServer(service);
  const origin = await listen(server);

  try {
    const response = await fetch(`${origin}/api/runs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request: "继续回答",
        conversationId: "conversation_AuvBwtHS2XuBDKpZ0fRa",
      }),
    });

    assert.equal(response.status, 201);
    assert.deepEqual(await response.json(), {
      runId: "run_01J0HTTP",
      conversationId: "conversation_AuvBwtHS2XuBDKpZ0fRa",
    });
    assert.deepEqual(service.input, {
      request: "继续回答",
      conversationId: "conversation_AuvBwtHS2XuBDKpZ0fRa",
    });
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("accepts bounded explicit run attachments and rejects extra attachment fields", async () => {
  const service = new CapturingService();
  const server = createHttpServer(service);
  const origin = await listen(server);

  try {
    const response = await fetch(`${origin}/api/runs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request: "阅读附件",
        attachments: [
          {
            kind: "text",
            name: "brief.md",
            mimeType: "text/markdown",
            content: "# Brief",
          },
        ],
      }),
    });
    assert.equal(response.status, 201);
    assert.deepEqual(service.input, {
      request: "阅读附件",
      attachments: [
        {
          kind: "text",
          name: "brief.md",
          mimeType: "text/markdown",
          content: "# Brief",
        },
      ],
    });

    const rejected = await fetch(`${origin}/api/runs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request: "阅读附件",
        attachments: [
          {
            kind: "text",
            name: "brief.md",
            mimeType: "text/markdown",
            content: "# Brief",
            localPath: "/private/brief.md",
          },
        ],
      }),
    });
    assert.equal(rejected.status, 400);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("projects Codex conversation management through product routes", async () => {
  const service = new CapturingService();
  const server = createHttpServer(service);
  const origin = await listen(server);

  try {
    const list = await fetch(`${origin}/api/conversations`);
    assert.deepEqual(await list.json(), {
      conversations: service.conversations,
    });

    const [conversation] = service.conversations;
    assert.ok(conversation);
    const read = await fetch(`${origin}/api/conversations/${conversation.id}`);
    assert.deepEqual(await read.json(), { conversation: service.conversation });

    const rename = await fetch(
      `${origin}/api/conversations/${conversation.id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "重命名后的对话" }),
      },
    );
    assert.equal(rename.status, 204);
    assert.equal(service.renamedTo, "重命名后的对话");

    const archive = await fetch(
      `${origin}/api/conversations/${conversation.id}/archive`,
      { method: "POST" },
    );
    assert.equal(archive.status, 204);
    assert.equal(service.archived, conversation.id);

    const remove = await fetch(
      `${origin}/api/conversations/${conversation.id}`,
      { method: "DELETE" },
    );
    assert.equal(remove.status, 204);
    assert.equal(service.deleted, conversation.id);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("manages persistent local projects without deleting their folders", async () => {
  const root = await mkdtemp(join(tmpdir(), "ews-http-projects-"));
  const repository = join(root, "repository");
  const research = join(root, "research");
  await Promise.all([mkdir(repository), mkdir(research)]);
  const ids = ["project_repository", "project_research"];
  const projectStore = await ProductStateStore.open({
    stateFile: join(root, "product.json"),
    defaultProject: { cwd: repository, name: "Repository" },
    createProjectId: () => ids.shift()!,
  });
  const service = new CapturingService();
  const server = createHttpServer(service, { projectStore });
  const origin = await listen(server);

  try {
    const created = await fetch(`${origin}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: research, name: "Research" }),
    });
    assert.equal(created.status, 201);
    assert.deepEqual(await created.json(), {
      project: {
        id: "project_research",
        name: "Research",
        cwd: research,
        expanded: true,
      },
    });

    assert.equal(
      (
        await fetch(`${origin}/api/projects/project_research`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "研究资料", expanded: false }),
        })
      ).status,
      204,
    );
    assert.equal(
      (
        await fetch(`${origin}/api/projects/order`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectIds: ["project_research", "project_repository"],
          }),
        })
      ).status,
      204,
    );
    assert.equal(
      (
        await fetch(`${origin}/api/projects/project_research/select`, {
          method: "POST",
        })
      ).status,
      204,
    );
    const list = await fetch(`${origin}/api/projects`);
    assert.deepEqual(await list.json(), {
      state: {
        projects: [
          {
            id: "project_research",
            name: "研究资料",
            cwd: research,
            expanded: false,
          },
          {
            id: "project_repository",
            name: "Repository",
            cwd: repository,
            expanded: true,
          },
        ],
        selectedProjectId: "project_research",
        selectedConversationIds: {},
        conversations: {},
      },
    });

    assert.equal(
      (
        await fetch(`${origin}/api/projects/project_research`, {
          method: "DELETE",
        })
      ).status,
      204,
    );
    assert.equal((await stat(research)).isDirectory(), true);

    assert.equal(
      (
        await fetch(`${origin}/api/projects/project_repository`, {
          method: "DELETE",
        })
      ).status,
      204,
    );
    assert.equal((await stat(repository)).isDirectory(), true);
    assert.deepEqual(await (await fetch(`${origin}/api/projects`)).json(), {
      state: {
        projects: [],
        selectedProjectId: "",
        selectedConversationIds: {},
        conversations: {},
      },
    });
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    await rm(root, { recursive: true, force: true });
  }
});

test("scopes conversation listing and new runs by trusted project IDs", async () => {
  const root = await mkdtemp(join(tmpdir(), "ews-http-projects-"));
  const repository = join(root, "repository");
  await mkdir(repository);
  const projectStore = await ProductStateStore.open({
    stateFile: join(root, "product.json"),
    defaultProject: { cwd: repository, name: "Repository" },
    createProjectId: () => "project_repository",
  });
  const service = new CapturingService();
  const server = createHttpServer(service, { projectStore });
  const origin = await listen(server);

  try {
    await fetch(`${origin}/api/projects/project_repository/conversations`);
    assert.equal(service.listedProjectId, "project_repository");

    const response = await fetch(`${origin}/api/runs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: "project_repository",
        request: "Start here",
      }),
    });
    assert.equal(response.status, 201);
    assert.deepEqual(service.input, {
      projectId: "project_repository",
      request: "Start here",
    });

    const conversationId = service.conversations[0]!.id;
    assert.equal(
      (
        await fetch(
          `${origin}/api/conversations/${conversationId}/organization?projectId=project_repository`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ pinned: true, order: 3 }),
          },
        )
      ).status,
      204,
    );
    assert.equal(
      (
        await fetch(
          `${origin}/api/projects/project_repository/conversations/${conversationId}/select`,
          { method: "POST" },
        )
      ).status,
      204,
    );
    assert.deepEqual(projectStore.snapshot().conversations[conversationId], {
      pinned: true,
      order: 3,
    });
    assert.equal(
      projectStore.snapshot().selectedConversationIds.project_repository,
      conversationId,
    );
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    await rm(root, { recursive: true, force: true });
  }
});

test("selects a newly created conversation before thread/list catches up", async () => {
  const root = await mkdtemp(join(tmpdir(), "ews-http-new-conversation-"));
  const repository = join(root, "repository");
  await mkdir(repository);
  const projectStore = await ProductStateStore.open({
    stateFile: join(root, "product.json"),
    defaultProject: { cwd: repository, name: "Repository" },
    createProjectId: () => "project_repository",
  });
  const service = new DelayedListingService();
  const server = createHttpServer(service, { projectStore });
  const origin = await listen(server);

  try {
    const runResponse = await fetch(`${origin}/api/runs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: "project_repository",
        request: "Start here",
      }),
    });
    const run = (await runResponse.json()) as PublicRun;
    assert.equal(runResponse.status, 201);
    assert.equal(service.listCalls, 0);

    const selectResponse = await fetch(
      `${origin}/api/projects/project_repository/conversations/${run.conversationId}/select`,
      { method: "POST" },
    );
    assert.equal(selectResponse.status, 204);
    assert.equal(service.listCalls, 0);
    assert.equal(
      projectStore.snapshot().selectedConversationIds.project_repository,
      run.conversationId,
    );
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    await rm(root, { recursive: true, force: true });
  }
});

test("serves project capabilities and validates per-run settings", async () => {
  const root = await mkdtemp(join(tmpdir(), "ews-http-capabilities-"));
  const repository = join(root, "repository");
  await mkdir(repository);
  const projectStore = await ProductStateStore.open({
    stateFile: join(root, "product.json"),
    defaultProject: { cwd: repository, name: "Repository" },
    createProjectId: () => "project_repository",
  });
  const service = new CapturingService();
  const server = createHttpServer(service, { projectStore });
  const origin = await listen(server);

  try {
    const capabilities = await fetch(
      `${origin}/api/projects/project_repository/capabilities`,
    );
    assert.equal(capabilities.status, 200);
    assert.deepEqual(await capabilities.json(), {
      skills: [],
      mcpServers: [],
      permissionProfiles: [],
    });

    const toggle = await fetch(
      `${origin}/api/projects/project_repository/mcp/docs`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: false }),
      },
    );
    assert.equal(toggle.status, 204);
    assert.deepEqual(service.mcpUpdate, {
      name: "docs",
      enabled: false,
      projectId: "project_repository",
    });

    const run = await fetch(`${origin}/api/runs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: "project_repository",
        request: "Use selected settings",
        reasoningEffort: "high",
        permissionProfile: ":workspace",
      }),
    });
    assert.equal(run.status, 201);
    assert.deepEqual(service.input, {
      projectId: "project_repository",
      request: "Use selected settings",
      reasoningEffort: "high",
      permissionProfile: ":workspace",
    });
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    await rm(root, { recursive: true, force: true });
  }
});

test("browses and edits only files under a trusted project ID", async () => {
  const root = await mkdtemp(join(tmpdir(), "ews-http-files-"));
  const repository = join(root, "repository");
  await mkdir(join(repository, "src"), { recursive: true });
  await writeFile(join(repository, "README.md"), "before\n", "utf8");
  await writeFile(join(repository, "src", "chart.png"), Buffer.from([1, 2, 3]));
  const projectStore = await ProductStateStore.open({
    stateFile: join(root, "product.json"),
    defaultProject: { cwd: repository, name: "Repository" },
    createProjectId: () => "project_repository",
  });
  const server = createHttpServer(new CapturingService(), { projectStore });
  const origin = await listen(server);

  try {
    const listing = await fetch(
      `${origin}/api/projects/project_repository/files?path=`,
    );
    assert.equal(listing.status, 200);
    assert.deepEqual(await listing.json(), {
      directory: {
        path: "",
        entries: [
          {
            name: "src",
            path: "src",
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
    });

    const opened = await fetch(
      `${origin}/api/projects/project_repository/file?path=README.md`,
    );
    assert.equal(opened.status, 200);
    const openedBody = (await opened.json()) as {
      file: { version: string };
    };
    assert.match(openedBody.file.version, /^[a-f0-9]{64}$/u);

    const saved = await fetch(
      `${origin}/api/projects/project_repository/file`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path: "README.md",
          content: "after\n",
          expectedVersion: openedBody.file.version,
        }),
      },
    );
    assert.equal(saved.status, 200);
    assert.equal(
      await readFile(join(repository, "README.md"), "utf8"),
      "after\n",
    );

    const artifacts = await fetch(
      `${origin}/api/projects/project_repository/artifacts`,
    );
    assert.equal(artifacts.status, 200);
    const artifactsBody = (await artifacts.json()) as {
      artifacts: Array<{ path: string; kind: string }>;
    };
    assert.deepEqual(
      artifactsBody.artifacts
        .map(({ path, kind }) => ({ path, kind }))
        .sort((left, right) => left.path.localeCompare(right.path)),
      [
        { path: "README.md", kind: "document" },
        { path: "src/chart.png", kind: "image" },
      ],
    );
    const preview = await fetch(
      `${origin}/api/projects/project_repository/artifact?path=src%2Fchart.png`,
    );
    assert.equal(preview.status, 200);
    assert.equal(preview.headers.get("content-type"), "image/png");
    assert.deepEqual(
      Buffer.from(await preview.arrayBuffer()),
      Buffer.from([1, 2, 3]),
    );

    const escaped = await fetch(
      `${origin}/api/projects/project_repository/file?path=..%2Fsecret.txt`,
    );
    assert.equal(escaped.status, 400);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    await rm(root, { recursive: true, force: true });
  }
});

test("serves scoped Git review and confirmed write operations for a trusted project", async () => {
  const root = await mkdtemp(join(tmpdir(), "ews-http-git-"));
  const repository = join(root, "repository");
  await mkdir(repository, { recursive: true });
  await writeFile(join(repository, "tracked.txt"), "before\n", "utf8");
  await runGit(repository, "init", "-b", "main");
  await runGit(repository, "config", "user.email", "ews@example.test");
  await runGit(repository, "config", "user.name", "EWS Test");
  await runGit(repository, "add", "tracked.txt");
  await runGit(repository, "commit", "-m", "initial");
  const remote = join(root, "remote.git");
  await runGit(root, "init", "--bare", remote);
  await runGit(repository, "remote", "add", "origin", remote);
  await runGit(repository, "push", "--set-upstream", "origin", "main");
  await writeFile(join(repository, "tracked.txt"), "after\n", "utf8");
  const projectIds = ["project_repository", "project_worktree"];
  const projectStore = await ProductStateStore.open({
    stateFile: join(root, "product.json"),
    defaultProject: { cwd: repository, name: "Repository" },
    createProjectId: () => projectIds.shift()!,
  });
  const server = createHttpServer(new CapturingService(), { projectStore });
  const origin = await listen(server);

  try {
    const status = await fetch(
      `${origin}/api/projects/project_repository/git/status`,
    );
    assert.equal(status.status, 200);
    assert.deepEqual(await status.json(), {
      status: {
        isGitRepository: true,
        root: await realpath(repository),
        branch: "main",
        changes: [
          {
            path: "tracked.txt",
            operation: "modified",
            staged: false,
            unstaged: true,
          },
        ],
      },
    });

    const diff = await fetch(
      `${origin}/api/projects/project_repository/git/diff?path=tracked.txt&view=unstaged`,
    );
    assert.equal(diff.status, 200);
    assert.match(JSON.stringify(await diff.json()), /-before\\n\+after/u);

    const staged = await fetch(
      `${origin}/api/projects/project_repository/git/stage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paths: ["tracked.txt"] }),
      },
    );
    assert.equal(staged.status, 200);
    assert.deepEqual(await staged.json(), {
      result: { summary: "已暂存 1 个文件" },
    });

    const committed = await fetch(
      `${origin}/api/projects/project_repository/git/commit`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "update tracked file" }),
      },
    );
    assert.equal(committed.status, 200);
    const committedBody = (await committed.json()) as {
      result: { summary: string; commit: string };
    };
    assert.equal(committedBody.result.summary, "提交已创建");
    assert.match(committedBody.result.commit, /^[a-f0-9]{12}$/u);

    const pushed = await fetch(
      `${origin}/api/projects/project_repository/git/push`,
      { method: "POST" },
    );
    assert.equal(pushed.status, 200);
    assert.deepEqual(await pushed.json(), {
      result: { summary: "已推送到 origin/main" },
    });

    const branch = await fetch(
      `${origin}/api/projects/project_repository/git/branch`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "review", create: true }),
      },
    );
    assert.equal(branch.status, 200);

    const details = await fetch(
      `${origin}/api/projects/project_repository/git/details`,
    );
    assert.equal(details.status, 200);
    assert.deepEqual(
      ((await details.json()) as { details: { branches: string[] } }).details
        .branches,
      ["main", "review"],
    );

    const worktree = await fetch(
      `${origin}/api/projects/project_repository/git/worktree`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ branch: "worktree-task", createBranch: true }),
      },
    );
    assert.equal(worktree.status, 201);
    const worktreeBody = (await worktree.json()) as {
      worktree: { path: string; branch: string };
      project: { id: string; cwd: string };
    };
    assert.equal(worktreeBody.worktree.branch, "worktree-task");
    assert.equal(worktreeBody.project.id, "project_worktree");
    assert.equal(worktreeBody.project.cwd, worktreeBody.worktree.path);
    assert.equal((await stat(worktreeBody.worktree.path)).isDirectory(), true);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    await rm(root, { recursive: true, force: true });
  }
});

class CapturingService implements BrowserRunService {
  input: StartRunInput | undefined;
  renamedTo: string | undefined;
  archived: string | undefined;
  deleted: string | undefined;
  listedProjectId: string | undefined;
  mcpUpdate: { name: string; enabled: boolean; projectId?: string } | undefined;
  readonly conversations: ConversationSummary[] = [
    {
      id: "conversation_AuvBwtHS2XuBDKpZ0fRa",
      title: "研究计划",
      createdAt: "2026-08-07T00:00:00.000Z",
      updatedAt: "2026-08-07T00:01:00.000Z",
      cwd: "/workspace",
      modelProvider: "ews_chat_bridge",
      status: "completed",
    },
  ];
  readonly conversation: Conversation = {
    id: "conversation_AuvBwtHS2XuBDKpZ0fRa",
    title: "研究计划",
    createdAt: "2026-08-07T00:00:00.000Z",
    updatedAt: "2026-08-07T00:01:00.000Z",
    cwd: "/workspace",
    modelProvider: "ews_chat_bridge",
    status: "completed",
    messages: [{ role: "user", content: "第一轮问题" }],
  };

  async createRun(input: StartRunInput): Promise<PublicRun> {
    this.input = input;
    return {
      runId: "run_01J0HTTP",
      conversationId: "conversation_AuvBwtHS2XuBDKpZ0fRa",
    };
  }

  eventsFor(_runId: string): readonly BrowserVisibleRunEvent[] {
    return [];
  }

  async listConversations(projectId?: string): Promise<ConversationSummary[]> {
    this.listedProjectId = projectId;
    return this.conversations;
  }

  async readConversation(_conversationId: string): Promise<Conversation> {
    return this.conversation;
  }

  async renameConversation(
    _conversationId: string,
    title: string,
  ): Promise<void> {
    this.renamedTo = title;
  }

  async archiveConversation(conversationId: string): Promise<void> {
    this.archived = conversationId;
  }

  async deleteConversation(conversationId: string): Promise<void> {
    this.deleted = conversationId;
  }

  async interrupt(_runId: string): Promise<void> {
    return undefined;
  }

  async listSkills(): Promise<BrowserSkill[]> {
    return [];
  }

  async listMcpServers(): Promise<[]> {
    return [];
  }

  async setMcpServerEnabled(
    name: string,
    enabled: boolean,
    projectId?: string,
  ): Promise<void> {
    this.mcpUpdate = {
      name,
      enabled,
      ...(projectId ? { projectId } : {}),
    };
  }

  async listPermissionProfiles(): Promise<[]> {
    return [];
  }

  subscribe(
    _runId: string,
    _listener: (event: BrowserVisibleRunEvent) => void,
  ): () => void {
    return () => undefined;
  }

  async approve(_runId: string, _approvalId: string): Promise<void> {
    return undefined;
  }
}

async function listen(
  server: ReturnType<typeof createHttpServer>,
): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return `http://127.0.0.1:${address.port}`;
}

async function runGit(cwd: string, ...args: string[]): Promise<void> {
  await execFileAsync("git", args, { cwd });
}

test("rejects selecting a Codex conversation outside the requested project", async () => {
  const root = await mkdtemp(join(tmpdir(), "ews-http-conversation-project-"));
  const repository = join(root, "repository");
  const research = join(root, "research");
  await Promise.all([mkdir(repository), mkdir(research)]);
  const ids = ["project_repository", "project_research"];
  const projectStore = await ProductStateStore.open({
    stateFile: join(root, "product.json"),
    defaultProject: { cwd: repository, name: "Repository" },
    createProjectId: () => ids.shift()!,
  });
  await projectStore.addProject({ cwd: research, name: "Research" });
  const service = new ProjectScopedCapturingService();
  const server = createHttpServer(service, { projectStore });
  const origin = await listen(server);

  try {
    const conversationId = service.conversations[0]!.id;
    const response = await fetch(
      `${origin}/api/projects/project_research/conversations/${conversationId}/select`,
      { method: "POST" },
    );

    assert.equal(response.status, 400);
    assert.match(await response.text(), /Invalid product request/u);
    assert.equal(
      projectStore.snapshot().selectedConversationIds.project_research,
      undefined,
    );
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects cross-project conversation reads and mutations", async () => {
  const root = await mkdtemp(join(tmpdir(), "ews-http-conversation-scope-"));
  const repository = join(root, "repository");
  const research = join(root, "research");
  await Promise.all([mkdir(repository), mkdir(research)]);
  const ids = ["project_repository", "project_research"];
  const projectStore = await ProductStateStore.open({
    stateFile: join(root, "product.json"),
    defaultProject: { cwd: repository, name: "Repository" },
    createProjectId: () => ids.shift()!,
  });
  await projectStore.addProject({ cwd: research, name: "Research" });
  const service = new ProjectScopedCapturingService();
  const server = createHttpServer(service, { projectStore });
  const origin = await listen(server);
  const conversationId = service.conversations[0]!.id;
  const scopedPath = `${origin}/api/conversations/${conversationId}?projectId=project_research`;

  try {
    assert.equal((await fetch(scopedPath)).status, 400);
    assert.equal(
      (
        await fetch(scopedPath, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: "Must not rename" }),
        })
      ).status,
      400,
    );
    assert.equal((await fetch(scopedPath, { method: "DELETE" })).status, 400);
    assert.equal(service.renamedTo, undefined);
    assert.equal(service.deleted, undefined);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    await rm(root, { recursive: true, force: true });
  }
});

class ProjectScopedCapturingService extends CapturingService {
  override async listConversations(
    projectId?: string,
  ): Promise<ConversationSummary[]> {
    this.listedProjectId = projectId;
    return projectId === "project_repository" ? this.conversations : [];
  }
}

class DelayedListingService extends CapturingService {
  listCalls = 0;

  override async listConversations(): Promise<ConversationSummary[]> {
    this.listCalls += 1;
    return [];
  }
}

test("resumes a run event stream after the last acknowledged product event", async () => {
  const service = new EventCapturingService();
  const server = createHttpServer(service);
  const origin = await listen(server);

  try {
    const first = await fetch(`${origin}/api/runs/run_01J0EVENTS/events`);
    assert.equal(first.status, 200);
    const firstBody = await first.text();
    assert.match(firstBody, /id: run_01J0EVENTS:0/u);
    assert.match(firstBody, /id: run_01J0EVENTS:1/u);

    const resumed = await fetch(`${origin}/api/runs/run_01J0EVENTS/events`, {
      headers: { "Last-Event-ID": "run_01J0EVENTS:0" },
    });
    assert.equal(resumed.status, 200);
    const resumedBody = await resumed.text();
    assert.doesNotMatch(resumedBody, /id: run_01J0EVENTS:0/u);
    assert.match(resumedBody, /id: run_01J0EVENTS:1/u);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

class EventCapturingService extends CapturingService {
  private readonly events: BrowserVisibleRunEvent[] = [
    {
      type: "run.started",
      runId: "run_01J0EVENTS",
      occurredAt: "2026-08-09T10:00:00.000Z",
    },
    {
      type: "run.completed",
      runId: "run_01J0EVENTS",
      occurredAt: "2026-08-09T10:00:01.000Z",
      status: "completed",
    },
  ];

  override eventsFor(_runId: string): readonly BrowserVisibleRunEvent[] {
    return this.events;
  }
}
