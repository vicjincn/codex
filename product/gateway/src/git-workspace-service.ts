import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  normalize,
  relative,
  resolve,
  sep,
} from "node:path";
import { promisify } from "node:util";

import type { ProductStateStore } from "./product-state-store.js";

const execFileAsync = promisify(execFile);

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

const MAX_DIFF_BYTES = 2 * 1024 * 1024;

export class GitWorkspaceService {
  constructor(private readonly projects: ProductStateStore) {}

  async status(projectId: string): Promise<GitWorkspaceStatus> {
    const cwd = this.projects.project(projectId).cwd;
    if (!(await isGitRepository(cwd))) {
      return { isGitRepository: false, root: null, branch: null, changes: [] };
    }
    const [root, branch, prefix, status] = await Promise.all([
      repositoryTopLevel(cwd),
      gitOutput(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]).then(
        (result) => (result.ok ? result.stdout.trim() || null : null),
      ),
      gitOutput(cwd, ["rev-parse", "--show-prefix"]).then((result) =>
        result.ok ? result.stdout.trim() : "",
      ),
      gitOutput(cwd, [
        "status",
        "--porcelain=v1",
        "-z",
        "--untracked-files=all",
        "--",
        ".",
      ]),
    ]);
    if (!status.ok) {
      throw new Error("Unable to read Git workspace status");
    }
    return {
      isGitRepository: true,
      root,
      branch,
      changes: scopeChanges(parseStatus(status.stdout), prefix),
    };
  }

  async diff(
    projectId: string,
    path: string,
    view: "staged" | "unstaged",
  ): Promise<GitWorkspaceDiff> {
    const cwd = this.projects.project(projectId).cwd;
    const relativePath = requireProjectRelativePath(cwd, path);
    if (!(await isGitRepository(cwd))) {
      throw new Error("This project is not a Git repository");
    }
    const args = [
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--no-color",
      "--unified=40",
    ];
    if (view === "staged") {
      args.push("--cached");
    }
    args.push("--", relativePath);
    const result = await gitOutput(cwd, args);
    if (!result.ok) {
      throw new Error("Unable to read Git diff");
    }
    if (Buffer.byteLength(result.stdout) > MAX_DIFF_BYTES) {
      throw new Error("Git diff is too large to display");
    }
    const lines = result.stdout.split("\n");
    return {
      path: relativePath.split(sep).join("/"),
      view,
      patch: result.stdout,
      addedLineCount: lines.filter(
        (line) => line.startsWith("+") && !line.startsWith("+++"),
      ).length,
      removedLineCount: lines.filter(
        (line) => line.startsWith("-") && !line.startsWith("---"),
      ).length,
    };
  }

  async stage(projectId: string, paths: string[]): Promise<GitOperationResult> {
    const cwd = this.projects.project(projectId).cwd;
    await requireGitRepository(cwd);
    if (paths.length === 0 || paths.length > 100) {
      throw new Error("Select between 1 and 100 changed files to stage");
    }
    const normalized = paths.map((path) =>
      requireProjectRelativePath(cwd, path),
    );
    if (new Set(normalized).size !== normalized.length) {
      throw new Error("Git stage paths must be unique");
    }
    const changed = new Set(
      (await this.status(projectId)).changes.map(({ path }) => path),
    );
    if (normalized.some((path) => !changed.has(path.split(sep).join("/")))) {
      throw new Error(
        "Git stage paths must come from the current project status",
      );
    }
    const result = await gitOutput(cwd, ["add", "--", ...normalized]);
    if (!result.ok) {
      throw new Error("Unable to stage the selected files");
    }
    return { summary: `已暂存 ${normalized.length} 个文件` };
  }

  async commit(
    projectId: string,
    message: string,
  ): Promise<GitOperationResult> {
    const cwd = this.projects.project(projectId).cwd;
    await requireGitRepository(cwd);
    const normalizedMessage = message.trim();
    if (
      normalizedMessage.length === 0 ||
      normalizedMessage.length > 200 ||
      /[\u0000-\u001f\u007f]/u.test(normalizedMessage)
    ) {
      throw new Error("Commit message must be a single bounded line");
    }
    const prefix = await repositoryPrefix(cwd);
    const staged = await gitOutput(cwd, [
      "diff",
      "--cached",
      "--name-only",
      "-z",
    ]);
    if (!staged.ok) {
      throw new Error("Unable to inspect staged changes");
    }
    const stagedPaths = staged.stdout.split("\0").filter(Boolean);
    if (stagedPaths.length === 0) {
      throw new Error("There are no staged changes to commit");
    }
    const normalizedPrefix =
      prefix && !prefix.endsWith("/") ? `${prefix}/` : prefix;
    if (
      normalizedPrefix &&
      stagedPaths.some((path) => !path.startsWith(normalizedPrefix))
    ) {
      throw new Error(
        "Staged changes outside this project must be handled first",
      );
    }
    const committed = await gitOutput(cwd, ["commit", "-m", normalizedMessage]);
    if (!committed.ok) {
      throw new Error("Unable to create the Git commit");
    }
    const head = await gitOutput(cwd, ["rev-parse", "--short=12", "HEAD"]);
    if (!head.ok || !head.stdout.trim()) {
      throw new Error("Git commit was created but its ID is unavailable");
    }
    return { summary: "提交已创建", commit: head.stdout.trim() };
  }

  async switchBranch(
    projectId: string,
    name: string,
    create: boolean,
  ): Promise<GitOperationResult> {
    const cwd = this.projects.project(projectId).cwd;
    await requireGitRepository(cwd);
    await requireBranchName(cwd, name);
    const result = await gitOutput(
      cwd,
      create ? ["switch", "-c", name] : ["switch", name],
    );
    if (!result.ok) {
      throw new Error(
        create
          ? "Unable to create and switch to this branch"
          : "Unable to switch to this branch",
      );
    }
    return {
      summary: create ? `已创建并切换到 ${name}` : `已切换到 ${name}`,
    };
  }

  async push(projectId: string): Promise<GitOperationResult> {
    const cwd = this.projects.project(projectId).cwd;
    await requireGitRepository(cwd);
    const upstream = await gitOutput(cwd, [
      "rev-parse",
      "--abbrev-ref",
      "--symbolic-full-name",
      "@{upstream}",
    ]);
    const name = upstream.stdout.trim();
    if (
      !upstream.ok ||
      name.length === 0 ||
      name.length > 256 ||
      /[\u0000-\u001f\u007f]/u.test(name)
    ) {
      throw new Error("Configure an upstream branch before pushing");
    }
    const result = await gitOutput(cwd, ["push"], 60_000);
    if (!result.ok) {
      throw new Error("Unable to push the current upstream branch");
    }
    return { summary: `已推送到 ${name}` };
  }

  async details(projectId: string): Promise<GitWorkspaceDetails> {
    const cwd = this.projects.project(projectId).cwd;
    await requireGitRepository(cwd);
    const [
      branchResult,
      upstreamResult,
      countsResult,
      worktreeResult,
      topLevel,
    ] = await Promise.all([
      gitOutput(cwd, [
        "for-each-ref",
        "--format=%(refname:short)",
        "refs/heads",
      ]),
      gitOutput(cwd, [
        "rev-parse",
        "--abbrev-ref",
        "--symbolic-full-name",
        "@{upstream}",
      ]),
      gitOutput(cwd, [
        "rev-list",
        "--left-right",
        "--count",
        "HEAD...@{upstream}",
      ]),
      gitOutput(cwd, ["worktree", "list", "--porcelain"]),
      repositoryTopLevel(cwd),
    ]);
    if (!branchResult.ok || !worktreeResult.ok) {
      throw new Error("Unable to read Git branch details");
    }
    const counts = countsResult.ok
      ? countsResult.stdout.trim().split(/\s+/u).map(Number)
      : [];
    return {
      branches: branchResult.stdout.split("\n").filter(Boolean).sort(),
      upstream:
        upstreamResult.ok && upstreamResult.stdout.trim()
          ? {
              name: upstreamResult.stdout.trim(),
              ahead: Number.isSafeInteger(counts[0]) ? counts[0]! : 0,
              behind: Number.isSafeInteger(counts[1]) ? counts[1]! : 0,
            }
          : null,
      worktrees: parseWorktrees(worktreeResult.stdout, topLevel),
    };
  }

  async createWorktree(
    projectId: string,
    branch: string,
    createBranch: boolean,
  ): Promise<{ path: string; branch: string }> {
    const cwd = this.projects.project(projectId).cwd;
    await requireGitRepository(cwd);
    await requireBranchName(cwd, branch);
    const topLevel = await repositoryTopLevel(cwd);
    const worktreeRoot = resolve(
      dirname(topLevel),
      `${basename(topLevel)}-worktrees`,
    );
    const slug = branch.replaceAll("/", "--").replace(/[^A-Za-z0-9._-]/gu, "-");
    const target = resolve(worktreeRoot, slug);
    if (dirname(target) !== worktreeRoot) {
      throw new Error("Invalid worktree target");
    }
    await mkdir(worktreeRoot, { recursive: true });
    const args = createBranch
      ? ["worktree", "add", "-b", branch, target, "HEAD"]
      : ["worktree", "add", target, branch];
    const result = await gitOutput(topLevel, args);
    if (!result.ok) {
      throw new Error("Unable to create this Git worktree");
    }
    return { path: target, branch };
  }
}

type GitOutput = {
  ok: boolean;
  stdout: string;
};

async function gitOutput(
  cwd: string,
  args: string[],
  timeout = 30_000,
): Promise<GitOutput> {
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["-c", "core.fsmonitor=false", ...args],
      {
        cwd,
        encoding: "utf8",
        maxBuffer: 4 * 1024 * 1024,
        timeout,
        windowsHide: true,
      },
    );
    return { ok: true, stdout };
  } catch (error) {
    if (isExecFileError(error)) {
      return { ok: false, stdout: error.stdout ?? "" };
    }
    throw error;
  }
}

async function isGitRepository(cwd: string): Promise<boolean> {
  const result = await gitOutput(cwd, ["rev-parse", "--is-inside-work-tree"]);
  return result.ok && result.stdout.trim() === "true";
}

async function requireGitRepository(cwd: string): Promise<void> {
  if (!(await isGitRepository(cwd))) {
    throw new Error("This project is not a Git repository");
  }
}

async function repositoryPrefix(cwd: string): Promise<string> {
  const result = await gitOutput(cwd, ["rev-parse", "--show-prefix"]);
  if (!result.ok) {
    throw new Error("Unable to resolve the Git project prefix");
  }
  return result.stdout.trim();
}

async function repositoryTopLevel(cwd: string): Promise<string> {
  const result = await gitOutput(cwd, ["rev-parse", "--show-toplevel"]);
  if (!result.ok || !isAbsolute(result.stdout.trim())) {
    throw new Error("Unable to resolve the Git repository root");
  }
  return resolve(result.stdout.trim());
}

async function requireBranchName(cwd: string, name: string): Promise<void> {
  if (
    name.length === 0 ||
    name.length > 160 ||
    /[\u0000-\u0020\u007f]/u.test(name)
  ) {
    throw new Error("Invalid Git branch name");
  }
  const result = await gitOutput(cwd, ["check-ref-format", "--branch", name]);
  if (!result.ok) {
    throw new Error("Invalid Git branch name");
  }
}

function parseWorktrees(
  value: string,
  currentTopLevel: string,
): GitWorkspaceDetails["worktrees"] {
  return value
    .trim()
    .split(/\n\n+/u)
    .flatMap((record) => {
      let path: string | undefined;
      let branch: string | null = null;
      for (const line of record.split("\n")) {
        if (line.startsWith("worktree ")) {
          path = line.slice("worktree ".length);
        } else if (line.startsWith("branch refs/heads/")) {
          branch = line.slice("branch refs/heads/".length);
        }
      }
      return path
        ? [
            {
              path,
              branch,
              current: resolve(path) === currentTopLevel,
            },
          ]
        : [];
    });
}

function parseStatus(stdout: string): GitWorkspaceChange[] {
  const records = stdout.split("\0");
  const changes: GitWorkspaceChange[] = [];
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (!record || record.length < 4) {
      continue;
    }
    const stagedCode = record[0]!;
    const unstagedCode = record[1]!;
    const path = record.slice(3);
    const renamed = stagedCode === "R" || unstagedCode === "R";
    changes.push({
      path,
      operation: operationFor(stagedCode, unstagedCode),
      staged: stagedCode !== " " && stagedCode !== "?",
      unstaged: unstagedCode !== " " || stagedCode === "?",
    });
    if (renamed) {
      index += 1;
    }
  }
  return changes.sort((left, right) => left.path.localeCompare(right.path));
}

function operationFor(
  stagedCode: string,
  unstagedCode: string,
): GitWorkspaceChange["operation"] {
  const codes = `${stagedCode}${unstagedCode}`;
  if (codes === "??") return "untracked";
  if (codes.includes("R")) return "renamed";
  if (codes.includes("A")) return "added";
  if (codes.includes("D")) return "deleted";
  return "modified";
}

function scopeChanges(
  changes: GitWorkspaceChange[],
  prefix: string,
): GitWorkspaceChange[] {
  if (!prefix) return changes;
  const normalizedPrefix = prefix.endsWith("/") ? prefix : `${prefix}/`;
  return changes.flatMap((change) =>
    change.path.startsWith(normalizedPrefix)
      ? [{ ...change, path: change.path.slice(normalizedPrefix.length) }]
      : [],
  );
}

function requireProjectRelativePath(cwd: string, path: string): string {
  const trimmed = path.trim();
  if (!trimmed || isAbsolute(trimmed)) {
    throw new Error("A project-relative Git path is required");
  }
  const relativePath = relative(cwd, resolve(cwd, normalize(trimmed)));
  if (relativePath === ".." || relativePath.startsWith(`..${sep}`)) {
    throw new Error("Git path must stay inside the project");
  }
  return relativePath;
}

function isExecFileError(value: unknown): value is Error & { stdout?: string } {
  return value instanceof Error;
}
