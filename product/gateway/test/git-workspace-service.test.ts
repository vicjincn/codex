import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";

import { GitWorkspaceService } from "../src/git-workspace-service.js";
import { ProductStateStore } from "../src/product-state-store.js";

const execFileAsync = promisify(execFile);

test("reports staged, unstaged, and untracked changes for a project", async () => {
  const root = await mkdtemp(join(tmpdir(), "ews-git-workspace-"));
  const projectRoot = join(root, "project");
  await mkdir(projectRoot, { recursive: true });
  await writeFile(join(projectRoot, "tracked.txt"), "initial\n", "utf8");
  await git(projectRoot, "init", "-b", "main");
  await git(projectRoot, "config", "user.email", "ews@example.test");
  await git(projectRoot, "config", "user.name", "EWS Test");
  await git(projectRoot, "add", "tracked.txt");
  await git(projectRoot, "commit", "-m", "initial");
  await writeFile(join(projectRoot, "tracked.txt"), "staged\n", "utf8");
  await git(projectRoot, "add", "tracked.txt");
  await writeFile(join(projectRoot, "tracked.txt"), "working\n", "utf8");
  await writeFile(join(projectRoot, "new.txt"), "new\n", "utf8");
  const store = await ProductStateStore.open({
    stateFile: join(root, "state.json"),
    defaultProject: { cwd: projectRoot, name: "Workspace" },
    createProjectId: () => "project_workspace",
  });
  const gitWorkspace = new GitWorkspaceService(store);

  try {
    assert.deepEqual(await gitWorkspace.status("project_workspace"), {
      isGitRepository: true,
      root: await realpath(projectRoot),
      branch: "main",
      changes: [
        {
          path: "new.txt",
          operation: "untracked",
          staged: false,
          unstaged: true,
        },
        {
          path: "tracked.txt",
          operation: "modified",
          staged: true,
          unstaged: true,
        },
      ],
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("returns a bounded unified diff for one changed project file", async () => {
  const root = await mkdtemp(join(tmpdir(), "ews-git-diff-"));
  const projectRoot = join(root, "project");
  await mkdir(projectRoot, { recursive: true });
  await writeFile(join(projectRoot, "tracked.txt"), "initial\n", "utf8");
  await writeFile(
    join(projectRoot, ".gitattributes"),
    "*.txt diff=ews-test\n",
    "utf8",
  );
  await git(projectRoot, "init", "-b", "main");
  await git(projectRoot, "config", "user.email", "ews@example.test");
  await git(projectRoot, "config", "user.name", "EWS Test");
  await git(projectRoot, "config", "diff.ews-test.textconv", "false");
  await git(projectRoot, "add", "tracked.txt", ".gitattributes");
  await git(projectRoot, "commit", "-m", "initial");
  await writeFile(join(projectRoot, "tracked.txt"), "changed\n", "utf8");
  const store = await ProductStateStore.open({
    stateFile: join(root, "state.json"),
    defaultProject: { cwd: projectRoot, name: "Workspace" },
    createProjectId: () => "project_workspace",
  });
  const gitWorkspace = new GitWorkspaceService(store);

  try {
    const diff = await gitWorkspace.diff(
      "project_workspace",
      "tracked.txt",
      "unstaged",
    );
    assert.equal(diff.path, "tracked.txt");
    assert.equal(diff.view, "unstaged");
    assert.equal(diff.addedLineCount, 1);
    assert.equal(diff.removedLineCount, 1);
    assert.match(diff.patch, /-initial\n\+changed/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("limits Git status to a project cwd inside a larger repository", async () => {
  const root = await mkdtemp(join(tmpdir(), "ews-git-subproject-"));
  const projectRoot = join(root, "packages", "workbench");
  await mkdir(projectRoot, { recursive: true });
  await Promise.all([
    writeFile(join(projectRoot, "inside.txt"), "initial\n", "utf8"),
    writeFile(join(root, "outside.txt"), "initial\n", "utf8"),
  ]);
  await git(root, "init", "-b", "main");
  await git(root, "config", "user.email", "ews@example.test");
  await git(root, "config", "user.name", "EWS Test");
  await git(root, "add", ".");
  await git(root, "commit", "-m", "initial");
  await Promise.all([
    writeFile(join(projectRoot, "inside.txt"), "changed\n", "utf8"),
    writeFile(join(root, "outside.txt"), "changed\n", "utf8"),
  ]);
  const store = await ProductStateStore.open({
    stateFile: join(root, ".ews-state.json"),
    defaultProject: { cwd: projectRoot, name: "Workbench" },
    createProjectId: () => "project_workbench",
  });
  const gitWorkspace = new GitWorkspaceService(store);

  try {
    assert.deepEqual((await gitWorkspace.status("project_workbench")).changes, [
      {
        path: "inside.txt",
        operation: "modified",
        staged: false,
        unstaged: true,
      },
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("stages, commits, switches branches, and creates a bounded worktree", async () => {
  const root = await mkdtemp(join(tmpdir(), "ews-git-actions-"));
  const projectRoot = join(root, "project");
  await mkdir(projectRoot, { recursive: true });
  await writeFile(join(projectRoot, "tracked.txt"), "initial\n", "utf8");
  await git(projectRoot, "init", "-b", "main");
  await git(projectRoot, "config", "user.email", "ews@example.test");
  await git(projectRoot, "config", "user.name", "EWS Test");
  await git(projectRoot, "add", "tracked.txt");
  await git(projectRoot, "commit", "-m", "initial");
  const remote = join(root, "remote.git");
  await git(root, "init", "--bare", remote);
  await git(projectRoot, "remote", "add", "origin", remote);
  await git(projectRoot, "push", "--set-upstream", "origin", "main");
  await writeFile(join(projectRoot, "tracked.txt"), "changed\n", "utf8");
  const store = await ProductStateStore.open({
    stateFile: join(root, "state.json"),
    defaultProject: { cwd: projectRoot, name: "Workspace" },
    createProjectId: () => "project_workspace",
  });
  const gitWorkspace = new GitWorkspaceService(store);

  try {
    assert.deepEqual(
      await gitWorkspace.stage("project_workspace", ["tracked.txt"]),
      { summary: "已暂存 1 个文件" },
    );
    assert.deepEqual(
      await gitWorkspace.commit("project_workspace", "Update tracked file"),
      { summary: "提交已创建", commit: await gitHead(projectRoot) },
    );
    assert.deepEqual(await gitWorkspace.push("project_workspace"), {
      summary: "已推送到 origin/main",
    });
    assert.deepEqual(
      await gitWorkspace.switchBranch(
        "project_workspace",
        "feature/settings",
        true,
      ),
      { summary: "已创建并切换到 feature/settings" },
    );
    const worktree = await gitWorkspace.createWorktree(
      "project_workspace",
      "feature/worktree",
      true,
    );
    assert.equal(worktree.branch, "feature/worktree");
    assert.match(worktree.path, /project-worktrees\/feature--worktree$/u);
    const details = await gitWorkspace.details("project_workspace");
    assert.equal(details.branches.includes("feature/settings"), true);
    assert.equal(details.branches.includes("feature/worktree"), true);
    assert.equal(
      details.worktrees.some(({ branch }) => branch === "feature/worktree"),
      true,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

async function git(cwd: string, ...args: string[]): Promise<void> {
  await execFileAsync("git", args, { cwd });
}

async function gitHead(cwd: string): Promise<string> {
  return (
    await execFileAsync("git", ["rev-parse", "--short=12", "HEAD"], { cwd })
  ).stdout.trim();
}
