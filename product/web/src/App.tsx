import {
  type FormEvent,
  type KeyboardEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import type { BrowserVisibleRunEvent } from "@ews/contracts";

import {
  approveRun,
  archiveConversation,
  interruptRun,
  listConversations,
  readConversation,
  renameConversation,
  startRun,
  type ConversationMessage,
  type ConversationSummary,
} from "./api.js";
import { streamRunEvents } from "./run-stream.js";
import "./styles.css";

type RunStatus = "idle" | "running" | "completed" | "failed" | "cancelled";

type ChatMessage = ConversationMessage & {
  id: string;
  contextIds: string[];
};

type ContextItem = {
  id: string;
  kind: "file" | "link";
  title: string;
  detail: string;
  value: string;
};

type Conversation = ConversationSummary & {
  native: boolean;
  messages: ChatMessage[];
  contexts: ContextItem[];
};

type ConversationSession = {
  conversations: Conversation[];
  activeConversationId: string;
};

const ACCOUNT_NAME = "Jinyunfei";

export default function App() {
  const [session, setSession] = useState<ConversationSession>(initialSession);
  const [request, setRequest] = useState("");
  const [liveAssistant, setLiveAssistant] = useState("");
  const [runId, setRunId] = useState<string>();
  const [status, setStatus] = useState<RunStatus>("idle");
  const [error, setError] = useState<string>();
  const [pendingApproval, setPendingApproval] =
    useState<Extract<BrowserVisibleRunEvent, { type: "approval.requested" }>>();
  const [approving, setApproving] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [conversationMenuOpen, setConversationMenuOpen] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [deleteArmed, setDeleteArmed] = useState(false);
  const [contextComposerOpen, setContextComposerOpen] = useState(false);
  const [contextUrl, setContextUrl] = useState("");
  const [activeContextId, setActiveContextId] = useState<string>();
  const [contextNote, setContextNote] = useState("");
  const stopStream = useRef<(() => void) | undefined>(undefined);
  const liveAssistantRef = useRef("");
  const runConversationId = useRef<string | undefined>(undefined);
  const messagesScroll = useRef<HTMLDivElement>(null);

  const activeConversation = useMemo(
    () =>
      session.conversations.find(
        (conversation) => conversation.id === session.activeConversationId,
      ) ?? session.conversations[0],
    [session],
  );
  const messages = activeConversation?.messages ?? [];
  const contexts = activeConversation?.contexts ?? [];
  const activeContext = useMemo(
    () => contexts.find((context) => context.id === activeContextId),
    [activeContextId, contexts],
  );

  useEffect(() => {
    void refreshNativeConversations();
  }, []);
  useEffect(() => () => stopStream.current?.(), []);
  useEffect(() => {
    const scrollable = messagesScroll.current;
    if (scrollable) {
      scrollable.scrollTop = scrollable.scrollHeight;
    }
  }, [messages, liveAssistant, pendingApproval]);

  function replaceConversation(
    conversationId: string,
    update: (conversation: Conversation) => Conversation,
  ): void {
    setSession((current) => ({
      ...current,
      conversations: current.conversations.map((conversation) =>
        conversation.id === conversationId
          ? update(conversation)
          : conversation,
      ),
    }));
  }

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const content = request.trim();
    if (!content || status === "running" || !activeConversation) {
      return;
    }

    stopStream.current?.();
    setError(undefined);
    setPendingApproval(undefined);
    setStatus("running");
    setRequest("");
    liveAssistantRef.current = "";
    setLiveAssistant("");

    const conversationId = activeConversation.id;
    runConversationId.current = conversationId;
    const userMessage: ChatMessage = {
      id: createId("message"),
      role: "user",
      content,
      contextIds: activeConversation.contexts.map((context) => context.id),
    };
    replaceConversation(conversationId, (conversation) => ({
      ...conversation,
      title:
        conversation.messages.length === 0
          ? titleForConversation(content)
          : conversation.title,
      updatedAt: now(),
      messages: [...conversation.messages, userMessage],
    }));

    try {
      const run = await startRun({
        request: content,
        ...(activeConversation.native
          ? { conversationId: activeConversation.id }
          : {}),
      });
      if (!activeConversation.native) {
        runConversationId.current = run.conversationId;
        setSession((current) => ({
          activeConversationId: run.conversationId,
          conversations: current.conversations.map((conversation) =>
            conversation.id === conversationId
              ? {
                  ...conversation,
                  id: run.conversationId,
                  native: true,
                  updatedAt: now(),
                }
              : conversation,
          ),
        }));
      }
      setRunId(run.runId);
      stopStream.current = streamRunEvents(
        run.runId,
        (nextEvent) => handleRunEvent(nextEvent),
        (message) => {
          setError(message);
          setStatus("failed");
        },
      );
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "无法启动对话。");
      setStatus("failed");
    }
  }

  function handleRunEvent(event: BrowserVisibleRunEvent): void {
    if (event.type === "assistant.delta") {
      liveAssistantRef.current += event.delta;
      setLiveAssistant(liveAssistantRef.current);
      return;
    }
    if (event.type === "approval.requested") {
      setPendingApproval(event);
      return;
    }
    if (event.type !== "run.completed") {
      return;
    }

    const response = liveAssistantRef.current.trim();
    const conversationId = runConversationId.current;
    if (response && conversationId) {
      replaceConversation(conversationId, (conversation) => ({
        ...conversation,
        updatedAt: now(),
        messages: [
          ...conversation.messages,
          {
            id: createId("message"),
            role: "assistant",
            content: response,
            contextIds: [],
          },
        ],
      }));
    }
    liveAssistantRef.current = "";
    runConversationId.current = undefined;
    setLiveAssistant("");
    setStatus(event.status);
    setRunId(undefined);
    void refreshNativeConversations();
    if (event.status === "completed" && conversationId) {
      void reconcileCompletedConversation(conversationId);
    }
    if (event.status === "failed") {
      setError("模型没有完成这次回答，请稍后重试。");
    }
  }

  async function approve(): Promise<void> {
    if (!runId || !pendingApproval) {
      return;
    }
    setApproving(true);
    setError(undefined);
    try {
      await approveRun(runId, pendingApproval.approvalId);
      setPendingApproval(undefined);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "无法提交批准。");
    } finally {
      setApproving(false);
    }
  }

  function startNewChat(): void {
    if (status === "running") {
      setError("当前对话正在生成，请先等待完成。");
      return;
    }
    const conversation = createDraftConversation();
    setSession((current) => ({
      conversations: [conversation, ...current.conversations],
      activeConversationId: conversation.id,
    }));
    resetConversationView();
  }

  async function selectConversation(conversationId: string): Promise<void> {
    if (status === "running") {
      setError("当前对话正在生成，请先等待完成。");
      return;
    }
    const selected = session.conversations.find(
      (conversation) => conversation.id === conversationId,
    );
    if (!selected) {
      return;
    }
    resetConversationView();
    if (!selected.native) {
      setSession((current) => ({
        ...current,
        activeConversationId: conversationId,
      }));
      return;
    }
    try {
      const conversation = await readConversation(conversationId);
      setSession((current) => ({
        activeConversationId: conversation.id,
        conversations: current.conversations.map((entry) =>
          entry.id === conversation.id
            ? conversationForView(conversation, entry.contexts)
            : entry,
        ),
      }));
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "无法读取此 Codex 对话。",
      );
    }
  }

  function resetConversationView(): void {
    setRequest("");
    setLiveAssistant("");
    liveAssistantRef.current = "";
    setRunId(undefined);
    setStatus("idle");
    setError(undefined);
    setPendingApproval(undefined);
    setActiveContextId(undefined);
    setContextComposerOpen(false);
    setConversationMenuOpen(false);
    setEditingTitle(false);
    setDeleteArmed(false);
  }

  function beginRename(): void {
    if (!activeConversation) {
      return;
    }
    setTitleDraft(activeConversation.title);
    setEditingTitle(true);
    setConversationMenuOpen(false);
  }

  async function commitTitle(): Promise<void> {
    if (!activeConversation) {
      return;
    }
    const title = titleForConversation(titleDraft);
    try {
      if (activeConversation.native) {
        await renameConversation(activeConversation.id, title);
      }
      replaceConversation(activeConversation.id, (conversation) => ({
        ...conversation,
        title,
        updatedAt: now(),
      }));
      setEditingTitle(false);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "无法重命名此 Codex 对话。",
      );
    }
  }

  function requestDelete(): void {
    if (deleteArmed) {
      void deleteActiveConversation();
      return;
    }
    setDeleteArmed(true);
  }

  async function deleteActiveConversation(): Promise<void> {
    if (!activeConversation || status === "running") {
      return;
    }
    try {
      if (activeConversation.native) {
        await archiveConversation(activeConversation.id);
      }
      setSession((current) => {
        const remaining = current.conversations.filter(
          (conversation) => conversation.id !== activeConversation.id,
        );
        const fallback = remaining[0] ?? createDraftConversation();
        return {
          conversations: remaining.length ? remaining : [fallback],
          activeConversationId: fallback.id,
        };
      });
      resetConversationView();
      void refreshNativeConversations();
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "无法归档此 Codex 对话。",
      );
    }
  }

  function addLinkContext(): void {
    if (!activeConversation) {
      return;
    }
    const url = safeHttpUrl(contextUrl);
    if (!url) {
      setError("请添加以 http:// 或 https:// 开头的链接。");
      return;
    }
    const context: ContextItem = {
      id: createId("context"),
      kind: "link",
      title: new URL(url).hostname,
      detail: "网页链接",
      value: url,
    };
    replaceConversation(activeConversation.id, (conversation) => ({
      ...conversation,
      updatedAt: now(),
      contexts: [...conversation.contexts, context],
    }));
    setContextUrl("");
    setContextComposerOpen(false);
    setError(undefined);
  }

  function addFiles(files: FileList | null): void {
    if (!files?.length || !activeConversation) {
      return;
    }
    const additions = Array.from(files).map((file) => ({
      id: createId("context"),
      kind: "file" as const,
      title: file.name,
      detail: `${formatFileSize(file.size)} · 本地文件`,
      value:
        "此处保留文件预览的位置。实际读取与权限控制会在后续的本地能力层接入。",
    }));
    replaceConversation(activeConversation.id, (conversation) => ({
      ...conversation,
      updatedAt: now(),
      contexts: [...conversation.contexts, ...additions],
    }));
  }

  function openContext(contextId: string): void {
    setActiveContextId(contextId);
    setContextNote("");
  }

  async function stopRun(): Promise<void> {
    if (!runId) {
      return;
    }
    try {
      await interruptRun(runId);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "无法停止当前运行。");
    }
  }

  async function refreshNativeConversations(): Promise<void> {
    try {
      const summaries = await listConversations();
      setSession((current) => mergeNativeConversations(current, summaries));
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "无法加载 Codex 对话历史。",
      );
    }
  }

  async function reconcileCompletedConversation(
    conversationId: string,
  ): Promise<void> {
    try {
      const conversation = await readConversation(conversationId);
      setSession((current) => ({
        ...current,
        conversations: current.conversations.map((entry) =>
          entry.id === conversation.id
            ? conversationForView(conversation, entry.contexts)
            : entry,
        ),
      }));
    } catch {
      // Live deltas remain visible when a completed thread cannot be re-read.
    }
  }

  function handleComposerKeyDown(
    event: KeyboardEvent<HTMLTextAreaElement>,
  ): void {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  }

  return (
    <main className={activeContext ? "app-shell with-context" : "app-shell"}>
      <aside className="left-rail" aria-label="Codex 导航">
        <button type="button" className="native-entry">
          <Mark />
          <span>Codex</span>
          <Chevron />
        </button>

        <button type="button" className="new-chat" onClick={startNewChat}>
          <Plus />
          <span>新建对话</span>
          <kbd>⌘ K</kbd>
        </button>

        <section className="project-section" aria-labelledby="projects-heading">
          <p id="projects-heading" className="rail-label">
            项目
          </p>
          <button type="button" className="project-picker">
            <span className="project-emblem">E</span>
            <span>EWS-Codex</span>
            <Chevron />
          </button>
          <nav className="conversation-list" aria-label="项目对话">
            {session.conversations.map((conversation) => (
              <button
                type="button"
                className={`conversation-list-item ${
                  conversation.id === activeConversation?.id ? "active" : ""
                }`}
                aria-pressed={conversation.id === activeConversation?.id}
                key={conversation.id}
                onClick={() => selectConversation(conversation.id)}
              >
                <span>{conversation.title}</span>
                <span className="conversation-time">
                  {relativeTime(conversation.updatedAt)}
                </span>
              </button>
            ))}
          </nav>
        </section>

        <div className="rail-spacer" />
        <div className="account-area">
          {accountMenuOpen ? (
            <div className="account-menu" role="menu" aria-label="账户菜单">
              <button type="button" role="menuitem">
                用量
              </button>
              <button type="button" role="menuitem">
                设置
              </button>
              <button type="button" role="menuitem">
                帮助与反馈
              </button>
              <hr />
              <button type="button" role="menuitem">
                退出登录
              </button>
            </div>
          ) : null}
          <button
            type="button"
            className="account-trigger"
            aria-expanded={accountMenuOpen}
            aria-haspopup="menu"
            onClick={() => setAccountMenuOpen((open) => !open)}
          >
            <span className="account-avatar" aria-hidden="true">
              J
            </span>
            <span className="account-name">{ACCOUNT_NAME}</span>
            <span className="account-tier">个人</span>
            <More />
          </button>
        </div>
      </aside>

      <section className="chat-stage" aria-labelledby="chat-title">
        <header className="stage-header">
          <div className="title-group">
            <span className="header-project">EWS-Codex</span>
            {editingTitle ? (
              <input
                aria-label="对话标题"
                className="conversation-title-input"
                value={titleDraft}
                onBlur={commitTitle}
                onChange={(event) => setTitleDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.currentTarget.blur();
                  }
                  if (event.key === "Escape") {
                    setEditingTitle(false);
                  }
                }}
                autoFocus
              />
            ) : (
              <h1 id="chat-title">{activeConversation?.title}</h1>
            )}
          </div>
          <div className="header-actions">
            <span className={`model-status status-${status}`}>
              <span aria-hidden="true" />
              {status === "running" ? "正在回答" : "HY3-Ioa"}
            </span>
            <div className="conversation-actions">
              {conversationMenuOpen ? (
                <div
                  className="conversation-menu"
                  role="menu"
                  aria-label="对话操作菜单"
                >
                  <button type="button" role="menuitem" onClick={beginRename}>
                    重命名
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className={deleteArmed ? "destructive" : undefined}
                    onClick={requestDelete}
                  >
                    {deleteArmed ? "确认归档" : "归档对话"}
                  </button>
                </div>
              ) : null}
              <button
                type="button"
                className="icon-button"
                aria-label="更多操作"
                aria-expanded={conversationMenuOpen}
                aria-haspopup="menu"
                title="更多操作"
                onClick={() => {
                  setConversationMenuOpen((open) => !open);
                  setDeleteArmed(false);
                }}
              >
                <More />
              </button>
            </div>
          </div>
        </header>

        <div className="messages-scroll" ref={messagesScroll}>
          {messages.length === 0 && !liveAssistant ? (
            <Welcome onSuggestion={setRequest} />
          ) : (
            <div className="message-stack" aria-label="对话记录">
              {messages.map((message) => (
                <ChatMessageRow
                  key={message.id}
                  message={message}
                  contexts={contexts}
                  onOpenContext={openContext}
                />
              ))}
              {liveAssistant ? (
                <ChatMessageRow
                  message={{
                    id: "live-assistant",
                    role: "assistant",
                    content: liveAssistant,
                    contextIds: [],
                  }}
                  contexts={contexts}
                  onOpenContext={openContext}
                  streaming
                />
              ) : null}
              {pendingApproval ? (
                <section className="approval-request" aria-label="需要批准">
                  <div>
                    <strong>需要批准</strong>
                    <p>允许所请求的本地操作继续吗？</p>
                  </div>
                  <button type="button" onClick={() => void approve()}>
                    {approving ? "正在批准" : "批准"}
                  </button>
                </section>
              ) : null}
            </div>
          )}
          {error ? (
            <p className="chat-error" role="alert">
              {error}
            </p>
          ) : null}
        </div>

        <form className="composer" onSubmit={submit}>
          {contextComposerOpen ? (
            <div className="context-composer" aria-label="添加上下文面板">
              <label htmlFor="context-url">链接地址</label>
              <div>
                <input
                  id="context-url"
                  value={contextUrl}
                  onChange={(event) => setContextUrl(event.target.value)}
                  placeholder="https://…"
                />
                <button type="button" onClick={addLinkContext}>
                  添加链接
                </button>
              </div>
            </div>
          ) : null}
          {contexts.length ? (
            <div className="attached-contexts" aria-label="已添加上下文">
              {contexts.map((context) => (
                <button
                  type="button"
                  className="context-chip"
                  key={context.id}
                  onClick={() => openContext(context.id)}
                >
                  {context.kind === "link" ? <Link /> : <File />}
                  {context.title}
                </button>
              ))}
            </div>
          ) : null}
          <label className="sr-only" htmlFor="chat-request">
            发送消息
          </label>
          <textarea
            id="chat-request"
            value={request}
            onChange={(event) => setRequest(event.target.value)}
            onKeyDown={handleComposerKeyDown}
            placeholder="给 Codex 发送消息"
            rows={1}
          />
          <div className="composer-actions">
            <div className="composer-tools">
              <button
                type="button"
                className="icon-button"
                aria-label="添加上下文"
                title="添加上下文"
                onClick={() => setContextComposerOpen((open) => !open)}
              >
                <Plus />
              </button>
              <label className="icon-button file-picker" title="添加文件">
                <File />
                <span className="sr-only">添加文件</span>
                <input
                  type="file"
                  multiple
                  onChange={(event) => addFiles(event.target.files)}
                />
              </label>
              <span className="local-notice">
                本机 Gateway · 密钥不离开本机
              </span>
            </div>
            <div className="composer-primary-actions">
              <button
                type="submit"
                className="send-control"
                aria-label="发送"
                disabled={!request.trim() || status === "running"}
              >
                <ArrowUp />
              </button>
              {status === "running" ? (
                <button
                  type="button"
                  className="stop-control"
                  aria-label="停止生成"
                  onClick={() => void stopRun()}
                >
                  停止
                </button>
              ) : null}
            </div>
          </div>
        </form>
      </section>

      {activeContext ? (
        <aside className="context-drawer" aria-label="上下文预览">
          <header className="drawer-header">
            <div>
              <p>对话上下文</p>
              <h2>{activeContext.title}</h2>
            </div>
            <button
              type="button"
              className="icon-button"
              aria-label="关闭上下文预览"
              onClick={() => setActiveContextId(undefined)}
            >
              <Close />
            </button>
          </header>
          <div className="context-type-line">
            {activeContext.kind === "link" ? <Link /> : <File />}
            <span>{activeContext.detail}</span>
          </div>
          {activeContext.kind === "link" ? (
            <section className="link-inspector">
              <span className="link-domain">{activeContext.title}</span>
              <p>{activeContext.value}</p>
              <a href={activeContext.value} target="_blank" rel="noreferrer">
                在浏览器中打开 <ArrowUp />
              </a>
            </section>
          ) : (
            <section className="file-inspector">
              <File />
              <p>{activeContext.value}</p>
            </section>
          )}
          <section className="context-notes">
            <label htmlFor="context-notes">工作笔记</label>
            <textarea
              id="context-notes"
              value={contextNote}
              onChange={(event) => setContextNote(event.target.value)}
              placeholder="在这里记录对该上下文的判断…"
              rows={12}
            />
            <p>仅当前页面暂存</p>
          </section>
        </aside>
      ) : null}
    </main>
  );
}

function initialSession(): ConversationSession {
  const conversation = createDraftConversation();
  return {
    conversations: [conversation],
    activeConversationId: conversation.id,
  };
}

function createDraftConversation(): Conversation {
  const timestamp = now();
  return {
    id: createId("draft"),
    title: "新的对话",
    createdAt: timestamp,
    updatedAt: timestamp,
    native: false,
    messages: [],
    contexts: [],
  };
}

function conversationForView(
  conversation: {
    id: string;
    title: string;
    createdAt: string;
    updatedAt: string;
    messages: ConversationMessage[];
  },
  contexts: ContextItem[] = [],
): Conversation {
  return {
    ...conversation,
    native: true,
    messages: conversation.messages.map((message, index) => ({
      ...message,
      id: `${conversation.id}-message-${index}`,
      contextIds: [],
    })),
    contexts,
  };
}

function summaryForView(summary: ConversationSummary): Conversation {
  return {
    ...summary,
    native: true,
    messages: [],
    contexts: [],
  };
}

function mergeNativeConversations(
  current: ConversationSession,
  summaries: readonly ConversationSummary[],
): ConversationSession {
  const existing = new Map(
    current.conversations
      .filter((conversation) => conversation.native)
      .map((conversation) => [conversation.id, conversation]),
  );
  const native = summaries.map((summary) => {
    const previous = existing.get(summary.id);
    return previous
      ? { ...previous, ...summary, native: true }
      : summaryForView(summary);
  });
  const activeNative = current.conversations.find(
    (conversation) =>
      conversation.id === current.activeConversationId && conversation.native,
  );
  if (
    activeNative &&
    !native.some((conversation) => conversation.id === activeNative.id)
  ) {
    native.unshift(activeNative);
  }
  const drafts = current.conversations.filter(
    (conversation) => !conversation.native,
  );
  const conversations = [...drafts, ...native];
  const activeConversationId = conversations.some(
    (conversation) => conversation.id === current.activeConversationId,
  )
    ? current.activeConversationId
    : (conversations[0]?.id ?? createDraftConversation().id);
  return { conversations, activeConversationId };
}

function Welcome({ onSuggestion }: { onSuggestion: (value: string) => void }) {
  return (
    <section className="welcome" aria-label="开始对话">
      <Mark />
      <h2>今天想完成什么？</h2>
      <p>模型已通过本机 Gateway 连接。把任务、文件或链接放进这段对话。</p>
      <div className="suggestion-grid">
        <button
          type="button"
          onClick={() => onSuggestion("帮我梳理一个项目计划")}
        >
          <span>规划工作</span>
          <small>梳理目标、风险和下一步</small>
        </button>
        <button
          type="button"
          onClick={() => onSuggestion("为这份材料写一页摘要")}
        >
          <span>总结材料</span>
          <small>提炼重点与待确认事项</small>
        </button>
        <button
          type="button"
          onClick={() => onSuggestion("给我一个可执行的分析框架")}
        >
          <span>开始分析</span>
          <small>从清晰的问题开始</small>
        </button>
      </div>
    </section>
  );
}

function ChatMessageRow({
  message,
  contexts,
  onOpenContext,
  streaming = false,
}: {
  message: ChatMessage;
  contexts: ContextItem[];
  onOpenContext: (contextId: string) => void;
  streaming?: boolean;
}) {
  const attached = message.contextIds
    .map((id) => contexts.find((context) => context.id === id))
    .filter((context): context is ContextItem => Boolean(context));
  return (
    <article className={`chat-message ${message.role}`}>
      {message.role === "assistant" ? <Mark /> : null}
      <div className="message-body">
        {message.role === "assistant" ? (
          <p className="assistant-name">
            Codex{" "}
            {streaming ? (
              <span className="typing-dot" aria-label="正在回答" />
            ) : null}
          </p>
        ) : null}
        <p>{message.content}</p>
        {attached.length ? (
          <div className="message-contexts" aria-label="消息上下文">
            {attached.map((context) => (
              <button
                type="button"
                key={context.id}
                onClick={() => onOpenContext(context.id)}
              >
                {context.kind === "link" ? <Link /> : <File />}
                <span>{context.title}</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </article>
  );
}

function safeHttpUrl(value: string): string | undefined {
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

function formatFileSize(size: number): string {
  if (size < 1_024) {
    return `${size} B`;
  }
  if (size < 1_024 * 1_024) {
    return `${Math.round(size / 1_024)} KB`;
  }
  return `${Math.round(size / (1_024 * 1_024))} MB`;
}

function relativeTime(timestamp: string): string {
  const elapsed = Math.max(0, Date.now() - Date.parse(timestamp));
  if (elapsed < 60_000) {
    return "现在";
  }
  if (elapsed < 3_600_000) {
    return `${Math.floor(elapsed / 60_000)} 分钟前`;
  }
  if (elapsed < 86_400_000) {
    return `${Math.floor(elapsed / 3_600_000)} 小时前`;
  }
  return new Intl.DateTimeFormat("zh-CN", {
    month: "numeric",
    day: "numeric",
  }).format(new Date(timestamp));
}

function titleForConversation(request: string): string {
  const compact = request.replace(/\s+/gu, " ").trim();
  if (!compact) {
    return "新的对话";
  }
  return compact.length > 28 ? `${compact.slice(0, 28)}…` : compact;
}

function now(): string {
  return new Date().toISOString();
}

function createId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}`;
}

function Mark() {
  return (
    <span className="mark" aria-hidden="true">
      ✦
    </span>
  );
}

function Plus() {
  return <span aria-hidden="true">＋</span>;
}

function Chevron() {
  return (
    <span className="chevron" aria-hidden="true">
      ⌄
    </span>
  );
}

function More() {
  return (
    <span className="more" aria-hidden="true">
      •••
    </span>
  );
}

function Link() {
  return (
    <span className="small-icon" aria-hidden="true">
      ↗
    </span>
  );
}

function File() {
  return (
    <span className="small-icon" aria-hidden="true">
      ▱
    </span>
  );
}

function Close() {
  return <span aria-hidden="true">×</span>;
}

function ArrowUp() {
  return <span aria-hidden="true">↑</span>;
}
