import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";

import type { BrowserVisibleRunEvent } from "@ews/contracts";

import { approveRun, listSkills, startRun, type BrowserSkill } from "./api.js";
import { streamRunEvents } from "./run-stream.js";
import "./styles.css";

type RunStatus = "idle" | "running" | "completed" | "failed" | "cancelled";

const DEFAULT_DOCUMENT =
  "在这里记录问题、判断依据与下一步行动。此草稿仅在当前页面暂存。";

export default function App() {
  const [request, setRequest] = useState("");
  const [skills, setSkills] = useState<BrowserSkill[]>([]);
  const [skillName, setSkillName] = useState("");
  const [runId, setRunId] = useState<string>();
  const [events, setEvents] = useState<BrowserVisibleRunEvent[]>([]);
  const [status, setStatus] = useState<RunStatus>("idle");
  const [error, setError] = useState<string>();
  const [approving, setApproving] = useState<string>();
  const [documentTitle, setDocumentTitle] = useState("研究工作笔记");
  const [documentBody, setDocumentBody] = useState(DEFAULT_DOCUMENT);
  const [referenceLink, setReferenceLink] = useState("");
  const stopStream = useRef<(() => void) | undefined>(undefined);

  useEffect(() => {
    void listSkills()
      .then(setSkills)
      .catch(() => setSkills([]));
    return () => stopStream.current?.();
  }, []);

  const orderedEvents = useMemo(
    () =>
      [...events].sort((left, right) =>
        left.occurredAt.localeCompare(right.occurredAt),
      ),
    [events],
  );
  const ledgerEvents = useMemo(
    () => coalesceAssistantDeltas(orderedEvents),
    [orderedEvents],
  );
  const previewLink = useMemo(
    () => safeHttpUrl(referenceLink),
    [referenceLink],
  );

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!request.trim() || status === "running") {
      return;
    }

    stopStream.current?.();
    setError(undefined);
    setEvents([]);
    setStatus("running");

    try {
      const run = await startRun({
        request: request.trim(),
        ...(skillName ? { skillName } : {}),
      });
      setRunId(run.runId);
      stopStream.current = streamRunEvents(
        run.runId,
        (nextEvent) => {
          setEvents((current) => [...current, nextEvent]);
          if (nextEvent.type === "run.completed") {
            setStatus(nextEvent.status);
          }
        },
        (message) => {
          setError(message);
          setStatus("failed");
        },
      );
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "无法启动本地运行。");
      setStatus("failed");
    }
  }

  async function approve(
    event: Extract<BrowserVisibleRunEvent, { type: "approval.requested" }>,
  ): Promise<void> {
    if (!runId) {
      return;
    }
    setApproving(event.approvalId);
    setError(undefined);
    try {
      await approveRun(runId, event.approvalId);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "无法提交批准。");
    } finally {
      setApproving(undefined);
    }
  }

  function startNewTask(): void {
    stopStream.current?.();
    setRequest("");
    setSkillName("");
    setRunId(undefined);
    setEvents([]);
    setStatus("idle");
    setError(undefined);
  }

  return (
    <main className="app-frame">
      <aside className="sidebar" aria-label="工作区导航">
        <div className="brand-row">
          <span className="brand-glyph" aria-hidden="true">
            ⟡
          </span>
          <span>Codex</span>
        </div>

        <button
          type="button"
          className="new-task-button"
          onClick={startNewTask}
        >
          <span aria-hidden="true">＋</span>
          新建任务
          <kbd>⌘ K</kbd>
        </button>

        <nav className="workspace-nav" aria-label="任务列表">
          <p className="nav-caption">工作区</p>
          <button
            type="button"
            className="nav-item nav-item-active"
            aria-current="page"
          >
            <span className="nav-dot nav-dot-active" aria-hidden="true" />
            研究工作台
          </button>
          <button type="button" className="nav-item">
            <span className="nav-dot" aria-hidden="true" />
            新的分析
          </button>

          <p className="nav-caption nav-caption-spaced">快捷入口</p>
          <button type="button" className="nav-item">
            <span aria-hidden="true">⌕</span>
            搜索任务
          </button>
          <button type="button" className="nav-item">
            <span aria-hidden="true">◷</span>
            最近运行
          </button>
        </nav>

        <div className="sidebar-footer">
          <span className="connection-indicator" aria-hidden="true" />
          <div>
            <strong>本地 Gateway</strong>
            <span>仅本机访问</span>
          </div>
        </div>
      </aside>

      <section className="conversation-pane" aria-labelledby="workspace-title">
        <header className="conversation-header">
          <div>
            <p className="breadcrumb">本地工作区 / 专家运行</p>
            <h1 id="workspace-title">研究工作台</h1>
          </div>
          <div className="header-status" aria-live="polite">
            <span
              className={`status-dot status-${status}`}
              aria-hidden="true"
            />
            <span>{statusLabel(status)}</span>
            {runId ? <span className="run-reference">运行 {runId}</span> : null}
          </div>
        </header>

        <div className="conversation-scroll">
          {ledgerEvents.length === 0 ? (
            <section className="welcome-state" aria-label="开始新任务">
              <span className="welcome-mark" aria-hidden="true">
                ⟡
              </span>
              <h2>从一个清晰的问题开始</h2>
              <p>
                选择一个受控技能，描述你要完成的工作。运行过程与任何批准请求都会在这里出现。
              </p>
              <div className="suggestion-row" aria-label="示例任务">
                <button
                  type="button"
                  onClick={() => setRequest("梳理这个问题的研究框架")}
                >
                  研究框架
                </button>
                <button
                  type="button"
                  onClick={() => setRequest("起草一份简短的决策备忘")}
                >
                  决策备忘
                </button>
              </div>
            </section>
          ) : (
            <ol className="event-ledger" aria-label="运行事件">
              {ledgerEvents.map((event, index) => (
                <EventRow
                  key={`${event.type}-${event.occurredAt}-${index}`}
                  event={event}
                  approving={approving}
                  onApprove={approve}
                />
              ))}
            </ol>
          )}

          {error ? (
            <p className="error-message" role="alert">
              {error}
            </p>
          ) : null}
        </div>

        <form className="composer" onSubmit={submit}>
          <label className="sr-only" htmlFor="request">
            任务说明
          </label>
          <textarea
            id="request"
            value={request}
            onChange={(event) => setRequest(event.target.value)}
            placeholder="描述你希望 Codex 完成的工作…"
            rows={3}
          />
          <div className="composer-footer">
            <div className="composer-options">
              <label className="skill-picker" htmlFor="skill">
                <span>技能</span>
                <select
                  id="skill"
                  aria-label="工作技能"
                  value={skillName}
                  onChange={(event) => setSkillName(event.target.value)}
                >
                  <option value="">不使用技能</option>
                  {skills.map((skill) => (
                    <option
                      key={skill.name}
                      value={skill.name}
                      disabled={!skill.enabled}
                    >
                      {skill.name}
                    </option>
                  ))}
                </select>
              </label>
              <span className="local-badge">本地运行</span>
            </div>
            <button
              type="submit"
              className="send-button"
              disabled={!request.trim() || status === "running"}
            >
              {status === "running" ? "运行中" : "开始运行"}
              <span aria-hidden="true">↑</span>
            </button>
          </div>
          {skillName ? (
            <p className="skill-description">
              {skills.find((skill) => skill.name === skillName)?.description}
            </p>
          ) : null}
        </form>
      </section>

      <aside className="materials-pane" aria-label="资料">
        <header className="materials-header">
          <div>
            <p className="breadcrumb">运行上下文</p>
            <h2>{documentTitle || "未命名资料"}</h2>
          </div>
          <span className="draft-state">暂存</span>
        </header>

        <div className="material-tabs" aria-label="资料类型">
          <span className="material-tab material-tab-active">
            文档 <span>1</span>
          </span>
          <span className="material-tab">
            链接 <span>{previewLink ? 1 : 0}</span>
          </span>
        </div>

        <section className="document-editor" aria-label="文档编辑器">
          <label htmlFor="document-title">文档标题</label>
          <input
            id="document-title"
            value={documentTitle}
            onChange={(event) => setDocumentTitle(event.target.value)}
          />
          <label htmlFor="document-body">文档草稿</label>
          <textarea
            id="document-body"
            value={documentBody}
            onChange={(event) => setDocumentBody(event.target.value)}
            rows={11}
          />
          <p className="autosave-note">
            <span className="autosave-dot" aria-hidden="true" />
            当前页面暂存，刷新后不会保留
          </p>
        </section>

        <section className="reference-section" aria-label="链接预览区域">
          <div className="reference-heading-row">
            <h3>参考链接</h3>
            <span>{previewLink ? "1 个链接" : "尚未添加"}</span>
          </div>
          <label className="sr-only" htmlFor="reference-link">
            参考链接
          </label>
          <input
            id="reference-link"
            type="url"
            value={referenceLink}
            onChange={(event) => setReferenceLink(event.target.value)}
            placeholder="粘贴 https:// 链接"
          />
          {previewLink ? (
            <a
              className="link-preview"
              href={previewLink}
              aria-label="预览链接"
              target="_blank"
              rel="noreferrer"
            >
              <span className="link-preview-icon" aria-hidden="true">
                ↗
              </span>
              <span>
                <strong>预览链接</strong>
                <small>{previewLink}</small>
              </span>
            </a>
          ) : (
            <p className="empty-reference">添加公开链接以便在此处快速预览。</p>
          )}
        </section>
      </aside>
    </main>
  );
}

function coalesceAssistantDeltas(
  events: readonly BrowserVisibleRunEvent[],
): BrowserVisibleRunEvent[] {
  return events.reduce<BrowserVisibleRunEvent[]>((coalesced, event) => {
    const previous = coalesced.at(-1);
    if (
      previous?.type === "assistant.delta" &&
      event.type === "assistant.delta"
    ) {
      previous.delta += event.delta;
      return coalesced;
    }
    coalesced.push({ ...event });
    return coalesced;
  }, []);
}

function EventRow({
  event,
  approving,
  onApprove,
}: {
  event: BrowserVisibleRunEvent;
  approving: string | undefined;
  onApprove: (
    event: Extract<BrowserVisibleRunEvent, { type: "approval.requested" }>,
  ) => Promise<void>;
}) {
  const time = new Date(event.occurredAt).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
  });

  if (event.type === "assistant.delta") {
    return (
      <li className="assistant-message">
        <span className="message-avatar" aria-hidden="true">
          ⟡
        </span>
        <div>
          <div className="message-meta">
            <strong>Codex</strong>
            <time>{time}</time>
          </div>
          <p>{event.delta}</p>
        </div>
      </li>
    );
  }

  if (event.type === "approval.requested") {
    return (
      <li className="approval-card">
        <div>
          <p className="event-kicker">需要批准</p>
          <p>允许所请求的本地操作继续吗？</p>
        </div>
        <button
          type="button"
          onClick={() => void onApprove(event)}
          disabled={approving === event.approvalId}
        >
          {approving === event.approvalId ? "正在批准" : "批准"}
        </button>
      </li>
    );
  }

  if (event.type === "run.completed") {
    return (
      <li className="system-message">
        <time>{time}</time>
        <span>运行{completionLabel(event.status)}。</span>
      </li>
    );
  }

  return (
    <li className="system-message">
      <time>{time}</time>
      <span>已建立本地运行。</span>
    </li>
  );
}

function safeHttpUrl(value: string): string | undefined {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" || parsed.protocol === "http:"
      ? parsed.toString()
      : undefined;
  } catch {
    return undefined;
  }
}

function completionLabel(
  status: Extract<RunStatus, "completed" | "failed" | "cancelled">,
): string {
  return {
    completed: "已完成",
    failed: "失败",
    cancelled: "已取消",
  }[status];
}

function statusLabel(status: RunStatus): string {
  return {
    idle: "准备就绪",
    running: "正在运行",
    completed: "已完成",
    failed: "运行失败",
    cancelled: "已取消",
  }[status];
}
