import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { WorkspacePane } from "./WorkspacePane.js";

const mocks = vi.hoisted(() => ({
  commitGit: vi.fn(),
  createGitWorktree: vi.fn(),
  getGitDiff: vi.fn(),
  getGitDetails: vi.fn(),
  getGitStatus: vi.fn(),
  listWorkspaceArtifacts: vi.fn(),
  listWorkspaceDirectory: vi.fn(),
  pushGit: vi.fn(),
  readWorkspaceFile: vi.fn(),
  stageGitFiles: vi.fn(),
  switchGitBranch: vi.fn(),
  workspaceArtifactUrl: vi.fn(),
  writeWorkspaceFile: vi.fn(),
}));

vi.mock("./api.js", () => ({
  commitGit: mocks.commitGit,
  createGitWorktree: mocks.createGitWorktree,
  getGitDiff: mocks.getGitDiff,
  getGitDetails: mocks.getGitDetails,
  getGitStatus: mocks.getGitStatus,
  listWorkspaceArtifacts: mocks.listWorkspaceArtifacts,
  listWorkspaceDirectory: mocks.listWorkspaceDirectory,
  pushGit: mocks.pushGit,
  readWorkspaceFile: mocks.readWorkspaceFile,
  stageGitFiles: mocks.stageGitFiles,
  switchGitBranch: mocks.switchGitBranch,
  workspaceArtifactUrl: mocks.workspaceArtifactUrl,
  writeWorkspaceFile: mocks.writeWorkspaceFile,
}));

let storage: Map<string, string>;

beforeEach(() => {
  vi.clearAllMocks();
  storage = new Map();
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    },
  });
  mocks.listWorkspaceDirectory.mockResolvedValue({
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
  });
  mocks.listWorkspaceArtifacts.mockResolvedValue([
    {
      path: "reports/summary.md",
      kind: "document",
      mimeType: "text/markdown",
      editable: true,
      size: 120,
      modifiedAt: "2026-08-09T12:00:00.000Z",
    },
    {
      path: "reports/chart.png",
      kind: "image",
      mimeType: "image/png",
      editable: false,
      size: 2_048,
      modifiedAt: "2026-08-09T12:00:00.000Z",
    },
  ]);
  mocks.workspaceArtifactUrl.mockImplementation(
    (projectId, path) => `/api/projects/${projectId}/artifact?path=${path}`,
  );
  mocks.readWorkspaceFile.mockResolvedValue({
    path: "README.md",
    content: "# Before\n",
    language: "markdown",
    version: "a".repeat(64),
  });
  mocks.writeWorkspaceFile.mockResolvedValue({
    path: "README.md",
    content: "# After\n",
    language: "markdown",
    version: "b".repeat(64),
  });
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
  mocks.stageGitFiles.mockResolvedValue({ summary: "已暂存 1 个文件" });
  mocks.pushGit.mockResolvedValue({ summary: "已推送到 origin/main" });
  mocks.commitGit.mockResolvedValue({
    summary: "提交已创建",
    commit: "0123456789ab",
  });
  mocks.switchGitBranch.mockResolvedValue({ summary: "已切换分支" });
});

afterEach(cleanup);

test("browses, edits, and saves a project file in the independent pane", async () => {
  const user = userEvent.setup();
  render(
    <WorkspacePane
      project={{
        id: "project_repository",
        name: "EWS-runtime",
        cwd: "/workspace/EWS-Codex",
        expanded: true,
      }}
      onClose={vi.fn()}
    />,
  );

  expect(
    await screen.findByRole("button", { name: "打开文件 README.md" }),
  ).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "打开文件 README.md" }));
  const editor = await screen.findByRole("textbox", { name: "编辑 README.md" });
  await user.clear(editor);
  await user.type(editor, "# After");
  await user.click(screen.getByRole("button", { name: "保存 README.md" }));

  await waitFor(() => {
    expect(mocks.writeWorkspaceFile).toHaveBeenCalledWith(
      "project_repository",
      {
        path: "README.md",
        content: "# After",
        expectedVersion: "a".repeat(64),
      },
    );
  });
  expect(screen.getByText("已保存")).toBeTruthy();
});

test("reviews the selected project Git changes and unified diff", async () => {
  const user = userEvent.setup();
  mocks.getGitStatus.mockResolvedValue({
    isGitRepository: true,
    root: "/workspace/EWS-Codex",
    branch: "feature/workbench",
    changes: [
      {
        path: "src/App.tsx",
        operation: "modified",
        staged: true,
        unstaged: true,
      },
    ],
  });
  mocks.getGitDetails.mockResolvedValue({
    branches: ["feature/workbench", "main"],
    upstream: { name: "origin/feature/workbench", ahead: 1, behind: 0 },
    worktrees: [
      {
        path: "/workspace/EWS-Codex",
        branch: "feature/workbench",
        current: true,
      },
    ],
  });
  mocks.getGitDiff.mockResolvedValue({
    path: "src/App.tsx",
    view: "unstaged",
    patch: "@@ -1 +1 @@\n-before\n+after\n",
    addedLineCount: 1,
    removedLineCount: 1,
  });
  render(
    <WorkspacePane
      project={{
        id: "project_repository",
        name: "EWS-runtime",
        cwd: "/workspace/EWS-Codex",
        expanded: true,
      }}
      onClose={vi.fn()}
    />,
  );

  await user.click(screen.getByRole("tab", { name: "Changes" }));
  expect(await screen.findByText("feature/workbench")).toBeTruthy();
  expect(screen.getByText("/workspace/EWS-Codex")).toBeTruthy();
  expect(screen.getByText("1 个文件")).toBeTruthy();
  expect(screen.getByText("已暂存 1")).toBeTruthy();
  expect(screen.getByText("未暂存 1")).toBeTruthy();
  expect(screen.getByText("未跟踪 0")).toBeTruthy();
  expect(await screen.findByText("+after")).toBeTruthy();
  expect(mocks.getGitDiff).toHaveBeenCalledWith(
    "project_repository",
    "src/App.tsx",
    "unstaged",
  );

  vi.spyOn(window, "confirm").mockReturnValue(true);
  await user.click(screen.getByText("Git 操作"));
  await user.click(screen.getByRole("button", { name: "暂存当前文件" }));
  await waitFor(() => {
    expect(mocks.stageGitFiles).toHaveBeenCalledWith("project_repository", [
      "src/App.tsx",
    ]);
  });
  expect(
    (await screen.findByRole("region", { name: "Git 操作输出" })).textContent,
  ).toContain("已暂存 1 个文件");

  await user.type(screen.getByLabelText("提交说明"), "review workbench");
  await user.click(screen.getByRole("button", { name: "提交" }));
  expect(screen.getByRole("region", { name: "提交前审阅" })).toBeTruthy();
  await waitFor(() => {
    expect(mocks.getGitDiff).toHaveBeenCalledWith(
      "project_repository",
      "src/App.tsx",
      "staged",
    );
  });
  expect(mocks.commitGit).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "确认提交" }));
  await waitFor(() => {
    expect(mocks.commitGit).toHaveBeenCalledWith(
      "project_repository",
      "review workbench",
    );
  });

  await user.click(screen.getByRole("button", { name: "推送当前分支" }));
  await waitFor(() => {
    expect(mocks.pushGit).toHaveBeenCalledWith("project_repository");
  });
});

test("discovers editable reports and previews image artifacts", async () => {
  const user = userEvent.setup();
  render(
    <WorkspacePane
      project={{
        id: "project_repository",
        name: "EWS-runtime",
        cwd: "/workspace/EWS-Codex",
        expanded: true,
      }}
      onClose={vi.fn()}
    />,
  );

  await user.click(screen.getByRole("tab", { name: "工件" }));
  expect(
    await screen.findByRole("button", { name: "预览工件 reports/summary.md" }),
  ).toBeTruthy();
  await user.click(
    screen.getByRole("button", { name: "预览工件 reports/chart.png" }),
  );
  const image = screen.getByRole("img", { name: "reports/chart.png" });
  expect(image.getAttribute("src")).toBe(
    "/api/projects/project_repository/artifact?path=reports/chart.png",
  );
});

test("resizes the pane with an accessible keyboard separator", async () => {
  const user = userEvent.setup();
  render(
    <WorkspacePane
      project={{
        id: "project_repository",
        name: "EWS-runtime",
        cwd: "/workspace/EWS-Codex",
        expanded: true,
      }}
      onClose={vi.fn()}
    />,
  );

  const pane = screen.getByRole("complementary", {
    name: "项目文件与变更",
  });
  const separator = screen.getByRole("separator", {
    name: "调整工作区宽度",
  });
  await user.click(separator);
  await user.keyboard("{ArrowLeft}");

  expect(pane.style.width).toBe("592px");
  expect(storage.get("ews.workspacePaneWidth")).toBe("592");
});

test("keeps an older file response out of a newly selected editor", async () => {
  const user = userEvent.setup();
  mocks.listWorkspaceDirectory.mockResolvedValue({
    path: "",
    entries: ["first.md", "second.md"].map((name) => ({
      name,
      path: name,
      kind: "file",
      editable: true,
    })),
  });
  let resolveFirst!: (file: unknown) => void;
  let resolveSecond!: (file: unknown) => void;
  const first = new Promise((resolve) => {
    resolveFirst = resolve;
  });
  const second = new Promise((resolve) => {
    resolveSecond = resolve;
  });
  mocks.readWorkspaceFile.mockImplementation(
    async (_projectId: string, path: string) =>
      await (path === "first.md" ? first : second),
  );
  render(
    <WorkspacePane
      project={{
        id: "project_repository",
        name: "EWS-runtime",
        cwd: "/workspace/EWS-Codex",
        expanded: true,
      }}
      onClose={vi.fn()}
    />,
  );

  await user.click(
    await screen.findByRole("button", { name: "打开文件 first.md" }),
  );
  await user.click(screen.getByRole("button", { name: "打开文件 second.md" }));
  await act(async () => {
    resolveSecond({
      path: "second.md",
      content: "second",
      language: "markdown",
      version: "b".repeat(64),
    });
  });
  expect(
    await screen.findByRole("textbox", { name: "编辑 second.md" }),
  ).toBeTruthy();
  await act(async () => {
    resolveFirst({
      path: "first.md",
      content: "first",
      language: "markdown",
      version: "a".repeat(64),
    });
  });
  expect(screen.queryByRole("textbox", { name: "编辑 first.md" })).toBeNull();
  expect(screen.getByRole("textbox", { name: "编辑 second.md" })).toBeTruthy();
});

test("keeps an older diff response out of a newly selected change", async () => {
  const user = userEvent.setup();
  mocks.getGitStatus.mockResolvedValue({
    isGitRepository: true,
    root: "/workspace/EWS-Codex",
    branch: "main",
    changes: ["first.ts", "second.ts"].map((path) => ({
      path,
      operation: "modified",
      staged: false,
      unstaged: true,
    })),
  });
  let resolveFirst!: (diff: unknown) => void;
  let resolveSecond!: (diff: unknown) => void;
  const first = new Promise((resolve) => {
    resolveFirst = resolve;
  });
  const second = new Promise((resolve) => {
    resolveSecond = resolve;
  });
  mocks.getGitDiff.mockImplementation(
    async (_projectId: string, path: string) =>
      await (path === "first.ts" ? first : second),
  );
  render(
    <WorkspacePane
      project={{
        id: "project_repository",
        name: "EWS-runtime",
        cwd: "/workspace/EWS-Codex",
        expanded: true,
      }}
      onClose={vi.fn()}
    />,
  );
  await user.click(screen.getByRole("tab", { name: "Changes" }));
  await user.click(
    await screen.findByRole("button", { name: "查看变更 second.ts" }),
  );
  await act(async () => {
    resolveSecond({
      path: "second.ts",
      view: "unstaged",
      patch: "+second\n",
      addedLineCount: 1,
      removedLineCount: 0,
    });
  });
  expect(await screen.findByText("+second")).toBeTruthy();
  await act(async () => {
    resolveFirst({
      path: "first.ts",
      view: "unstaged",
      patch: "+first\n",
      addedLineCount: 1,
      removedLineCount: 0,
    });
  });
  expect(screen.queryByText("+first")).toBeNull();
  expect(screen.getByText("+second")).toBeTruthy();
});
