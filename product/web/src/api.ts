export type ConversationMessage = {
  role: "assistant" | "user";
  content: string;
};

export type ConversationSummary = {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  cwd: string;
  modelProvider: string;
  status: "running" | "waitingApproval" | "completed" | "stopped" | "failed";
  activeRunId?: string;
};

export type Project = {
  id: string;
  name: string;
  cwd: string;
  expanded: boolean;
};

export type ProductState = {
  projects: Project[];
  selectedProjectId: string;
  selectedConversationIds: Record<string, string>;
  conversations: Record<string, { pinned: boolean; order: number }>;
};

export type RuntimeInfo = {
  binaryPath: string;
  version: string;
  sourceCommit: string;
  buildSource: string;
  runtime: string;
  appServerArgs: string;
  webBuildVersion: string;
  modelId: string;
  modelDisplayName: string;
  modelProvider: string;
  reasoningEffort: string;
  status: string;
  lastError: string | null;
};

export type WorkspaceEntry = {
  name: string;
  path: string;
  kind: "directory" | "file";
  editable: boolean;
};

export type WorkspaceDirectory = {
  path: string;
  entries: WorkspaceEntry[];
};

export type WorkspaceTextFile = {
  path: string;
  content: string;
  language: string;
  version: string;
};

export type WorkspaceArtifact = {
  path: string;
  kind: "document" | "image" | "data";
  mimeType: string;
  editable: boolean;
  size: number;
  modifiedAt: string;
};

export type GitWorkspaceChange = {
  path: string;
  operation: "added" | "deleted" | "modified" | "renamed" | "untracked";
  staged: boolean;
  unstaged: boolean;
};

export type GitWorkspaceStatus = {
  isGitRepository: boolean;
  root: string | null;
  branch: string | null;
  changes: GitWorkspaceChange[];
};

export type GitWorkspaceDiff = {
  path: string;
  view: "staged" | "unstaged";
  patch: string;
  addedLineCount: number;
  removedLineCount: number;
};

export type GitWorkspaceDetails = {
  branches: string[];
  upstream: { name: string; ahead: number; behind: number } | null;
  worktrees: Array<{ path: string; branch: string | null; current: boolean }>;
};

export type GitOperationResult = {
  summary: string;
  commit?: string;
};

export type Conversation = ConversationSummary & {
  messages: ConversationMessage[];
};

export type RunAttachment =
  | {
      kind: "text";
      name: string;
      mimeType: string;
      content: string;
    }
  | {
      kind: "image";
      name: string;
      mimeType: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
      dataUrl: string;
    }
  | {
      kind: "link";
      title: string;
      url: string;
    };

type StartRunRequest = {
  request: string;
  projectId: string;
  conversationId?: string;
  skillName?: string;
  attachments?: RunAttachment[];
  reasoningEffort?: "providerDefault" | "low" | "medium" | "high";
  permissionProfile?: string;
};

type StartRunResponse = {
  runId: string;
  conversationId: string;
};

export type BrowserSkill = {
  name: string;
  description: string;
  enabled: boolean;
};

export type BrowserMcpServer = {
  name: string;
  enabled: boolean;
  state: "ready" | "starting" | "needsAuth" | "failed" | "disabled";
  authStatus:
    | "unknown"
    | "unsupported"
    | "notLoggedIn"
    | "bearerToken"
    | "oAuth";
  toolCount: number;
  resourceCount: number;
  error?: string;
};

export type BrowserPermissionProfile = {
  id: string;
  description: string | null;
  allowed: boolean;
};

export type ProjectCapabilities = {
  skills: BrowserSkill[];
  mcpServers: BrowserMcpServer[];
  permissionProfiles: BrowserPermissionProfile[];
};

export async function startRun(
  input: StartRunRequest,
): Promise<StartRunResponse> {
  const response = await fetch("/api/runs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });

  if (!response.ok) {
    throw new Error("本地 Gateway 无法启动此运行。");
  }

  const value: unknown = await response.json();
  if (
    !isRecord(value) ||
    !isProductRunId(value.runId) ||
    !isConversationId(value.conversationId)
  ) {
    throw new Error("本地 Gateway 返回了无效的运行。");
  }
  return { runId: value.runId, conversationId: value.conversationId };
}

export async function listConversations(
  projectId: string,
): Promise<ConversationSummary[]> {
  const response = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/conversations`,
  );
  if (!response.ok) {
    throw new Error("本地 Gateway 无法加载 Codex 对话历史。");
  }
  const value: unknown = await response.json();
  if (!isRecord(value) || !Array.isArray(value.conversations)) {
    throw new Error("本地 Gateway 返回了无效的对话历史。");
  }
  return value.conversations.map(parseConversationSummary);
}

export async function loadProductState(): Promise<ProductState> {
  const response = await fetch("/api/projects");
  if (!response.ok) {
    throw new Error("本地 Gateway 无法加载项目。");
  }
  const value: unknown = await response.json();
  if (!isRecord(value)) {
    throw new Error("本地 Gateway 返回了无效的项目状态。");
  }
  return parseProductState(value.state);
}

export async function addProject(input: {
  cwd: string;
  name?: string;
}): Promise<Project> {
  const response = await fetch("/api/projects", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    throw new Error("无法添加本地项目文件夹。");
  }
  const value: unknown = await response.json();
  if (!isRecord(value)) {
    throw new Error("本地 Gateway 返回了无效的项目。");
  }
  return parseProject(value.project);
}

export async function updateProject(
  projectId: string,
  update: { name?: string; expanded?: boolean },
): Promise<void> {
  await projectMutation(`/api/projects/${encodeURIComponent(projectId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(update),
  });
}

export async function removeProject(projectId: string): Promise<void> {
  await projectMutation(`/api/projects/${encodeURIComponent(projectId)}`, {
    method: "DELETE",
  });
}

export async function reorderProjects(projectIds: string[]): Promise<void> {
  await projectMutation("/api/projects/order", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projectIds }),
  });
}

export async function selectProject(projectId: string): Promise<void> {
  await projectMutation(
    `/api/projects/${encodeURIComponent(projectId)}/select`,
    { method: "POST" },
  );
}

export async function selectConversation(
  projectId: string,
  conversationId: string,
): Promise<void> {
  await projectMutation(
    `/api/projects/${encodeURIComponent(projectId)}/conversations/${encodeURIComponent(conversationId)}/select`,
    { method: "POST" },
  );
}

export async function organizeConversation(
  projectId: string,
  conversationId: string,
  organization: { pinned: boolean; order: number },
): Promise<void> {
  await sendConversationMutation(
    projectId,
    conversationId,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(organization),
    },
    "/organization",
  );
}

export async function deleteConversation(
  projectId: string,
  conversationId: string,
): Promise<void> {
  await sendConversationMutation(projectId, conversationId, {
    method: "DELETE",
  });
}

export async function getRuntimeInfo(): Promise<RuntimeInfo> {
  const response = await fetch("/api/runtime");
  if (!response.ok) {
    throw new Error("无法读取 Codex runtime 状态。");
  }
  const value: unknown = await response.json();
  if (!isRecord(value) || !isRecord(value.runtime)) {
    throw new Error("本地 Gateway 返回了无效的 runtime 状态。");
  }
  const runtime = value.runtime;
  const keys = [
    "binaryPath",
    "version",
    "sourceCommit",
    "buildSource",
    "runtime",
    "appServerArgs",
    "webBuildVersion",
    "modelId",
    "modelDisplayName",
    "modelProvider",
    "reasoningEffort",
    "status",
  ] as const;
  if (keys.some((key) => typeof runtime[key] !== "string")) {
    throw new Error("本地 Gateway 返回了无效的 runtime 状态。");
  }
  if (runtime.lastError !== null && typeof runtime.lastError !== "string") {
    throw new Error("本地 Gateway 返回了无效的 runtime 状态。");
  }
  return {
    ...Object.fromEntries(keys.map((key) => [key, runtime[key]])),
    lastError: runtime.lastError,
  } as RuntimeInfo;
}

export async function readConversation(
  projectId: string,
  conversationId: string,
): Promise<Conversation> {
  const response = await fetch(conversationPath(projectId, conversationId));
  if (!response.ok) {
    throw new Error("本地 Gateway 无法读取此 Codex 对话。");
  }
  const value: unknown = await response.json();
  if (!isRecord(value)) {
    throw new Error("本地 Gateway 返回了无效的对话。");
  }
  return parseConversation(value.conversation);
}

export async function renameConversation(
  projectId: string,
  conversationId: string,
  title: string,
): Promise<void> {
  await sendConversationMutation(projectId, conversationId, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title }),
  });
}

export async function archiveConversation(
  projectId: string,
  conversationId: string,
): Promise<void> {
  await sendConversationMutation(
    projectId,
    conversationId,
    { method: "POST" },
    "/archive",
  );
}

export async function approveRun(
  runId: string,
  approvalId: string,
  decision: "accept" | "acceptForSession" | "decline" = "accept",
): Promise<void> {
  const response = await fetch(
    `/api/runs/${encodeURIComponent(runId)}/approve`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ approvalId, decision }),
    },
  );

  if (!response.ok) {
    throw new Error("本地 Gateway 无法提交此批准。");
  }
}

export async function interruptRun(runId: string): Promise<void> {
  const response = await fetch(
    `/api/runs/${encodeURIComponent(runId)}/interrupt`,
    { method: "POST" },
  );
  if (!response.ok) {
    throw new Error("本地 Gateway 无法停止此运行。");
  }
}

export async function listSkills(): Promise<BrowserSkill[]> {
  const response = await fetch("/api/skills");
  if (!response.ok) {
    throw new Error("本地 Gateway 无法加载可用技能。");
  }

  const value: unknown = await response.json();
  if (!isRecord(value) || !Array.isArray(value.skills)) {
    throw new Error("本地 Gateway 返回了无效的技能列表。");
  }

  return value.skills.map(parseBrowserSkill);
}

export async function getProjectCapabilities(
  projectId: string,
): Promise<ProjectCapabilities> {
  const response = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/capabilities`,
  );
  const value: unknown = await response.json();
  if (
    !response.ok ||
    !isRecord(value) ||
    !Array.isArray(value.skills) ||
    !Array.isArray(value.mcpServers) ||
    !Array.isArray(value.permissionProfiles)
  ) {
    throw new Error("无法读取当前项目的 Skills、MCP 和权限配置。");
  }
  return {
    skills: value.skills.map(parseBrowserSkill),
    mcpServers: value.mcpServers.map(parseBrowserMcpServer),
    permissionProfiles: value.permissionProfiles.map(
      parseBrowserPermissionProfile,
    ),
  };
}

export async function setMcpServerEnabled(
  projectId: string,
  name: string,
  enabled: boolean,
): Promise<void> {
  const response = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/mcp/${encodeURIComponent(name)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled }),
    },
  );
  if (!response.ok) {
    throw new Error("无法更新此 MCP server。");
  }
}

export async function listWorkspaceDirectory(
  projectId: string,
  path: string,
): Promise<WorkspaceDirectory> {
  const response = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/files?path=${encodeURIComponent(path)}`,
  );
  const value: unknown = await response.json();
  if (!response.ok || !isRecord(value)) {
    throw new Error("无法读取项目文件。");
  }
  return parseWorkspaceDirectory(value.directory);
}

export async function readWorkspaceFile(
  projectId: string,
  path: string,
): Promise<WorkspaceTextFile> {
  const response = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/file?path=${encodeURIComponent(path)}`,
  );
  const value: unknown = await response.json();
  if (!response.ok || !isRecord(value)) {
    throw new Error("无法打开此文本文件。");
  }
  return parseWorkspaceTextFile(value.file);
}

export async function writeWorkspaceFile(
  projectId: string,
  update: { path: string; content: string; expectedVersion: string },
): Promise<WorkspaceTextFile> {
  const response = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/file`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(update),
    },
  );
  const value: unknown = await response.json();
  if (!response.ok || !isRecord(value)) {
    throw new Error("无法保存此文件，它可能已在其他位置发生变化。");
  }
  return parseWorkspaceTextFile(value.file);
}

export async function listWorkspaceArtifacts(
  projectId: string,
): Promise<WorkspaceArtifact[]> {
  const response = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/artifacts`,
  );
  const value: unknown = await response.json();
  if (!response.ok || !isRecord(value) || !Array.isArray(value.artifacts)) {
    throw new Error("无法读取项目工件。");
  }
  return value.artifacts.map(parseWorkspaceArtifact);
}

export function workspaceArtifactUrl(projectId: string, path: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/artifact?path=${encodeURIComponent(path)}`;
}

export async function getGitStatus(
  projectId: string,
): Promise<GitWorkspaceStatus> {
  const response = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/git/status`,
  );
  const value: unknown = await response.json();
  if (!response.ok || !isRecord(value)) {
    throw new Error("无法读取 Git 状态。");
  }
  return parseGitWorkspaceStatus(value.status);
}

export async function getGitDiff(
  projectId: string,
  path: string,
  view: "staged" | "unstaged",
): Promise<GitWorkspaceDiff> {
  const response = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/git/diff?path=${encodeURIComponent(path)}&view=${view}`,
  );
  const value: unknown = await response.json();
  if (!response.ok || !isRecord(value)) {
    throw new Error("无法读取 Git Diff。");
  }
  return parseGitWorkspaceDiff(value.diff);
}

export async function getGitDetails(
  projectId: string,
): Promise<GitWorkspaceDetails> {
  const response = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/git/details`,
  );
  const value: unknown = await response.json();
  if (!response.ok || !isRecord(value)) {
    throw new Error("无法读取 Git 分支与 Worktree。");
  }
  return parseGitWorkspaceDetails(value.details);
}

export async function stageGitFiles(
  projectId: string,
  paths: string[],
): Promise<GitOperationResult> {
  return sendGitMutation(projectId, "stage", { paths });
}

export async function commitGit(
  projectId: string,
  message: string,
): Promise<GitOperationResult> {
  return sendGitMutation(projectId, "commit", { message });
}

export async function pushGit(projectId: string): Promise<GitOperationResult> {
  return sendGitMutation(projectId, "push", {});
}

export async function switchGitBranch(
  projectId: string,
  name: string,
  create: boolean,
): Promise<GitOperationResult> {
  return sendGitMutation(projectId, "branch", { name, create });
}

export async function createGitWorktree(
  projectId: string,
  branch: string,
  createBranch: boolean,
): Promise<{ worktree: { path: string; branch: string }; project: Project }> {
  const response = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/git/worktree`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ branch, createBranch }),
    },
  );
  const value: unknown = await response.json();
  if (
    !response.ok ||
    !isRecord(value) ||
    !isRecord(value.worktree) ||
    typeof value.worktree.path !== "string" ||
    typeof value.worktree.branch !== "string"
  ) {
    throw new Error("无法创建 Git Worktree。");
  }
  return {
    worktree: {
      path: value.worktree.path,
      branch: value.worktree.branch,
    },
    project: parseProject(value.project),
  };
}

async function sendGitMutation(
  projectId: string,
  operation: "stage" | "commit" | "branch" | "push",
  body: unknown,
): Promise<GitOperationResult> {
  const response = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/git/${operation}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
  const value: unknown = await response.json();
  if (!response.ok || !isRecord(value)) {
    throw new Error("Git 操作失败，工作区未被静默修改。");
  }
  return parseGitOperationResult(value.result);
}

async function sendConversationMutation(
  projectId: string,
  conversationId: string,
  init: RequestInit,
  suffix = "",
): Promise<void> {
  const response = await fetch(
    conversationPath(projectId, conversationId, suffix),
    init,
  );
  if (!response.ok) {
    throw new Error("本地 Gateway 无法更新此 Codex 对话。");
  }
}

function conversationPath(
  projectId: string,
  conversationId: string,
  suffix = "",
): string {
  return `/api/conversations/${encodeURIComponent(conversationId)}${suffix}?projectId=${encodeURIComponent(projectId)}`;
}

function parseConversation(value: unknown): Conversation {
  if (!isRecord(value) || !Array.isArray(value.messages)) {
    throw new Error("本地 Gateway 返回了无效的对话。");
  }
  return {
    ...parseConversationSummary(value),
    messages: value.messages.map(parseConversationMessage),
  };
}

function parseConversationSummary(value: unknown): ConversationSummary {
  if (
    !isRecord(value) ||
    !isConversationId(value.id) ||
    typeof value.title !== "string" ||
    !isTimestamp(value.createdAt) ||
    !isTimestamp(value.updatedAt)
  ) {
    throw new Error("本地 Gateway 返回了无效的对话历史。");
  }
  return {
    id: value.id,
    title: value.title,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    cwd: typeof value.cwd === "string" ? value.cwd : "",
    modelProvider:
      typeof value.modelProvider === "string" ? value.modelProvider : "unknown",
    status: isConversationStatus(value.status) ? value.status : "completed",
    ...(isProductRunId(value.activeRunId)
      ? { activeRunId: value.activeRunId }
      : {}),
  };
}

async function projectMutation(path: string, init: RequestInit): Promise<void> {
  const response = await fetch(path, init);
  if (!response.ok) {
    throw new Error("本地 Gateway 无法更新项目。");
  }
}

function parseProductState(value: unknown): ProductState {
  if (
    !isRecord(value) ||
    !Array.isArray(value.projects) ||
    typeof value.selectedProjectId !== "string" ||
    !isRecord(value.selectedConversationIds) ||
    !isRecord(value.conversations)
  ) {
    throw new Error("本地 Gateway 返回了无效的项目状态。");
  }
  return {
    projects: value.projects.map(parseProject),
    selectedProjectId: value.selectedProjectId,
    selectedConversationIds: Object.fromEntries(
      Object.entries(value.selectedConversationIds).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    ),
    conversations: Object.fromEntries(
      Object.entries(value.conversations).flatMap(([id, item]) =>
        isRecord(item) &&
        typeof item.pinned === "boolean" &&
        Number.isSafeInteger(item.order)
          ? [[id, { pinned: item.pinned, order: item.order as number }]]
          : [],
      ),
    ),
  };
}

function parseProject(value: unknown): Project {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    typeof value.name !== "string" ||
    typeof value.cwd !== "string" ||
    typeof value.expanded !== "boolean"
  ) {
    throw new Error("本地 Gateway 返回了无效的项目。");
  }
  return {
    id: value.id,
    name: value.name,
    cwd: value.cwd,
    expanded: value.expanded,
  };
}

function parseWorkspaceDirectory(value: unknown): WorkspaceDirectory {
  if (
    !isRecord(value) ||
    typeof value.path !== "string" ||
    !Array.isArray(value.entries)
  ) {
    throw new Error("本地 Gateway 返回了无效的目录。");
  }
  return {
    path: value.path,
    entries: value.entries.map((entry) => {
      if (
        !isRecord(entry) ||
        typeof entry.name !== "string" ||
        typeof entry.path !== "string" ||
        (entry.kind !== "directory" && entry.kind !== "file") ||
        typeof entry.editable !== "boolean"
      ) {
        throw new Error("本地 Gateway 返回了无效的目录。");
      }
      return {
        name: entry.name,
        path: entry.path,
        kind: entry.kind,
        editable: entry.editable,
      };
    }),
  };
}

function parseWorkspaceTextFile(value: unknown): WorkspaceTextFile {
  if (
    !isRecord(value) ||
    typeof value.path !== "string" ||
    typeof value.content !== "string" ||
    typeof value.language !== "string" ||
    typeof value.version !== "string"
  ) {
    throw new Error("本地 Gateway 返回了无效的文本文件。");
  }
  return {
    path: value.path,
    content: value.content,
    language: value.language,
    version: value.version,
  };
}

function parseWorkspaceArtifact(value: unknown): WorkspaceArtifact {
  if (
    !isRecord(value) ||
    typeof value.path !== "string" ||
    (value.kind !== "document" &&
      value.kind !== "image" &&
      value.kind !== "data") ||
    typeof value.mimeType !== "string" ||
    typeof value.editable !== "boolean" ||
    !Number.isSafeInteger(value.size) ||
    typeof value.modifiedAt !== "string" ||
    Number.isNaN(Date.parse(value.modifiedAt))
  ) {
    throw new Error("本地 Gateway 返回了无效的工件列表。");
  }
  return {
    path: value.path,
    kind: value.kind,
    mimeType: value.mimeType,
    editable: value.editable,
    size: value.size as number,
    modifiedAt: value.modifiedAt,
  };
}

function parseGitWorkspaceStatus(value: unknown): GitWorkspaceStatus {
  if (
    !isRecord(value) ||
    typeof value.isGitRepository !== "boolean" ||
    (value.root !== null && typeof value.root !== "string") ||
    (value.branch !== null && typeof value.branch !== "string") ||
    !Array.isArray(value.changes)
  ) {
    throw new Error("本地 Gateway 返回了无效的 Git 状态。");
  }
  return {
    isGitRepository: value.isGitRepository,
    root: value.root,
    branch: value.branch,
    changes: value.changes.map((change) => {
      if (
        !isRecord(change) ||
        typeof change.path !== "string" ||
        !isGitOperation(change.operation) ||
        typeof change.staged !== "boolean" ||
        typeof change.unstaged !== "boolean"
      ) {
        throw new Error("本地 Gateway 返回了无效的 Git 状态。");
      }
      return {
        path: change.path,
        operation: change.operation,
        staged: change.staged,
        unstaged: change.unstaged,
      };
    }),
  };
}

function parseGitWorkspaceDiff(value: unknown): GitWorkspaceDiff {
  if (
    !isRecord(value) ||
    typeof value.path !== "string" ||
    (value.view !== "staged" && value.view !== "unstaged") ||
    typeof value.patch !== "string" ||
    !Number.isSafeInteger(value.addedLineCount) ||
    !Number.isSafeInteger(value.removedLineCount)
  ) {
    throw new Error("本地 Gateway 返回了无效的 Git Diff。");
  }
  return {
    path: value.path,
    view: value.view,
    patch: value.patch,
    addedLineCount: value.addedLineCount as number,
    removedLineCount: value.removedLineCount as number,
  };
}

function parseGitWorkspaceDetails(value: unknown): GitWorkspaceDetails {
  if (
    !isRecord(value) ||
    !Array.isArray(value.branches) ||
    value.branches.some((branch) => typeof branch !== "string") ||
    !Array.isArray(value.worktrees)
  ) {
    throw new Error("本地 Gateway 返回了无效的 Git 分支信息。");
  }
  let upstream: GitWorkspaceDetails["upstream"] = null;
  if (value.upstream !== null) {
    if (
      !isRecord(value.upstream) ||
      typeof value.upstream.name !== "string" ||
      !Number.isSafeInteger(value.upstream.ahead) ||
      !Number.isSafeInteger(value.upstream.behind)
    ) {
      throw new Error("本地 Gateway 返回了无效的 Git upstream。");
    }
    upstream = {
      name: value.upstream.name,
      ahead: value.upstream.ahead as number,
      behind: value.upstream.behind as number,
    };
  }
  return {
    branches: value.branches,
    upstream,
    worktrees: value.worktrees.map((worktree) => {
      if (
        !isRecord(worktree) ||
        typeof worktree.path !== "string" ||
        (worktree.branch !== null && typeof worktree.branch !== "string") ||
        typeof worktree.current !== "boolean"
      ) {
        throw new Error("本地 Gateway 返回了无效的 Git Worktree。");
      }
      return {
        path: worktree.path,
        branch: worktree.branch,
        current: worktree.current,
      };
    }),
  };
}

function parseGitOperationResult(value: unknown): GitOperationResult {
  if (
    !isRecord(value) ||
    typeof value.summary !== "string" ||
    (value.commit !== undefined && typeof value.commit !== "string")
  ) {
    throw new Error("本地 Gateway 返回了无效的 Git 操作结果。");
  }
  return {
    summary: value.summary,
    ...(typeof value.commit === "string" ? { commit: value.commit } : {}),
  };
}

function isGitOperation(
  value: unknown,
): value is GitWorkspaceChange["operation"] {
  return (
    value === "added" ||
    value === "deleted" ||
    value === "modified" ||
    value === "renamed" ||
    value === "untracked"
  );
}

function isConversationStatus(
  value: unknown,
): value is ConversationSummary["status"] {
  return (
    value === "running" ||
    value === "waitingApproval" ||
    value === "completed" ||
    value === "stopped" ||
    value === "failed"
  );
}

function parseConversationMessage(value: unknown): ConversationMessage {
  if (
    !isRecord(value) ||
    (value.role !== "assistant" && value.role !== "user") ||
    typeof value.content !== "string"
  ) {
    throw new Error("本地 Gateway 返回了无效的对话消息。");
  }
  return { role: value.role, content: value.content };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isProductRunId(value: unknown): value is string {
  return typeof value === "string" && /^run_[A-Za-z0-9_-]+$/u.test(value);
}

function isConversationId(value: unknown): value is string {
  return (
    typeof value === "string" && /^conversation_[A-Za-z0-9_-]{20}$/u.test(value)
  );
}

function isTimestamp(value: unknown): value is string {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

function parseBrowserSkill(value: unknown): BrowserSkill {
  if (
    !isRecord(value) ||
    typeof value.name !== "string" ||
    typeof value.description !== "string" ||
    typeof value.enabled !== "boolean" ||
    Object.keys(value).some(
      (key) => key !== "name" && key !== "description" && key !== "enabled",
    )
  ) {
    throw new Error("本地 Gateway 返回了无效的技能列表。");
  }
  return {
    name: value.name,
    description: value.description,
    enabled: value.enabled,
  };
}

function parseBrowserMcpServer(value: unknown): BrowserMcpServer {
  if (
    !isRecord(value) ||
    typeof value.name !== "string" ||
    typeof value.enabled !== "boolean" ||
    !isMcpState(value.state) ||
    !isMcpAuthStatus(value.authStatus) ||
    !Number.isSafeInteger(value.toolCount) ||
    !Number.isSafeInteger(value.resourceCount) ||
    (value.error !== undefined && typeof value.error !== "string")
  ) {
    throw new Error("本地 Gateway 返回了无效的 MCP server 状态。");
  }
  return {
    name: value.name,
    enabled: value.enabled,
    state: value.state,
    authStatus: value.authStatus,
    toolCount: value.toolCount as number,
    resourceCount: value.resourceCount as number,
    ...(typeof value.error === "string" ? { error: value.error } : {}),
  };
}

function parseBrowserPermissionProfile(
  value: unknown,
): BrowserPermissionProfile {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    (value.description !== null && typeof value.description !== "string") ||
    typeof value.allowed !== "boolean"
  ) {
    throw new Error("本地 Gateway 返回了无效的权限配置。");
  }
  return {
    id: value.id,
    description: value.description,
    allowed: value.allowed,
  };
}

function isMcpState(value: unknown): value is BrowserMcpServer["state"] {
  return (
    value === "ready" ||
    value === "starting" ||
    value === "needsAuth" ||
    value === "failed" ||
    value === "disabled"
  );
}

function isMcpAuthStatus(
  value: unknown,
): value is BrowserMcpServer["authStatus"] {
  return (
    value === "unknown" ||
    value === "unsupported" ||
    value === "notLoggedIn" ||
    value === "bearerToken" ||
    value === "oAuth"
  );
}
