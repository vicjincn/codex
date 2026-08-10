import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import App from "./App.js";

const nativeConversation = {
  id: "conversation_AuvBwtHS2XuBDKpZ0fRa",
  title: "研究计划",
  createdAt: "2026-08-07T00:00:00.000Z",
  updatedAt: "2026-08-07T00:01:00.000Z",
  cwd: "/workspace/EWS-Codex",
  modelProvider: "ews_chat_bridge",
  status: "completed" as const,
};

const project = {
  id: "project_repository",
  name: "EWS-runtime",
  cwd: "/workspace/EWS-Codex",
  expanded: true,
};

const mocks = vi.hoisted(() => ({
  approveRun: vi.fn(),
  addProject: vi.fn(),
  archiveConversation: vi.fn(),
  commitGit: vi.fn(),
  createGitWorktree: vi.fn(),
  deleteConversation: vi.fn(),
  emit: undefined as undefined | ((event: unknown) => void),
  emitters: new Map<string, (event: unknown) => void>(),
  getProjectCapabilities: vi.fn(),
  getGitDetails: vi.fn(),
  getRuntimeInfo: vi.fn(),
  getGitDiff: vi.fn(),
  getGitStatus: vi.fn(),
  interruptRun: vi.fn(),
  listConversations: vi.fn(),
  listWorkspaceArtifacts: vi.fn(),
  listWorkspaceDirectory: vi.fn(),
  loadProductState: vi.fn(),
  organizeConversation: vi.fn(),
  readConversation: vi.fn(),
  readWorkspaceFile: vi.fn(),
  removeProject: vi.fn(),
  reorderProjects: vi.fn(),
  renameConversation: vi.fn(),
  selectConversation: vi.fn(),
  selectProject: vi.fn(),
  setMcpServerEnabled: vi.fn(),
  stageGitFiles: vi.fn(),
  startRun: vi.fn(),
  streamRunEvents: vi.fn(),
  switchGitBranch: vi.fn(),
  updateProject: vi.fn(),
  writeWorkspaceFile: vi.fn(),
  workspaceArtifactUrl: vi.fn(),
}));

vi.mock("./api.js", () => ({
  approveRun: mocks.approveRun,
  addProject: mocks.addProject,
  archiveConversation: mocks.archiveConversation,
  commitGit: mocks.commitGit,
  createGitWorktree: mocks.createGitWorktree,
  deleteConversation: mocks.deleteConversation,
  getProjectCapabilities: mocks.getProjectCapabilities,
  getGitDetails: mocks.getGitDetails,
  getRuntimeInfo: mocks.getRuntimeInfo,
  getGitDiff: mocks.getGitDiff,
  getGitStatus: mocks.getGitStatus,
  interruptRun: mocks.interruptRun,
  listConversations: mocks.listConversations,
  listWorkspaceArtifacts: mocks.listWorkspaceArtifacts,
  listWorkspaceDirectory: mocks.listWorkspaceDirectory,
  loadProductState: mocks.loadProductState,
  organizeConversation: mocks.organizeConversation,
  readConversation: mocks.readConversation,
  readWorkspaceFile: mocks.readWorkspaceFile,
  removeProject: mocks.removeProject,
  reorderProjects: mocks.reorderProjects,
  renameConversation: mocks.renameConversation,
  selectConversation: mocks.selectConversation,
  selectProject: mocks.selectProject,
  setMcpServerEnabled: mocks.setMcpServerEnabled,
  stageGitFiles: mocks.stageGitFiles,
  startRun: mocks.startRun,
  switchGitBranch: mocks.switchGitBranch,
  updateProject: mocks.updateProject,
  writeWorkspaceFile: mocks.writeWorkspaceFile,
  workspaceArtifactUrl: mocks.workspaceArtifactUrl,
}));

vi.mock("./run-stream.js", () => ({
  streamRunEvents: mocks.streamRunEvents,
}));

beforeEach(() => {
  vi.clearAllMocks();
  delete window.ewsDesktop;
  mocks.emitters.clear();
  window.localStorage.clear();
  mocks.loadProductState.mockResolvedValue({
    projects: [project],
    selectedProjectId: project.id,
    selectedConversationIds: {},
    conversations: {},
  });
  mocks.getRuntimeInfo.mockResolvedValue({
    binaryPath: "/workspace/EWS-Codex/codex-rs/target/release/codex",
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
    lastError: "Invalid product request",
  });
  mocks.getProjectCapabilities.mockResolvedValue({
    skills: [],
    mcpServers: [],
    permissionProfiles: [],
  });
  mocks.listConversations.mockResolvedValue([]);
  mocks.listWorkspaceDirectory.mockResolvedValue({ path: "", entries: [] });
  mocks.listWorkspaceArtifacts.mockResolvedValue([]);
  mocks.workspaceArtifactUrl.mockReturnValue("/api/artifact");
  mocks.getGitStatus.mockResolvedValue({
    isGitRepository: true,
    root: "/workspace/EWS-Codex",
    branch: "main",
    changes: [],
  });
  mocks.getGitDetails.mockResolvedValue({
    branches: ["main"],
    upstream: null,
    worktrees: [
      { path: "/workspace/EWS-Codex", branch: "main", current: true },
    ],
  });
  mocks.readConversation.mockResolvedValue({
    ...nativeConversation,
    messages: [],
  });
  mocks.startRun.mockResolvedValue({
    runId: "run_01J0WEB",
    conversationId: nativeConversation.id,
  });
  mocks.streamRunEvents.mockImplementation((runId, onEvent) => {
    mocks.emit = onEvent;
    mocks.emitters.set(runId, onEvent);
    return vi.fn();
  });
});

afterEach(() => {
  cleanup();
  mocks.emit = undefined;
});

test("creates a persisted Codex conversation and streams its first answer", async () => {
  const user = userEvent.setup();
  render(<App />);

  await user.type(screen.getByLabelText("发送消息"), "第一轮问题");
  await user.click(screen.getByRole("button", { name: "发送" }));

  expect(mocks.startRun).toHaveBeenCalledWith({
    projectId: project.id,
    request: "第一轮问题",
  });
  act(() => {
    mocks.emit?.({
      type: "assistant.delta",
      runId: "run_01J0WEB",
      occurredAt: "2026-08-07T04:00:00.000Z",
      delta: "第一轮回答",
    });
    mocks.emit?.({
      type: "run.completed",
      runId: "run_01J0WEB",
      occurredAt: "2026-08-07T04:00:01.000Z",
      status: "completed",
    });
  });

  expect(screen.getByText("第一轮回答")).toBeTruthy();
  expect(mocks.listConversations).toHaveBeenCalled();
});

test("renders native Agent activity lifecycle separately from the final answer", async () => {
  const user = userEvent.setup();
  render(<App />);

  await user.type(screen.getByLabelText("发送消息"), "检查项目状态");
  await user.click(screen.getByRole("button", { name: "发送" }));
  act(() => {
    mocks.emit?.({
      type: "activity.updated",
      runId: "run_01J0WEB",
      occurredAt: "2026-08-09T12:00:00.000Z",
      activityId: "activity_01J0WEB",
      kind: "command",
      status: "running",
      label: "正在执行命令",
      command: "pnpm test",
      cwd: "/workspace/EWS-Codex",
    });
  });
  expect(screen.getByRole("region", { name: "执行过程" })).toBeTruthy();
  expect(screen.getByText("正在执行命令")).toBeTruthy();
  expect(screen.getByText("pnpm test")).toBeTruthy();
  expect(screen.getByText("/workspace/EWS-Codex")).toBeTruthy();

  act(() => {
    mocks.emit?.({
      type: "activity.output",
      runId: "run_01J0WEB",
      occurredAt: "2026-08-09T12:00:00.500Z",
      activityId: "activity_01J0WEB",
      delta: "PASS src/App.test.tsx\n",
    });
  });
  expect(screen.getByText("终端输出")).toBeTruthy();
  expect(screen.getByText(/PASS src\/App\.test\.tsx/u)).toBeTruthy();

  act(() => {
    mocks.emit?.({
      type: "activity.updated",
      runId: "run_01J0WEB",
      occurredAt: "2026-08-09T12:00:01.000Z",
      activityId: "activity_01J0WEB",
      kind: "command",
      status: "completed",
      label: "命令执行完成",
      command: "pnpm test",
      cwd: "/workspace/EWS-Codex",
      exitCode: 0,
      durationMs: 1_342,
    });
  });
  expect(screen.getByText("命令执行完成")).toBeTruthy();
  expect(screen.getByText("退出码 0")).toBeTruthy();
  expect(screen.getByText("1.3 秒")).toBeTruthy();
  expect(screen.queryByText("正在执行命令")).toBeNull();

  act(() => {
    mocks.emit?.({
      type: "activity.updated",
      runId: "run_01J0WEB",
      occurredAt: "2026-08-09T12:00:02.000Z",
      activityId: "activity_01J0FILES",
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
  });
  expect(screen.getByText("修改 · product/web/src/App.tsx")).toBeTruthy();
  expect(screen.getByText("重命名 · old-name.ts → new-name.ts")).toBeTruthy();
});

test("renders native task plan status separately from activity and answer", async () => {
  const user = userEvent.setup();
  render(<App />);
  await user.type(screen.getByLabelText("发送消息"), "执行多步任务");
  await user.click(screen.getByRole("button", { name: "发送" }));
  act(() => {
    mocks.emit?.({
      type: "plan.updated",
      runId: "run_01J0WEB",
      occurredAt: "2026-08-09T12:00:00.000Z",
      steps: [
        { step: "任务：审计项目", status: "completed" },
        { step: "任务：运行验证", status: "inProgress" },
      ],
    });
  });

  expect(screen.getByRole("region", { name: "任务计划" })).toBeTruthy();
  expect(screen.getByText("任务：运行验证")).toBeTruthy();
});

test("reconciles the completed Codex turn when no live delta reaches the page", async () => {
  const user = userEvent.setup();
  mocks.readConversation.mockResolvedValue({
    ...nativeConversation,
    messages: [
      { role: "user", content: "第一轮问题" },
      { role: "assistant", content: "已从 Codex 历史同步回答。" },
    ],
  });
  render(<App />);

  await user.type(screen.getByLabelText("发送消息"), "第一轮问题");
  await user.click(screen.getByRole("button", { name: "发送" }));
  act(() => {
    mocks.emit?.({
      type: "run.completed",
      runId: "run_01J0WEB",
      occurredAt: "2026-08-07T04:00:01.000Z",
      status: "completed",
    });
  });

  await waitFor(() => {
    expect(screen.getByText("已从 Codex 历史同步回答。")).toBeTruthy();
  });
  expect(mocks.readConversation).toHaveBeenCalledWith(
    project.id,
    nativeConversation.id,
  );
});

test("retries a failed turn in the same native conversation", async () => {
  const user = userEvent.setup();
  mocks.startRun
    .mockResolvedValueOnce({
      runId: "run_01J0FAILED",
      conversationId: nativeConversation.id,
    })
    .mockResolvedValueOnce({
      runId: "run_01J0RETRY",
      conversationId: nativeConversation.id,
    });
  render(<App />);
  await user.type(screen.getByLabelText("发送消息"), "请重试这个任务");
  await user.click(screen.getByRole("button", { name: "发送" }));
  act(() => {
    mocks.emitters.get("run_01J0FAILED")?.({
      type: "run.completed",
      runId: "run_01J0FAILED",
      occurredAt: "2026-08-09T12:00:00.000Z",
      status: "failed",
    });
  });

  await user.click(screen.getByRole("button", { name: "重试" }));
  await waitFor(() => expect(mocks.startRun).toHaveBeenCalledTimes(2));
  expect(mocks.startRun).toHaveBeenLastCalledWith({
    projectId: project.id,
    conversationId: nativeConversation.id,
    request: "请重试这个任务",
  });
});

test("loads a Codex thread from the Gateway and resumes it without browser history", async () => {
  const user = userEvent.setup();
  mocks.listConversations.mockResolvedValue([nativeConversation]);
  mocks.readConversation.mockResolvedValue({
    ...nativeConversation,
    messages: [
      { role: "user", content: "第一轮问题" },
      { role: "assistant", content: "第一轮回答" },
    ],
  });
  render(<App />);

  const list = await screen.findByRole("navigation", {
    name: "EWS-runtime 对话",
  });
  await user.click(within(list).getByRole("button", { name: "研究计划" }));
  expect(mocks.readConversation).toHaveBeenCalledWith(
    project.id,
    nativeConversation.id,
  );
  expect(screen.getByText("第一轮回答")).toBeTruthy();

  await user.type(screen.getByLabelText("发送消息"), "第二轮问题");
  await user.click(screen.getByRole("button", { name: "发送" }));
  expect(mocks.startRun).toHaveBeenLastCalledWith({
    projectId: project.id,
    request: "第二轮问题",
    conversationId: nativeConversation.id,
  });
});

test("collapses and expands project conversations from the project control", async () => {
  const user = userEvent.setup();
  mocks.listConversations.mockResolvedValue([nativeConversation]);
  render(<App />);

  const projectToggle = await screen.findByRole("button", {
    name: "收起项目 EWS-runtime",
  });
  expect(projectToggle.getAttribute("aria-expanded")).toBe("true");
  expect(
    screen.getByRole("navigation", { name: "EWS-runtime 对话" }),
  ).toBeTruthy();

  await user.click(projectToggle);

  expect(projectToggle.getAttribute("aria-expanded")).toBe("false");
  expect(
    screen.queryByRole("navigation", { name: "EWS-runtime 对话" }),
  ).toBeNull();
  expect(
    screen.getByRole("button", { name: "展开项目 EWS-runtime" }),
  ).toBeTruthy();

  await user.click(projectToggle);

  expect(projectToggle.getAttribute("aria-expanded")).toBe("true");
  expect(
    screen.getByRole("navigation", { name: "EWS-runtime 对话" }),
  ).toBeTruthy();
  expect(
    within(screen.getByRole("navigation", { name: "EWS-runtime 对话" }))
      .getByRole("button", { name: "研究计划" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
});

test("toggles project conversations with the keyboard", async () => {
  const user = userEvent.setup();
  mocks.listConversations.mockResolvedValue([nativeConversation]);
  render(<App />);

  const projectToggle = await screen.findByRole("button", {
    name: "收起项目 EWS-runtime",
  });
  projectToggle.focus();
  await user.keyboard("{Enter}");

  expect(projectToggle.getAttribute("aria-expanded")).toBe("false");
  expect(
    screen.queryByRole("navigation", { name: "EWS-runtime 对话" }),
  ).toBeNull();
});

test("renames and archives the selected native Codex conversation", async () => {
  const user = userEvent.setup();
  mocks.listConversations.mockResolvedValue([nativeConversation]);
  render(<App />);

  const list = await screen.findByRole("navigation", {
    name: "EWS-runtime 对话",
  });
  await user.click(within(list).getByRole("button", { name: "研究计划" }));
  await user.click(screen.getByRole("button", { name: "更多操作" }));
  await user.click(screen.getByRole("menuitem", { name: "重命名" }));
  await user.clear(screen.getByLabelText("对话标题"));
  await user.type(screen.getByLabelText("对话标题"), "周五研究会");
  await user.keyboard("{Enter}");

  expect(mocks.renameConversation).toHaveBeenCalledWith(
    project.id,
    nativeConversation.id,
    "周五研究会",
  );
  await user.click(screen.getByRole("button", { name: "更多操作" }));
  await user.click(screen.getByRole("menuitem", { name: "归档对话" }));
  await user.click(screen.getByRole("menuitem", { name: "确认归档" }));
  expect(mocks.archiveConversation).toHaveBeenCalledWith(
    project.id,
    nativeConversation.id,
  );
});

test("reveals the account menu from the lower-left profile control", async () => {
  const user = userEvent.setup();
  render(<App />);

  expect(screen.queryByRole("menu")).toBeNull();
  await user.click(screen.getByRole("button", { name: /Jinyunfei/ }));

  expect(screen.getByRole("menu")).toBeTruthy();
  expect(screen.getByRole("menuitem", { name: "用量" })).toBeTruthy();
  expect(screen.getByRole("menuitem", { name: "设置" })).toBeTruthy();
});

test("uses only the typed desktop bridge for native project selection and menus", async () => {
  let commandListener: ((command: EwsDesktopCommand) => void) | undefined;
  const selectedProject = {
    id: "project_native",
    name: "Native project",
    cwd: "/workspace/native-project",
    expanded: true,
  };
  mocks.addProject.mockResolvedValue(selectedProject);
  mocks.loadProductState
    .mockResolvedValueOnce({
      projects: [project],
      selectedProjectId: project.id,
      selectedConversationIds: {},
      conversations: {},
    })
    .mockResolvedValueOnce({
      projects: [project, selectedProject],
      selectedProjectId: selectedProject.id,
      selectedConversationIds: {},
      conversations: {},
    });
  window.ewsDesktop = {
    platform: "darwin",
    selectProjectFolder: vi.fn(async () => selectedProject.cwd),
    openExternal: vi.fn(async () => true),
    notify: vi.fn(async () => true),
    onCommand: (listener) => {
      commandListener = listener;
      return vi.fn();
    },
    onDeepLink: () => vi.fn(),
  };
  const user = userEvent.setup();
  render(<App />);

  await user.click(screen.getByRole("button", { name: "添加本地项目文件夹" }));
  await waitFor(() => {
    expect(mocks.addProject).toHaveBeenCalledWith({ cwd: selectedProject.cwd });
  });
  act(() => commandListener?.("settings"));
  expect(screen.getByRole("dialog", { name: "EWS-runtime 设置" })).toBeTruthy();
});

test("shows independently verifiable runtime and Web diagnostics", async () => {
  const user = userEvent.setup();
  render(<App />);

  await user.click(screen.getByRole("button", { name: /Jinyunfei/ }));
  await user.click(screen.getByRole("menuitem", { name: "帮助与反馈" }));

  const dialog = screen.getByRole("dialog", { name: "EWS-runtime 设置" });
  expect(
    within(dialog).getByText("0123456789abcdef0123456789abcdef01234567"),
  ).toBeTruthy();
  expect(
    within(dialog).getByText(
      'app-server -c model_provider="ews_chat_bridge" --listen stdio://',
    ),
  ).toBeTruthy();
  expect(within(dialog).getByText("web@0123456789ab")).toBeTruthy();
  expect(within(dialog).getByText("Invalid product request")).toBeTruthy();
});

test("uses native Skill, permission, reasoning, and MCP project capabilities", async () => {
  mocks.getProjectCapabilities.mockResolvedValue({
    skills: [
      {
        name: "research-demo",
        description: "Research through the current Codex runtime.",
        enabled: true,
      },
    ],
    mcpServers: [
      {
        name: "docs",
        enabled: true,
        state: "ready",
        authStatus: "oAuth",
        toolCount: 2,
        resourceCount: 1,
      },
    ],
    permissionProfiles: [
      {
        id: ":workspace",
        description: "当前工作区读写",
        allowed: true,
      },
    ],
  });
  const user = userEvent.setup();
  render(<App />);

  await user.selectOptions(
    await screen.findByLabelText("选择 Skill"),
    "research-demo",
  );
  await user.click(screen.getByText("Jinyunfei"));
  await user.click(screen.getByRole("menuitem", { name: "设置" }));
  expect(screen.getByText("Sandbox / 权限配置")).toBeTruthy();
  expect(screen.getByText("Runtime 与 Gateway")).toBeTruthy();
  expect(screen.getByText("Git、Worktree 与终端")).toBeTruthy();
  expect(screen.getByText(/当前模型：HY3-Ioa/u)).toBeTruthy();
  expect(screen.getByText(/签名安装包与自动更新 · 尚未接入/u)).toBeTruthy();
  await user.selectOptions(screen.getByLabelText("推理强度"), "high");
  await user.selectOptions(screen.getByLabelText("权限配置"), ":workspace");
  await user.click(screen.getByRole("button", { name: "停用 MCP docs" }));
  await waitFor(() =>
    expect(mocks.setMcpServerEnabled).toHaveBeenCalledWith(
      project.id,
      "docs",
      false,
    ),
  );
  await user.click(screen.getByRole("button", { name: "关闭设置" }));

  await user.type(screen.getByLabelText("发送消息"), "使用项目能力");
  await user.click(screen.getByRole("button", { name: "发送" }));
  expect(mocks.startRun).toHaveBeenCalledWith({
    projectId: project.id,
    request: "使用项目能力",
    skillName: "research-demo",
    reasoningEffort: "high",
    permissionProfile: ":workspace",
  });
});

test("opens the right preview only after a conversational link is selected", async () => {
  const user = userEvent.setup();
  render(<App />);

  expect(screen.queryByLabelText("上下文预览")).toBeNull();
  await user.click(screen.getByRole("button", { name: "添加上下文" }));
  await user.type(
    screen.getByLabelText("链接地址"),
    "https://example.com/research",
  );
  await user.click(screen.getByRole("button", { name: "添加链接" }));
  await user.click(screen.getByRole("button", { name: "example.com" }));

  expect(screen.getByLabelText("上下文预览")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "example.com" })).toBeTruthy();
});

test("previews and explicitly sends a bounded local text attachment", async () => {
  const user = userEvent.setup();
  render(<App />);

  const file = new File(["# Local notes\nUse this evidence."], "notes.md", {
    type: "text/markdown",
  });
  await user.upload(screen.getByLabelText("添加文件"), file);

  expect(
    await screen.findByText("发送消息时，这些上下文会提交给当前模型。"),
  ).toBeTruthy();
  await user.click(screen.getByRole("button", { name: /notes\.md/u }));
  expect(screen.getByText(/Local notes\s+Use this evidence\./u)).toBeTruthy();

  await user.type(screen.getByLabelText("发送消息"), "总结材料");
  await user.click(screen.getByRole("button", { name: "发送" }));
  expect(mocks.startRun).toHaveBeenCalledWith({
    projectId: project.id,
    request: "总结材料",
    attachments: [
      {
        kind: "text",
        name: "notes.md",
        mimeType: "text/markdown",
        content: "# Local notes\nUse this evidence.",
      },
    ],
  });
});

test("forwards approval and interrupt controls to the active Codex run", async () => {
  const user = userEvent.setup();
  render(<App />);

  await user.type(screen.getByLabelText("发送消息"), "继续执行");
  await user.click(screen.getByRole("button", { name: "发送" }));
  act(() => {
    mocks.emit?.({
      type: "approval.requested",
      runId: "run_01J0WEB",
      occurredAt: "2026-08-07T04:00:00.000Z",
      approvalId: "approval_01J0WEB",
      message: "Allow the requested local action to continue?",
      operationType: "commandExecution",
      target: "当前项目工作区",
      risk: "可能执行本地命令并改变工作区状态",
      command: "EWS_API_KEY=[REDACTED] pnpm test",
      cwd: "/workspace/EWS-Codex",
    });
  });

  expect(screen.getByText("EWS_API_KEY=[REDACTED] pnpm test")).toBeTruthy();
  expect(screen.getByText(/工作目录：\/workspace\/EWS-Codex/u)).toBeTruthy();
  expect(screen.getByText(/请求时间：/u)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "批准" }));
  expect(mocks.approveRun).toHaveBeenCalledWith(
    "run_01J0WEB",
    "approval_01J0WEB",
    "accept",
  );
  act(() => {
    mocks.emit?.({
      type: "approval.resolved",
      runId: "run_01J0WEB",
      occurredAt: "2026-08-07T04:00:01.000Z",
      approvalId: "approval_01J0WEB",
      operationType: "commandExecution",
      target: "当前项目工作区",
      decision: "accept",
    });
  });
  expect(screen.getByRole("region", { name: "审批记录" })).toBeTruthy();
  expect(screen.getByText("已允许一次")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "停止生成" }));
  expect(mocks.interruptRun).toHaveBeenCalledWith("run_01J0WEB");
});

test("keeps a background stream out of a quickly selected conversation", async () => {
  const user = userEvent.setup();
  const second = {
    ...nativeConversation,
    id: "conversation_BBBBBBBBBBBBBBBBBBBB",
    title: "第二个对话",
  };
  mocks.listConversations.mockResolvedValue([nativeConversation, second]);
  mocks.readConversation.mockImplementation(
    async (_projectId, conversationId) => ({
      ...(conversationId === second.id ? second : nativeConversation),
      messages:
        conversationId === second.id
          ? [{ role: "assistant", content: "第二个对话的原有内容" }]
          : [],
    }),
  );
  render(<App />);

  await user.type(screen.getByLabelText("发送消息"), "后台运行的问题");
  await user.click(screen.getByRole("button", { name: "发送" }));
  const navigation = await screen.findByRole("navigation", {
    name: "EWS-runtime 对话",
  });
  await user.click(
    within(navigation).getByRole("button", { name: "第二个对话" }),
  );
  act(() => {
    mocks.emit?.({
      type: "assistant.delta",
      runId: "run_01J0WEB",
      occurredAt: "2026-08-07T04:00:00.000Z",
      delta: "这属于第一个对话",
    });
  });

  expect(screen.getByText("第二个对话的原有内容")).toBeTruthy();
  expect(screen.queryByText("这属于第一个对话")).toBeNull();
});

test("runs two conversations concurrently and isolates both live streams", async () => {
  const user = userEvent.setup();
  const second = {
    ...nativeConversation,
    id: "conversation_BBBBBBBBBBBBBBBBBBBB",
    title: "第二个对话",
  };
  mocks.listConversations.mockResolvedValue([nativeConversation, second]);
  mocks.readConversation.mockImplementation(
    async (_projectId, conversationId) => ({
      ...(conversationId === second.id ? second : nativeConversation),
      messages: [],
    }),
  );
  mocks.startRun.mockImplementation(async ({ conversationId }) => ({
    runId: conversationId === second.id ? "run_01J0SECOND" : "run_01J0FIRST",
    conversationId,
  }));
  render(<App />);

  const navigation = await screen.findByRole("navigation", {
    name: "EWS-runtime 对话",
  });
  await user.click(
    within(navigation).getByRole("button", { name: "研究计划" }),
  );
  await user.type(screen.getByLabelText("发送消息"), "第一个后台任务");
  await user.click(screen.getByRole("button", { name: "发送" }));

  await user.click(
    within(navigation).getByRole("button", { name: "第二个对话" }),
  );
  await user.type(screen.getByLabelText("发送消息"), "第二个并发任务");
  await user.click(screen.getByRole("button", { name: "发送" }));

  expect(mocks.startRun).toHaveBeenCalledTimes(2);
  act(() => {
    mocks.emitters.get("run_01J0FIRST")?.({
      type: "assistant.delta",
      runId: "run_01J0FIRST",
      occurredAt: "2026-08-09T12:00:00.000Z",
      delta: "第一个任务的回答",
    });
    mocks.emitters.get("run_01J0SECOND")?.({
      type: "assistant.delta",
      runId: "run_01J0SECOND",
      occurredAt: "2026-08-09T12:00:01.000Z",
      delta: "第二个任务的回答",
    });
  });

  expect(screen.queryByText("第一个任务的回答")).toBeNull();
  expect(screen.getByText("第二个任务的回答")).toBeTruthy();
});

test("persists project and conversation drag ordering", async () => {
  const secondProject = {
    id: "project_research",
    name: "研究资料",
    cwd: "/workspace/research",
    expanded: true,
  };
  const secondConversation = {
    ...nativeConversation,
    id: "conversation_CCCCCCCCCCCCCCCCCCCC",
    title: "另一个对话",
  };
  mocks.loadProductState.mockResolvedValue({
    projects: [project, secondProject],
    selectedProjectId: project.id,
    selectedConversationIds: {},
    conversations: {},
  });
  mocks.listConversations.mockImplementation(async (projectId) =>
    projectId === project.id ? [nativeConversation, secondConversation] : [],
  );
  render(<App />);

  const firstProject = await screen.findByTitle(project.cwd);
  const targetProject = screen.getByTitle(secondProject.cwd);
  fireEvent.dragStart(targetProject.closest(".project-group")!);
  fireEvent.dragOver(firstProject.closest(".project-group")!);
  fireEvent.drop(firstProject.closest(".project-group")!);
  expect(mocks.reorderProjects).toHaveBeenCalledWith([
    secondProject.id,
    project.id,
  ]);

  const navigation = screen.getByRole("navigation", {
    name: "EWS-runtime 对话",
  });
  const firstThread = within(navigation)
    .getByRole("button", { name: "研究计划" })
    .closest(".conversation-row")!;
  const targetThread = within(navigation)
    .getByRole("button", { name: "另一个对话" })
    .closest(".conversation-row")!;
  fireEvent.dragStart(targetThread);
  fireEvent.dragOver(firstThread);
  fireEvent.drop(firstThread);
  await waitFor(() => {
    expect(mocks.organizeConversation).toHaveBeenCalledWith(
      project.id,
      secondConversation.id,
      { pinned: false, order: 0 },
    );
  });
});

test("adds, renames, collapses, and safely removes a local project", async () => {
  const user = userEvent.setup();
  const secondProject = {
    id: "project_research",
    name: "research",
    cwd: "/workspace/research",
    expanded: true,
  };
  const initialState = {
    projects: [project],
    selectedProjectId: project.id,
    selectedConversationIds: {},
    conversations: {},
  };
  const addedState = {
    ...initialState,
    projects: [project, secondProject],
    selectedProjectId: secondProject.id,
  };
  mocks.loadProductState
    .mockResolvedValueOnce(initialState)
    .mockResolvedValueOnce(addedState)
    .mockResolvedValueOnce({
      ...addedState,
      projects: [project, { ...secondProject, name: "研究资料" }],
    })
    .mockResolvedValueOnce(initialState);
  mocks.addProject.mockResolvedValue(secondProject);
  render(<App />);

  await user.click(
    await screen.findByRole("button", { name: "添加本地项目文件夹" }),
  );
  await user.type(screen.getByLabelText("本地文件夹路径"), secondProject.cwd);
  await user.click(screen.getByRole("button", { name: "添加" }));
  expect(mocks.addProject).toHaveBeenCalledWith({ cwd: secondProject.cwd });

  await user.click(
    await screen.findByRole("button", {
      name: "项目 research 更多操作",
    }),
  );
  const prompt = vi.spyOn(window, "prompt").mockReturnValue("研究资料");
  await user.click(screen.getByRole("menuitem", { name: "重命名" }));
  expect(mocks.updateProject).toHaveBeenCalledWith(secondProject.id, {
    name: "研究资料",
  });
  prompt.mockRestore();

  await user.click(
    await screen.findByRole("button", { name: "收起项目 EWS-runtime" }),
  );
  expect(mocks.updateProject).toHaveBeenCalledWith(project.id, {
    expanded: false,
  });

  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  await user.click(
    screen.getByRole("button", { name: "项目 研究资料 更多操作" }),
  );
  await user.click(screen.getByRole("menuitem", { name: "从侧栏移除" }));
  expect(mocks.removeProject).toHaveBeenCalledWith(secondProject.id);
  confirm.mockRestore();
});

test("removes the final project and enters an empty project state", async () => {
  const user = userEvent.setup();
  mocks.loadProductState
    .mockResolvedValueOnce({
      projects: [project],
      selectedProjectId: project.id,
      selectedConversationIds: {},
      conversations: {},
    })
    .mockResolvedValueOnce({
      projects: [],
      selectedProjectId: "",
      selectedConversationIds: {},
      conversations: {},
    });
  render(<App />);

  await user.click(
    await screen.findByRole("button", {
      name: "项目 EWS-runtime 更多操作",
    }),
  );
  const remove = screen.getByRole("menuitem", {
    name: "从侧栏移除",
  }) as HTMLButtonElement;

  expect(remove.disabled).toBe(false);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  await user.click(remove);
  expect(mocks.removeProject).toHaveBeenCalledWith(project.id);
  expect(await screen.findByText("尚未添加项目")).toBeTruthy();
  expect(mocks.listConversations).not.toHaveBeenCalledWith("");
  expect(mocks.getProjectCapabilities).not.toHaveBeenCalledWith("");
  confirm.mockRestore();
});

test("pins and permanently deletes a Codex conversation from its sidebar menu", async () => {
  const user = userEvent.setup();
  mocks.listConversations.mockResolvedValue([nativeConversation]);
  render(<App />);

  await user.click(
    await screen.findByRole("button", {
      name: "对话 研究计划 更多操作",
    }),
  );
  await user.click(screen.getByRole("menuitem", { name: "置顶" }));
  expect(mocks.organizeConversation).toHaveBeenCalledWith(
    project.id,
    nativeConversation.id,
    { pinned: true, order: 0 },
  );

  await user.click(
    screen.getByRole("button", { name: "对话 研究计划 更多操作" }),
  );
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  await user.click(screen.getByRole("menuitem", { name: "删除" }));
  expect(mocks.deleteConversation).toHaveBeenCalledWith(
    project.id,
    nativeConversation.id,
  );
  confirm.mockRestore();
});

test("uses Enter to send and Shift+Enter to insert a new line", async () => {
  const user = userEvent.setup();
  render(<App />);
  const composer = screen.getByLabelText("发送消息");
  await user.click(composer);
  await user.keyboard("第一行{Shift>}{Enter}{/Shift}第二行");
  expect(mocks.startRun).not.toHaveBeenCalled();
  await user.keyboard("{Enter}");
  expect(mocks.startRun).toHaveBeenCalledWith({
    projectId: project.id,
    request: "第一行\n第二行",
  });
});

test("supports global shortcuts for new chat, settings, and workspace", async () => {
  const user = userEvent.setup();
  mocks.listConversations.mockResolvedValue([nativeConversation]);
  render(<App />);
  const navigation = await screen.findByRole("navigation", {
    name: "EWS-runtime 对话",
  });
  await user.click(
    within(navigation).getByRole("button", { name: "研究计划" }),
  );

  await user.keyboard("{Control>}n{/Control}");
  expect(screen.getByRole("heading", { name: "新的对话" })).toBeTruthy();
  await user.keyboard("{Control>},{/Control}");
  expect(screen.getByRole("dialog", { name: "EWS-runtime 设置" })).toBeTruthy();
  await user.keyboard("{Escape}");
  await user.keyboard("{Control>}{Shift>}e{/Shift}{/Control}");
  expect(
    screen.getByRole("complementary", { name: "项目文件与变更" }),
  ).toBeTruthy();
});

test("reconnects to an active Codex run after a browser refresh", async () => {
  const runningConversation = {
    ...nativeConversation,
    status: "running" as const,
    activeRunId: "run_01J0ACTIVE",
  };
  mocks.loadProductState.mockResolvedValue({
    projects: [project],
    selectedProjectId: project.id,
    selectedConversationIds: { [project.id]: runningConversation.id },
    conversations: {},
  });
  mocks.listConversations.mockResolvedValue([runningConversation]);
  mocks.readConversation.mockResolvedValue({
    ...runningConversation,
    messages: [{ role: "user", content: "继续后台任务" }],
  });
  render(<App />);

  await waitFor(() => {
    expect(mocks.streamRunEvents).toHaveBeenCalledWith(
      "run_01J0ACTIVE",
      expect.any(Function),
      expect.any(Function),
    );
  });
  expect(screen.getByText(/正在回答 · HY3-Ioa/)).toBeTruthy();
});

test("opens and closes the independent project workspace pane", async () => {
  const user = userEvent.setup();
  render(<App />);

  await user.click(
    await screen.findByRole("button", { name: "打开项目工作区" }),
  );
  expect(
    screen.getByRole("complementary", { name: "项目文件与变更" }),
  ).toBeTruthy();
  expect(mocks.listWorkspaceDirectory).toHaveBeenCalledWith(project.id, "");

  await user.click(screen.getByRole("button", { name: "关闭工作区" }));
  expect(
    screen.queryByRole("complementary", { name: "项目文件与变更" }),
  ).toBeNull();
});
