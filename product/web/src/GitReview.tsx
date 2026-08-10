import { useEffect, useRef, useState } from "react";

import {
  commitGit,
  createGitWorktree,
  getGitDiff,
  getGitDetails,
  getGitStatus,
  pushGit,
  stageGitFiles,
  switchGitBranch,
  type GitWorkspaceChange,
  type GitWorkspaceDetails,
  type GitWorkspaceDiff,
  type GitWorkspaceStatus,
} from "./api.js";

type GitReviewProps = {
  projectId: string;
  onProductStateChanged?: () => void | Promise<void>;
};

export function GitReview({
  projectId,
  onProductStateChanged,
}: GitReviewProps) {
  const [status, setStatus] = useState<GitWorkspaceStatus>();
  const [details, setDetails] = useState<GitWorkspaceDetails>();
  const [selectedPath, setSelectedPath] = useState<string>();
  const [view, setView] = useState<"staged" | "unstaged">("unstaged");
  const [diff, setDiff] = useState<GitWorkspaceDiff>();
  const [loading, setLoading] = useState(true);
  const [operationBusy, setOperationBusy] = useState(false);
  const [operationOutput, setOperationOutput] = useState<string>();
  const [commitMessage, setCommitMessage] = useState("");
  const [commitReviewMessage, setCommitReviewMessage] = useState<string>();
  const [branchName, setBranchName] = useState("");
  const [error, setError] = useState<string>();
  const statusRequest = useRef(0);
  const diffRequest = useRef(0);

  useEffect(() => {
    void refresh();
  }, [projectId]);

  async function refresh(): Promise<void> {
    const requestId = ++statusRequest.current;
    setLoading(true);
    setError(undefined);
    setDiff(undefined);
    try {
      const nextStatus = await getGitStatus(projectId);
      if (requestId !== statusRequest.current) return;
      setStatus(nextStatus);
      setDetails(
        nextStatus.isGitRepository ? await getGitDetails(projectId) : undefined,
      );
      const first = nextStatus.changes[0];
      if (first) {
        const nextView = first.unstaged ? "unstaged" : "staged";
        setSelectedPath(first.path);
        setView(nextView);
        await loadDiff(first.path, nextView);
      } else {
        diffRequest.current += 1;
        setSelectedPath(undefined);
      }
    } catch (caught) {
      if (requestId === statusRequest.current) {
        setError(errorMessage(caught, "无法读取 Git 变更。"));
      }
    } finally {
      if (requestId === statusRequest.current) {
        setLoading(false);
      }
    }
  }

  async function selectChange(change: GitWorkspaceChange): Promise<void> {
    const nextView = change.unstaged ? "unstaged" : "staged";
    setSelectedPath(change.path);
    setView(nextView);
    await loadDiff(change.path, nextView);
  }

  async function selectView(nextView: "staged" | "unstaged"): Promise<void> {
    if (!selectedPath) return;
    setView(nextView);
    await loadDiff(selectedPath, nextView);
  }

  async function loadDiff(
    path: string,
    nextView: "staged" | "unstaged",
  ): Promise<void> {
    const requestId = ++diffRequest.current;
    setDiff(undefined);
    setError(undefined);
    try {
      const nextDiff = await getGitDiff(projectId, path, nextView);
      if (requestId === diffRequest.current) {
        setDiff(nextDiff);
      }
    } catch (caught) {
      if (requestId === diffRequest.current) {
        setError(errorMessage(caught, "无法读取 Git Diff。"));
      }
    }
  }

  async function runOperation(
    confirmation: string,
    operation: () => Promise<string>,
  ): Promise<void> {
    if (!window.confirm(confirmation)) return;
    setOperationBusy(true);
    setError(undefined);
    try {
      setOperationOutput(await operation());
      await refresh();
    } catch (caught) {
      setError(errorMessage(caught, "Git 操作失败。"));
    } finally {
      setOperationBusy(false);
    }
  }

  async function stage(paths: string[]): Promise<void> {
    await runOperation(`确认暂存 ${paths.length} 个文件？`, async () => {
      const result = await stageGitFiles(projectId, paths);
      return result.summary;
    });
  }

  async function reviewCommit(): Promise<void> {
    const message = commitMessage.trim();
    if (!message) return;
    const firstStaged = status?.changes.find(({ staged }) => staged);
    if (!firstStaged) {
      setError("没有可提交的已暂存变更。");
      return;
    }
    setCommitReviewMessage(message);
    setSelectedPath(firstStaged.path);
    setView("staged");
    await loadDiff(firstStaged.path, "staged");
  }

  async function commit(): Promise<void> {
    const message = commitReviewMessage;
    if (!message) return;
    await runOperation(`确认创建提交“${message}”？`, async () => {
      const result = await commitGit(projectId, message);
      setCommitMessage("");
      setCommitReviewMessage(undefined);
      return result.commit
        ? `${result.summary}\ncommit ${result.commit}`
        : result.summary;
    });
  }

  async function push(): Promise<void> {
    const upstream = details?.upstream;
    if (!upstream) return;
    await runOperation(
      `确认将当前分支推送到 ${upstream.name}？`,
      async () => (await pushGit(projectId)).summary,
    );
  }

  async function switchBranch(name: string, create: boolean): Promise<void> {
    const branch = name.trim();
    if (!branch) return;
    await runOperation(
      create
        ? `确认创建并切换到分支 ${branch}？`
        : `确认切换到分支 ${branch}？`,
      async () => (await switchGitBranch(projectId, branch, create)).summary,
    );
  }

  async function createWorktree(): Promise<void> {
    const branch = branchName.trim();
    if (!branch) return;
    await runOperation(
      `确认为新分支 ${branch} 创建 Worktree 并加入项目列表？`,
      async () => {
        const created = await createGitWorktree(projectId, branch, true);
        setBranchName("");
        await onProductStateChanged?.();
        return `Worktree 已创建并加入项目\n${created.worktree.path}`;
      },
    );
  }

  if (loading && !status) {
    return (
      <div className="workspace-empty git-review-empty">正在读取 Git 状态…</div>
    );
  }
  if (status && !status.isGitRepository) {
    return (
      <div className="workspace-empty git-review-empty">
        <strong>当前项目不是 Git 仓库</strong>
        <p>仍然可以使用文件浏览和编辑。</p>
      </div>
    );
  }

  const selected = status?.changes.find(({ path }) => path === selectedPath);
  const stagedCount =
    status?.changes.filter(({ staged }) => staged).length ?? 0;
  const unstagedCount =
    status?.changes.filter(({ unstaged }) => unstaged).length ?? 0;
  const untrackedCount =
    status?.changes.filter(({ operation }) => operation === "untracked")
      .length ?? 0;

  return (
    <section className="git-review" aria-label="Git 变更审阅">
      <header className="git-review-toolbar">
        <div>
          <span className="git-branch" aria-label="当前 Git 分支">
            {status?.branch ?? "detached HEAD"}
          </span>
          <span>{status?.changes.length ?? 0} 个文件</span>
        </div>
        <button type="button" onClick={() => void refresh()} disabled={loading}>
          {loading ? "刷新中…" : "刷新"}
        </button>
      </header>
      <div className="git-status-summary">
        <code title="Git root">{status?.root}</code>
        <span>已暂存 {stagedCount}</span>
        <span>未暂存 {unstagedCount}</span>
        <span>未跟踪 {untrackedCount}</span>
      </div>
      <details className="git-operation-controls">
        <summary>Git 操作</summary>
        <div className="git-operation-grid">
          <section>
            <strong>暂存</strong>
            <div className="git-action-row">
              <button
                type="button"
                disabled={operationBusy || !selected?.unstaged}
                onClick={() => selectedPath && void stage([selectedPath])}
              >
                暂存当前文件
              </button>
              <button
                type="button"
                disabled={
                  operationBusy ||
                  !status?.changes.some(({ unstaged }) => unstaged)
                }
                onClick={() =>
                  void stage(
                    status?.changes
                      .filter(({ unstaged }) => unstaged)
                      .map(({ path }) => path) ?? [],
                  )
                }
              >
                暂存全部
              </button>
            </div>
          </section>
          <section>
            <label htmlFor="git-commit-message">提交说明</label>
            <div className="git-action-row">
              <input
                id="git-commit-message"
                value={commitMessage}
                maxLength={200}
                placeholder="简短说明本次变更"
                onChange={(event) => {
                  setCommitMessage(event.target.value);
                  setCommitReviewMessage(undefined);
                }}
              />
              <button
                type="button"
                disabled={operationBusy || !commitMessage.trim()}
                onClick={() => void reviewCommit()}
              >
                提交
              </button>
            </div>
          </section>
          <section>
            <label htmlFor="git-existing-branch">本地分支</label>
            <div className="git-action-row">
              <select
                id="git-existing-branch"
                value=""
                disabled={operationBusy}
                onChange={(event) => {
                  const branch = event.target.value;
                  if (branch) void switchBranch(branch, false);
                }}
              >
                <option value="">选择并切换…</option>
                {details?.branches
                  .filter((branch) => branch !== status?.branch)
                  .map((branch) => (
                    <option value={branch} key={branch}>
                      {branch}
                    </option>
                  ))}
              </select>
            </div>
          </section>
          <section>
            <label htmlFor="git-new-branch">新分支 / Worktree</label>
            <div className="git-action-row">
              <input
                id="git-new-branch"
                value={branchName}
                maxLength={160}
                placeholder="feature/my-task"
                onChange={(event) => setBranchName(event.target.value)}
              />
              <button
                type="button"
                disabled={operationBusy || !branchName.trim()}
                onClick={() => void switchBranch(branchName, true)}
              >
                创建分支
              </button>
              <button
                type="button"
                disabled={operationBusy || !branchName.trim()}
                onClick={() => void createWorktree()}
              >
                创建 Worktree
              </button>
            </div>
          </section>
        </div>
        {commitReviewMessage ? (
          <section className="git-commit-review" aria-label="提交前审阅">
            <div>
              <strong>请先审阅已暂存 Diff</strong>
              <span>
                {stagedCount} 个已暂存文件 · {commitReviewMessage}
              </span>
            </div>
            <button
              type="button"
              disabled={operationBusy}
              onClick={() => void commit()}
            >
              确认提交
            </button>
          </section>
        ) : null}
        <div className="git-repository-details">
          <span>
            {details?.upstream
              ? `${details.upstream.name} · ahead ${details.upstream.ahead} / behind ${details.upstream.behind}`
              : "未配置 upstream；推送尚未启用"}
          </span>
          <span>{details?.worktrees.length ?? 0} 个 Worktree</span>
          <button
            type="button"
            disabled={
              operationBusy ||
              !details?.upstream ||
              details.upstream.ahead === 0
            }
            onClick={() => void push()}
          >
            推送当前分支
          </button>
        </div>
      </details>
      {operationOutput ? (
        <section className="git-operation-output" aria-label="Git 操作输出">
          <header>
            <strong>操作输出</strong>
            <button type="button" onClick={() => setOperationOutput(undefined)}>
              清除
            </button>
          </header>
          <pre>{operationOutput}</pre>
        </section>
      ) : null}
      {status?.changes.length ? (
        <div className="git-review-layout">
          <nav className="git-change-list" aria-label="变更文件">
            {status.changes.map((change) => (
              <button
                type="button"
                key={change.path}
                className={
                  change.path === selectedPath ? "is-active" : undefined
                }
                aria-label={`查看变更 ${change.path}`}
                onClick={() => void selectChange(change)}
              >
                <span className={`git-operation operation-${change.operation}`}>
                  {operationLabel(change.operation)}
                </span>
                <span>{change.path}</span>
                <small>
                  {change.staged ? "S" : ""}
                  {change.unstaged ? "U" : ""}
                </small>
              </button>
            ))}
          </nav>
          <section className="git-diff" aria-label="Unified Diff">
            <header className="git-diff-header">
              <div>
                <strong>{selectedPath}</strong>
                {diff ? (
                  <span>
                    <b>+{diff.addedLineCount}</b> /{" "}
                    <i>-{diff.removedLineCount}</i>
                  </span>
                ) : null}
              </div>
              {selected?.staged && selected.unstaged ? (
                <div className="git-view-switch" aria-label="Diff 范围">
                  <button
                    type="button"
                    aria-pressed={view === "unstaged"}
                    onClick={() => void selectView("unstaged")}
                  >
                    未暂存
                  </button>
                  <button
                    type="button"
                    aria-pressed={view === "staged"}
                    onClick={() => void selectView("staged")}
                  >
                    已暂存
                  </button>
                </div>
              ) : null}
            </header>
            {diff?.patch ? (
              <pre className="git-patch">
                {diff.patch.split("\n").map((line, index) => (
                  <span
                    className={diffLineClass(line)}
                    key={`${index}-${line}`}
                  >
                    {line || " "}
                  </span>
                ))}
              </pre>
            ) : (
              <div className="workspace-empty git-diff-empty">
                {selected?.operation === "untracked"
                  ? "未跟踪文件尚无 Unified Diff。"
                  : "此范围没有可显示的 Diff。"}
              </div>
            )}
          </section>
        </div>
      ) : (
        <div className="workspace-empty git-review-empty">工作区没有变更。</div>
      )}
      {error ? (
        <p className="workspace-notice is-error" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}

function operationLabel(operation: GitWorkspaceChange["operation"]): string {
  switch (operation) {
    case "added":
      return "A";
    case "deleted":
      return "D";
    case "modified":
      return "M";
    case "renamed":
      return "R";
    case "untracked":
      return "U";
  }
}

function diffLineClass(line: string): string {
  if (line.startsWith("+") && !line.startsWith("+++")) return "is-added";
  if (line.startsWith("-") && !line.startsWith("---")) return "is-removed";
  if (line.startsWith("@@")) return "is-hunk";
  if (line.startsWith("diff ") || line.startsWith("index ")) return "is-meta";
  return "";
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}
