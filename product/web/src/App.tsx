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
  addProject,
  approveRun,
  archiveConversation,
  deleteConversation,
  getProjectCapabilities,
  getRuntimeInfo,
  interruptRun,
  listConversations,
  loadProductState,
  organizeConversation,
  readConversation,
  removeProject,
  reorderProjects,
  renameConversation,
  selectConversation as persistConversationSelection,
  selectProject,
  setMcpServerEnabled,
  startRun,
  updateProject,
  type ConversationMessage,
  type ConversationSummary,
  type ProductState,
  type ProjectCapabilities,
  type RunAttachment,
  type RuntimeInfo,
} from "./api.js";
import { ProjectSidebar } from "./ProjectSidebar.js";
import { MarkdownMessage } from "./MarkdownMessage.js";
import { streamRunEvents } from "./run-stream.js";
import { WorkspacePane } from "./WorkspacePane.js";
import {
  SettingsDialog,
  type ReasoningPreference,
  type SettingsSection,
} from "./SettingsDialog.js";
import "./styles.css";

type RunStatus = "idle" | "running" | "completed" | "failed" | "cancelled";
type AgentActivityUpdate = Extract<
  BrowserVisibleRunEvent,
  { type: "activity.updated" }
>;
type AgentActivity = AgentActivityUpdate & { output: string };
type ApprovalAudit = Extract<
  BrowserVisibleRunEvent,
  { type: "approval.resolved" }
>;
type RunPlan = Extract<
  BrowserVisibleRunEvent,
  { type: "plan.updated" }
>["steps"];

type ChatMessage = ConversationMessage & {
  id: string;
  contextIds: string[];
};

type ContextItem = {
  id: string;
  kind: "file" | "image" | "link";
  title: string;
  detail: string;
  value: string;
  mimeType?: string;
  pending: boolean;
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
  const [lastRequest, setLastRequest] = useState("");
  const [liveAssistant, setLiveAssistant] = useState("");
  const [runId, setRunId] = useState<string>();
  const [status, setStatus] = useState<RunStatus>("idle");
  const [error, setError] = useState<string>();
  const [operationNotice, setOperationNotice] = useState<string>();
  const [pendingApproval, setPendingApproval] =
    useState<Extract<BrowserVisibleRunEvent, { type: "approval.requested" }>>();
  const [activities, setActivities] = useState<AgentActivity[]>([]);
  const [approvalHistory, setApprovalHistory] = useState<ApprovalAudit[]>([]);
  const [plan, setPlan] = useState<RunPlan>([]);
  const [approving, setApproving] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [productState, setProductState] = useState<ProductState>({
    projects: [],
    selectedProjectId: "",
    selectedConversationIds: {},
    conversations: {},
  });
  const [conversationLists, setConversationLists] = useState<
    Record<string, ConversationSummary[]>
  >({});
  const [runtimeInfo, setRuntimeInfo] = useState<RuntimeInfo>();
  const [capabilities, setCapabilities] = useState<ProjectCapabilities>();
  const [capabilitiesLoading, setCapabilitiesLoading] = useState(false);
  const [capabilitiesError, setCapabilitiesError] = useState<string>();
  const [selectedSkill, setSelectedSkill] = useState("");
  const [reasoningEffort, setReasoningEffort] = useState<ReasoningPreference>(
    () => loadPreferences().reasoningEffort,
  );
  const [permissionProfile, setPermissionProfile] = useState(
    () => loadPreferences().permissionProfile,
  );
  const [settingsSection, setSettingsSection] = useState<SettingsSection>();
  const [changingMcp, setChangingMcp] = useState<string>();
  const [conversationMenuOpen, setConversationMenuOpen] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [deleteArmed, setDeleteArmed] = useState(false);
  const [contextComposerOpen, setContextComposerOpen] = useState(false);
  const [contextUrl, setContextUrl] = useState("");
  const [activeContextId, setActiveContextId] = useState<string>();
  const [contextNote, setContextNote] = useState("");
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const stopStreamsByRun = useRef(new Map<string, () => void>());
  const liveAssistantsByConversation = useRef(new Map<string, string>());
  const runBindings = useRef(
    new Map<string, { conversationId: string; projectId: string }>(),
  );
  const runIdsByConversation = useRef(new Map<string, string>());
  const approvalsByConversation = useRef(
    new Map<
      string,
      Extract<BrowserVisibleRunEvent, { type: "approval.requested" }>
    >(),
  );
  const activitiesByConversation = useRef(new Map<string, AgentActivity[]>());
  const approvalHistoryByConversation = useRef(
    new Map<string, ApprovalAudit[]>(),
  );
  const plansByConversation = useRef(new Map<string, RunPlan>());
  const messagesScroll = useRef<HTMLDivElement>(null);
  const composerForm = useRef<HTMLFormElement>(null);
  const activeConversationIdRef = useRef("");
  const shouldAutoScroll = useRef(true);

  const activeConversation = useMemo(
    () =>
      session.conversations.find(
        (conversation) => conversation.id === session.activeConversationId,
      ) ?? session.conversations[0],
    [session],
  );
  const messages = activeConversation?.messages ?? [];
  const contexts = activeConversation?.contexts ?? [];
  const pendingContexts = contexts.filter(({ pending }) => pending);
  const activeProject = productState.projects.find(
    ({ id }) => id === productState.selectedProjectId,
  );
  const activeContext = useMemo(
    () => contexts.find((context) => context.id === activeContextId),
    [activeContextId, contexts],
  );

  useEffect(() => {
    void initializeWorkbench();
  }, []);
  useEffect(
    () => () => {
      for (const stop of stopStreamsByRun.current.values()) stop();
      stopStreamsByRun.current.clear();
    },
    [],
  );
  useEffect(() => {
    if (!operationNotice || operationNotice.startsWith("正在")) return;
    const timeout = window.setTimeout(
      () => setOperationNotice(undefined),
      1800,
    );
    return () => window.clearTimeout(timeout);
  }, [operationNotice]);
  useEffect(() => {
    activeConversationIdRef.current = activeConversation?.id ?? "";
  }, [activeConversation?.id]);
  useEffect(() => {
    window.localStorage.setItem(
      "ews-runtime.preferences",
      JSON.stringify({ reasoningEffort, permissionProfile }),
    );
  }, [reasoningEffort, permissionProfile]);
  useEffect(() => {
    const scrollable = messagesScroll.current;
    if (scrollable && shouldAutoScroll.current) {
      scrollable.scrollTop = scrollable.scrollHeight;
    }
  }, [
    messages,
    liveAssistant,
    pendingApproval,
    activities,
    approvalHistory,
    plan,
  ]);
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      const modifier = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      if (modifier && key === "n") {
        event.preventDefault();
        startNewChat();
        return;
      }
      if (modifier && key === ",") {
        event.preventDefault();
        setSettingsSection("settings");
        return;
      }
      if (modifier && event.shiftKey && key === "e") {
        event.preventDefault();
        setActiveContextId(undefined);
        setWorkspaceOpen((open) => !open);
        return;
      }
      if (event.key === "Escape") {
        setAccountMenuOpen(false);
        setContextComposerOpen(false);
        setConversationMenuOpen(false);
        setSettingsSection(undefined);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  useEffect(() => {
    return window.ewsDesktop?.onCommand((command) => {
      if (command === "newConversation") {
        startNewChat();
      } else if (command === "settings") {
        setSettingsSection("settings");
      } else {
        setActiveContextId(undefined);
        setWorkspaceOpen((open) => !open);
      }
    });
  }, []);
  useEffect(() => {
    return window.ewsDesktop?.onDeepLink((conversationId) => {
      void openDeepLinkedConversation(conversationId);
    });
  }, [productState.projects]);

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
    if (
      !content ||
      status === "running" ||
      !activeConversation ||
      !activeProject
    ) {
      return;
    }

    setError(undefined);
    setPendingApproval(undefined);
    setActivities([]);
    setPlan([]);
    setStatus("running");
    setRequest("");
    setLastRequest(content);
    setLiveAssistant("");

    const conversationId = activeConversation.id;
    const attachments = pendingContexts.map(runAttachmentFromContext);
    activitiesByConversation.current.set(conversationId, []);
    plansByConversation.current.set(conversationId, []);
    liveAssistantsByConversation.current.set(conversationId, "");
    const userMessage: ChatMessage = {
      id: createId("message"),
      role: "user",
      content,
      contextIds: pendingContexts.map((context) => context.id),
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
        projectId: activeProject.id,
        request: content,
        ...(activeConversation.native
          ? { conversationId: activeConversation.id }
          : {}),
        ...(attachments.length ? { attachments } : {}),
        ...(selectedSkill ? { skillName: selectedSkill } : {}),
        ...(reasoningEffort === "providerDefault" ? {} : { reasoningEffort }),
        ...(permissionProfile ? { permissionProfile } : {}),
      });
      replaceConversation(conversationId, (conversation) => ({
        ...conversation,
        contexts: conversation.contexts.map((context) =>
          context.pending ? { ...context, pending: false } : context,
        ),
      }));
      if (!activeConversation.native) {
        activeConversationIdRef.current = run.conversationId;
        liveAssistantsByConversation.current.delete(conversationId);
        liveAssistantsByConversation.current.set(run.conversationId, "");
        await persistConversationSelection(
          activeProject.id,
          run.conversationId,
        );
        setProductState((current) => ({
          ...current,
          selectedConversationIds: {
            ...current.selectedConversationIds,
            [activeProject.id]: run.conversationId,
          },
        }));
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
      runIdsByConversation.current.set(run.conversationId, run.runId);
      runBindings.current.set(run.runId, {
        conversationId: run.conversationId,
        projectId: activeProject.id,
      });
      const stop = streamRunEvents(
        run.runId,
        (nextEvent) => handleRunEvent(nextEvent),
        (message, fatal) => handleStreamError(run.runId, message, fatal),
      );
      stopStreamsByRun.current.set(run.runId, stop);
      void refreshNativeConversations(activeProject.id);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "无法启动对话。");
      setStatus("failed");
    }
  }

  function handleRunEvent(event: BrowserVisibleRunEvent): void {
    const binding = runBindings.current.get(event.runId);
    if (!binding) return;
    const { conversationId, projectId } = binding;
    if (conversationId === activeConversationIdRef.current) {
      setError(undefined);
    }
    if (event.type === "assistant.delta") {
      const response =
        (liveAssistantsByConversation.current.get(conversationId) ?? "") +
        event.delta;
      liveAssistantsByConversation.current.set(conversationId, response);
      if (conversationId === activeConversationIdRef.current) {
        setLiveAssistant(response);
      }
      return;
    }
    if (event.type === "activity.updated") {
      const current =
        activitiesByConversation.current.get(conversationId) ?? [];
      const existingIndex = current.findIndex(
        ({ activityId }) => activityId === event.activityId,
      );
      const next =
        existingIndex < 0
          ? [...current, { ...event, output: "" }]
          : current.map((activity, index) =>
              index === existingIndex
                ? { ...event, output: activity.output }
                : activity,
            );
      activitiesByConversation.current.set(conversationId, next);
      if (conversationId === activeConversationIdRef.current) {
        setActivities(next);
      }
      return;
    }
    if (event.type === "plan.updated") {
      plansByConversation.current.set(conversationId, event.steps);
      if (conversationId === activeConversationIdRef.current) {
        setPlan(event.steps);
      }
      return;
    }
    if (event.type === "activity.output") {
      const current =
        activitiesByConversation.current.get(conversationId) ?? [];
      const next = current.map((activity) =>
        activity.activityId === event.activityId
          ? {
              ...activity,
              output: `${activity.output}${event.delta}`.slice(-32 * 1024),
            }
          : activity,
      );
      activitiesByConversation.current.set(conversationId, next);
      if (conversationId === activeConversationIdRef.current) {
        setActivities(next);
      }
      return;
    }
    if (event.type === "approval.requested") {
      approvalsByConversation.current.set(conversationId, event);
      if (conversationId === activeConversationIdRef.current) {
        setPendingApproval(event);
      }
      return;
    }
    if (event.type === "approval.resolved") {
      approvalsByConversation.current.delete(conversationId);
      const next = [
        ...(approvalHistoryByConversation.current.get(conversationId) ?? []),
        event,
      ].slice(-20);
      approvalHistoryByConversation.current.set(conversationId, next);
      if (conversationId === activeConversationIdRef.current) {
        setPendingApproval(undefined);
        setApprovalHistory(next);
      }
      return;
    }
    if (event.type !== "run.completed") {
      return;
    }

    const response = (
      liveAssistantsByConversation.current.get(conversationId) ?? ""
    ).trim();
    runIdsByConversation.current.delete(conversationId);
    approvalsByConversation.current.delete(conversationId);
    liveAssistantsByConversation.current.delete(conversationId);
    runBindings.current.delete(event.runId);
    stopStreamsByRun.current.delete(event.runId);
    if (response) {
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
    if (conversationId === activeConversationIdRef.current) {
      setLiveAssistant("");
      setStatus(event.status);
      setRunId(undefined);
    }
    void refreshNativeConversations(projectId);
    if (event.status === "completed") {
      void reconcileCompletedConversation(projectId, conversationId);
      void window.ewsDesktop?.notify({
        title: "EWS-runtime",
        body: "任务已完成",
      });
    }
    if (
      event.status === "failed" &&
      conversationId === activeConversationIdRef.current
    ) {
      setError("模型没有完成这次回答，请稍后重试。");
    }
  }

  function handleStreamError(
    failedRunId: string,
    message: string,
    fatal: boolean,
  ): void {
    const binding = runBindings.current.get(failedRunId);
    if (
      !binding ||
      binding.conversationId !== activeConversationIdRef.current
    ) {
      return;
    }
    setError(message);
    if (fatal) setStatus("failed");
  }

  async function respondToApproval(
    decision: "accept" | "acceptForSession" | "decline",
  ): Promise<void> {
    if (!runId || !pendingApproval) {
      return;
    }
    setApproving(true);
    setError(undefined);
    try {
      await approveRun(runId, pendingApproval.approvalId, decision);
      approvalsByConversation.current.delete(activeConversationIdRef.current);
      setPendingApproval(undefined);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "无法提交批准。");
    } finally {
      setApproving(false);
    }
  }

  function startNewChat(): void {
    const conversation = createDraftConversation();
    setSession((current) => ({
      conversations: [conversation, ...current.conversations],
      activeConversationId: conversation.id,
    }));
    resetConversationView();
  }

  async function openProjectConversation(
    projectId: string,
    conversationId: string,
  ): Promise<void> {
    resetConversationView();
    try {
      if (projectId !== productState.selectedProjectId) {
        await selectProject(projectId);
      }
      await persistConversationSelection(projectId, conversationId);
      const summaries = conversationLists[projectId] ?? [];
      const conversation = await readConversation(projectId, conversationId);
      setProductState((current) => ({
        ...current,
        selectedProjectId: projectId,
        selectedConversationIds: {
          ...current.selectedConversationIds,
          [projectId]: conversationId,
        },
      }));
      if (projectId !== productState.selectedProjectId) {
        void refreshCapabilities(projectId);
      }
      setSession({
        activeConversationId: conversation.id,
        conversations: summaries.map((summary) =>
          summary.id === conversation.id
            ? conversationForView(conversation)
            : summaryForView(summary),
        ),
      });
      const backgroundRunId = runIdsByConversation.current.get(conversationId);
      setRunId(backgroundRunId);
      setLiveAssistant(
        liveAssistantsByConversation.current.get(conversationId) ?? "",
      );
      setPendingApproval(approvalsByConversation.current.get(conversationId));
      setActivities(activitiesByConversation.current.get(conversationId) ?? []);
      setApprovalHistory(
        approvalHistoryByConversation.current.get(conversationId) ?? [],
      );
      setPlan(plansByConversation.current.get(conversationId) ?? []);
      setStatus(
        backgroundRunId
          ? "running"
          : conversation.status === "failed"
            ? "failed"
            : conversation.status === "stopped"
              ? "cancelled"
              : "idle",
      );
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "无法读取此 Codex 对话。",
      );
    }
  }

  function resetConversationView(): void {
    setRequest("");
    setLiveAssistant("");
    setRunId(undefined);
    setStatus("idle");
    setError(undefined);
    setPendingApproval(undefined);
    setActivities([]);
    setApprovalHistory([]);
    setPlan([]);
    setActiveContextId(undefined);
    setContextComposerOpen(false);
    setConversationMenuOpen(false);
    setEditingTitle(false);
    setDeleteArmed(false);
    shouldAutoScroll.current = true;
  }

  function beginRename(): void {
    if (!activeConversation || !activeProject) {
      return;
    }
    setTitleDraft(activeConversation.title);
    setEditingTitle(true);
    setConversationMenuOpen(false);
  }

  async function commitTitle(): Promise<void> {
    if (!activeConversation || !activeProject) {
      return;
    }
    const title = titleForConversation(titleDraft);
    try {
      if (activeConversation.native) {
        await renameConversation(
          activeProject.id,
          activeConversation.id,
          title,
        );
      }
      replaceConversation(activeConversation.id, (conversation) => ({
        ...conversation,
        title,
        updatedAt: now(),
      }));
      if (activeProject) {
        setConversationLists((current) => ({
          ...current,
          [activeProject.id]: (current[activeProject.id] ?? []).map(
            (conversation) =>
              conversation.id === activeConversation.id
                ? { ...conversation, title, updatedAt: now() }
                : conversation,
          ),
        }));
      }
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
    if (!activeConversation || !activeProject || status === "running") {
      return;
    }
    try {
      if (activeConversation.native) {
        await archiveConversation(activeProject.id, activeConversation.id);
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
      if (activeProject) {
        void refreshNativeConversations(activeProject.id);
      }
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
    if (pendingContexts.length >= 8) {
      setError("每次最多发送 8 个文件或链接上下文。");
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
      pending: true,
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

  async function addFiles(files: FileList | null): Promise<void> {
    if (!files?.length || !activeConversation) {
      return;
    }
    const conversationId = activeConversation.id;
    const available = 8 - pendingContexts.length;
    if (available <= 0) {
      setError("每次最多发送 8 个文件或链接上下文。");
      return;
    }
    try {
      const additions = await Promise.all(
        Array.from(files).slice(0, available).map(contextFromLocalFile),
      );
      replaceConversation(conversationId, (conversation) => ({
        ...conversation,
        updatedAt: now(),
        contexts: [...conversation.contexts, ...additions],
      }));
      setError(
        files.length > available
          ? `仅添加了前 ${available} 个文件；每次最多发送 8 个上下文。`
          : undefined,
      );
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "无法读取所选本地文件。",
      );
    }
  }

  function openContext(contextId: string): void {
    setWorkspaceOpen(false);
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

  async function initializeWorkbench(): Promise<void> {
    try {
      const [state, runtime] = await Promise.all([
        loadProductState(),
        getRuntimeInfo(),
      ]);
      const entries = await Promise.all(
        state.projects.map(
          async (project) =>
            [project.id, await listConversations(project.id)] as const,
        ),
      );
      const lists = Object.fromEntries(entries);
      setProductState(state);
      setRuntimeInfo(runtime);
      setConversationLists(lists);
      void refreshCapabilities(state.selectedProjectId);
      const selected = lists[state.selectedProjectId] ?? [];
      const selectedConversationId =
        state.selectedConversationIds[state.selectedProjectId];
      setSession(sessionForProject(selected, selectedConversationId));
      if (
        selectedConversationId &&
        selected.some(({ id }) => id === selectedConversationId)
      ) {
        await openInitialConversation(
          state.selectedProjectId,
          selectedConversationId,
          selected,
        );
      }
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "无法加载 EWS-runtime。",
      );
    }
  }

  async function openInitialConversation(
    projectId: string,
    conversationId: string,
    summaries: ConversationSummary[],
  ): Promise<void> {
    try {
      const conversation = await readConversation(projectId, conversationId);
      setSession({
        activeConversationId: conversationId,
        conversations: summaries.map((summary) =>
          summary.id === conversationId
            ? conversationForView(conversation)
            : summaryForView(summary),
        ),
      });
      const activeRunId = summaries.find(
        ({ id }) => id === conversationId,
      )?.activeRunId;
      if (activeRunId) {
        runIdsByConversation.current.set(conversationId, activeRunId);
        runBindings.current.set(activeRunId, { conversationId, projectId });
        liveAssistantsByConversation.current.set(conversationId, "");
        setRunId(activeRunId);
        setStatus("running");
        const stop = streamRunEvents(
          activeRunId,
          handleRunEvent,
          (message, fatal) => handleStreamError(activeRunId, message, fatal),
        );
        stopStreamsByRun.current.set(activeRunId, stop);
      } else {
        setStatus(
          conversation.status === "failed"
            ? "failed"
            : conversation.status === "stopped"
              ? "cancelled"
              : "idle",
        );
      }
      setActivities(activitiesByConversation.current.get(conversationId) ?? []);
      setApprovalHistory(
        approvalHistoryByConversation.current.get(conversationId) ?? [],
      );
      setPlan(plansByConversation.current.get(conversationId) ?? []);
    } catch {
      setProductState((current) => ({
        ...current,
        selectedConversationIds: {
          ...current.selectedConversationIds,
          [projectId]: "",
        },
      }));
    }
  }

  async function refreshNativeConversations(projectId: string): Promise<void> {
    try {
      const summaries = await listConversations(projectId);
      setConversationLists((current) => ({
        ...current,
        [projectId]: summaries,
      }));
      if (projectId === productState.selectedProjectId) {
        setSession((current) => mergeNativeConversations(current, summaries));
      }
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "无法加载 Codex 对话历史。",
      );
    }
  }

  async function openDeepLinkedConversation(
    conversationId: string,
  ): Promise<void> {
    for (const project of productState.projects) {
      const summaries = await listConversations(project.id);
      setConversationLists((current) => ({
        ...current,
        [project.id]: summaries,
      }));
      if (summaries.some(({ id }) => id === conversationId)) {
        await openProjectConversation(project.id, conversationId);
        return;
      }
    }
    setError("深链接对应的对话不在当前可信项目中。");
  }

  async function refreshCapabilities(projectId: string): Promise<void> {
    if (!projectId) {
      setCapabilities(undefined);
      setCapabilitiesError(undefined);
      setCapabilitiesLoading(false);
      setSelectedSkill("");
      return;
    }
    setCapabilitiesLoading(true);
    setCapabilitiesError(undefined);
    try {
      const next = await getProjectCapabilities(projectId);
      setCapabilities(next);
      setSelectedSkill((current) =>
        next.skills.some((skill) => skill.name === current && skill.enabled)
          ? current
          : "",
      );
      setPermissionProfile((current) =>
        next.permissionProfiles.some(
          (profile) => profile.id === current && profile.allowed,
        )
          ? current
          : "",
      );
    } catch (caught) {
      setCapabilities(undefined);
      setCapabilitiesError(
        caught instanceof Error ? caught.message : "无法读取项目能力。",
      );
    } finally {
      setCapabilitiesLoading(false);
    }
  }

  async function toggleMcpServer(
    server: ProjectCapabilities["mcpServers"][number],
  ): Promise<void> {
    if (!activeProject) return;
    setChangingMcp(server.name);
    setCapabilitiesError(undefined);
    try {
      await setMcpServerEnabled(activeProject.id, server.name, !server.enabled);
      await refreshCapabilities(activeProject.id);
    } catch (caught) {
      setCapabilitiesError(
        caught instanceof Error ? caught.message : "无法更新 MCP server。",
      );
    } finally {
      setChangingMcp(undefined);
    }
  }

  async function reloadProductState(): Promise<ProductState> {
    const state = await loadProductState();
    setProductState(state);
    return state;
  }

  async function addLocalProject(cwd: string): Promise<void> {
    setOperationNotice("正在添加项目…");
    try {
      const project = await addProject({ cwd });
      const state = await reloadProductState();
      const summaries = await listConversations(project.id);
      setConversationLists((current) => ({
        ...current,
        [project.id]: summaries,
      }));
      setSession(sessionForProject(summaries));
      setProductState({ ...state, selectedProjectId: project.id });
      void refreshCapabilities(project.id);
      setError(undefined);
      setOperationNotice("项目已添加");
    } catch (caught) {
      setOperationNotice(undefined);
      setError(caught instanceof Error ? caught.message : "无法添加项目。");
    }
  }

  async function chooseProject(projectId: string): Promise<void> {
    if (projectId === productState.selectedProjectId) {
      return;
    }
    try {
      await selectProject(projectId);
      const summaries =
        conversationLists[projectId] ?? (await listConversations(projectId));
      const selectedConversationId =
        productState.selectedConversationIds[projectId];
      setProductState((current) => ({
        ...current,
        selectedProjectId: projectId,
      }));
      setConversationLists((current) => ({
        ...current,
        [projectId]: summaries,
      }));
      resetConversationView();
      setSession(sessionForProject(summaries, selectedConversationId));
      void refreshCapabilities(projectId);
      if (
        selectedConversationId &&
        summaries.some(({ id }) => id === selectedConversationId)
      ) {
        await openInitialConversation(
          projectId,
          selectedConversationId,
          summaries,
        );
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "无法切换项目。");
    }
  }

  async function toggleProject(
    projectId: string,
    expanded: boolean,
  ): Promise<void> {
    setOperationNotice("正在保存项目状态…");
    try {
      await updateProject(projectId, { expanded });
      setProductState((current) => ({
        ...current,
        projects: current.projects.map((project) =>
          project.id === projectId ? { ...project, expanded } : project,
        ),
      }));
      setOperationNotice("项目状态已保存");
    } catch (caught) {
      setOperationNotice(undefined);
      setError(caught instanceof Error ? caught.message : "无法更新项目。");
    }
  }

  async function renameProjectRecord(
    projectId: string,
    name: string,
  ): Promise<void> {
    setOperationNotice("正在重命名项目…");
    try {
      await updateProject(projectId, { name });
      await reloadProductState();
      setOperationNotice("项目已重命名");
    } catch (caught) {
      setOperationNotice(undefined);
      setError(caught instanceof Error ? caught.message : "无法重命名项目。");
    }
  }

  async function removeProjectRecord(projectId: string): Promise<void> {
    setOperationNotice("正在从侧栏移除项目…");
    try {
      await removeProject(projectId);
      const state = await reloadProductState();
      setConversationLists((current) => {
        const next = { ...current };
        delete next[projectId];
        return next;
      });
      if (!state.selectedProjectId) {
        resetConversationView();
        setSession(initialSession());
        setCapabilities(undefined);
        setCapabilitiesError(undefined);
        setSelectedSkill("");
        setWorkspaceOpen(false);
        setOperationNotice("项目已从侧栏移除，本地文件未删除");
        return;
      }
      const summaries =
        conversationLists[state.selectedProjectId] ??
        (await listConversations(state.selectedProjectId));
      setSession(
        sessionForProject(
          summaries,
          state.selectedConversationIds[state.selectedProjectId],
        ),
      );
      setOperationNotice("项目已从侧栏移除，本地文件未删除");
    } catch (caught) {
      setOperationNotice(undefined);
      setError(caught instanceof Error ? caught.message : "无法移除项目。");
    }
  }

  async function reorderProjectRecords(projectIds: string[]): Promise<void> {
    const previous = productState.projects;
    const byId = new Map(previous.map((project) => [project.id, project]));
    setProductState((current) => ({
      ...current,
      projects: projectIds.map((id) => byId.get(id)!),
    }));
    try {
      setOperationNotice("正在保存项目排序…");
      await reorderProjects(projectIds);
      setOperationNotice("项目排序已保存");
    } catch (caught) {
      setOperationNotice(undefined);
      setProductState((current) => ({ ...current, projects: previous }));
      setError(caught instanceof Error ? caught.message : "无法排序项目。");
    }
  }

  async function renameThreadRecord(
    conversationId: string,
    title: string,
  ): Promise<void> {
    if (!activeProject) return;
    setOperationNotice("正在重命名对话…");
    try {
      await renameConversation(activeProject.id, conversationId, title);
      if (activeProject) await refreshNativeConversations(activeProject.id);
      setOperationNotice("对话已重命名");
    } catch (caught) {
      setOperationNotice(undefined);
      setError(caught instanceof Error ? caught.message : "无法重命名对话。");
    }
  }

  async function removeThreadRecord(
    conversationId: string,
    mode: "archive" | "delete",
  ): Promise<void> {
    if (!activeProject) return;
    setOperationNotice(mode === "archive" ? "正在归档对话…" : "正在删除对话…");
    try {
      await (mode === "archive"
        ? archiveConversation(activeProject.id, conversationId)
        : deleteConversation(activeProject.id, conversationId));
      const state = await reloadProductState();
      if (activeProject) {
        const remaining = (conversationLists[activeProject.id] ?? []).filter(
          ({ id }) => id !== conversationId,
        );
        setConversationLists((current) => ({
          ...current,
          [activeProject.id]: remaining,
        }));
        await refreshNativeConversations(activeProject.id);
        if (activeConversation?.id === conversationId) {
          setSession(sessionForProject(remaining));
        }
      }
      setProductState(state);
      setOperationNotice(mode === "archive" ? "对话已归档" : "对话已删除");
    } catch (caught) {
      setOperationNotice(undefined);
      setError(caught instanceof Error ? caught.message : "无法移除对话。");
    }
  }

  async function pinThread(
    conversationId: string,
    pinned: boolean,
    order: number,
  ): Promise<void> {
    if (!activeProject) return;
    setOperationNotice("正在保存置顶状态…");
    try {
      await organizeConversation(activeProject.id, conversationId, {
        pinned,
        order,
      });
      await reloadProductState();
      setOperationNotice("置顶状态已保存");
    } catch (caught) {
      setOperationNotice(undefined);
      setError(caught instanceof Error ? caught.message : "无法置顶对话。");
    }
  }

  async function reorderThreads(
    projectId: string,
    conversationIds: string[],
  ): Promise<void> {
    setOperationNotice("正在保存对话排序…");
    try {
      await Promise.all(
        conversationIds.map((conversationId, order) =>
          organizeConversation(projectId, conversationId, {
            pinned: productState.conversations[conversationId]?.pinned ?? false,
            order,
          }),
        ),
      );
      await reloadProductState();
      setOperationNotice("对话排序已保存");
    } catch (caught) {
      setOperationNotice(undefined);
      setError(caught instanceof Error ? caught.message : "无法排序对话。");
    }
  }

  async function reconcileCompletedConversation(
    projectId: string,
    conversationId: string,
  ): Promise<void> {
    try {
      const conversation = await readConversation(projectId, conversationId);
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
    <main
      className={
        activeContext
          ? "app-shell with-context"
          : workspaceOpen
            ? "app-shell with-workspace"
            : "app-shell"
      }
    >
      {operationNotice ? (
        <div className="operation-notice" role="status" aria-live="polite">
          {operationNotice}
        </div>
      ) : null}
      <aside className="left-rail" aria-label="EWS-runtime 导航">
        <button type="button" className="native-entry">
          <Mark />
          <span>EWS-runtime</span>
          <Chevron />
        </button>

        <button type="button" className="new-chat" onClick={startNewChat}>
          <Plus />
          <span>新建对话</span>
          <kbd>⌘ K</kbd>
        </button>

        <ProjectSidebar
          projects={productState.projects}
          conversations={conversationLists}
          organization={productState.conversations}
          selectedProjectId={productState.selectedProjectId}
          selectedConversationId={
            activeConversation?.native ? activeConversation.id : undefined
          }
          onAddProject={addLocalProject}
          onArchiveConversation={(conversationId) =>
            removeThreadRecord(conversationId, "archive")
          }
          onDeleteConversation={(conversationId) =>
            removeThreadRecord(conversationId, "delete")
          }
          onNewConversation={startNewChat}
          onPinConversation={pinThread}
          onRemoveProject={removeProjectRecord}
          onRenameConversation={renameThreadRecord}
          onRenameProject={renameProjectRecord}
          onReorderConversations={reorderThreads}
          onReorderProjects={reorderProjectRecords}
          onSelectConversation={openProjectConversation}
          onSelectProject={chooseProject}
          onToggleProject={toggleProject}
        />

        <div className="rail-spacer" />
        <div className="account-area">
          {accountMenuOpen ? (
            <div className="account-menu" role="menu" aria-label="账户菜单">
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setSettingsSection("usage");
                  setAccountMenuOpen(false);
                }}
              >
                用量
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setSettingsSection("settings");
                  setAccountMenuOpen(false);
                }}
              >
                设置
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setSettingsSection("help");
                  setAccountMenuOpen(false);
                }}
              >
                帮助与反馈
              </button>
              <hr />
              <button type="button" role="menuitem" disabled>
                退出登录 · 尚未接入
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
            <span className="header-project">
              {activeProject?.name ??
                (productState.projects.length === 0
                  ? "尚未添加项目"
                  : "正在加载项目")}
            </span>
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
            <button
              type="button"
              className="icon-button workspace-toggle"
              aria-label={workspaceOpen ? "关闭项目工作区" : "打开项目工作区"}
              aria-expanded={workspaceOpen}
              title="项目文件与 Changes"
              disabled={!activeProject}
              onClick={() => {
                setActiveContextId(undefined);
                setWorkspaceOpen((open) => !open);
              }}
            >
              <File />
            </button>
            <span
              className={`model-status status-${status}`}
              title={
                runtimeInfo
                  ? `${runtimeInfo.runtime} · ${runtimeInfo.modelProvider} · 推理 ${runtimeInfo.reasoningEffort} · ${runtimeInfo.status} · ${runtimeInfo.version}`
                  : "正在读取 runtime 状态"
              }
            >
              <span aria-hidden="true" />
              {status === "running"
                ? `正在回答 · ${runtimeInfo?.modelDisplayName ?? "模型"}`
                : (runtimeInfo?.modelDisplayName ?? "正在连接模型")}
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

        <div
          className="messages-scroll"
          ref={messagesScroll}
          onScroll={(event) => {
            const target = event.currentTarget;
            shouldAutoScroll.current =
              target.scrollHeight - target.scrollTop - target.clientHeight < 80;
          }}
        >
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
                  assistantName={runtimeInfo?.modelDisplayName ?? "模型"}
                />
              ))}
              {plan.length ? (
                <section className="run-plan" aria-label="任务计划">
                  <p>任务计划</p>
                  <ol>
                    {plan.map((item, index) => (
                      <li
                        className={`plan-${item.status}`}
                        key={`${index}-${item.step}`}
                      >
                        <span aria-hidden="true" />
                        <span>{item.step}</span>
                      </li>
                    ))}
                  </ol>
                </section>
              ) : null}
              {activities.length ? (
                <section className="activity-timeline" aria-label="执行过程">
                  <p className="activity-heading">执行过程</p>
                  <ul>
                    {activities.map((activity) => (
                      <li
                        className={`activity-${activity.status}`}
                        key={activity.activityId}
                      >
                        <span aria-hidden="true" />
                        <div>
                          <span>{activity.label}</span>
                          {activity.command ? (
                            <code className="activity-command">
                              {activity.command}
                            </code>
                          ) : null}
                          {activity.cwd ||
                          activity.exitCode !== undefined ||
                          activity.durationMs !== undefined ? (
                            <small className="activity-metadata">
                              {activity.cwd ? (
                                <span>{activity.cwd}</span>
                              ) : null}
                              {activity.exitCode !== undefined ? (
                                <span>退出码 {activity.exitCode}</span>
                              ) : null}
                              {activity.durationMs !== undefined ? (
                                <span>
                                  {formatDuration(activity.durationMs)}
                                </span>
                              ) : null}
                            </small>
                          ) : null}
                          {activity.fileChanges?.length ? (
                            <div className="activity-file-changes" role="list">
                              {activity.fileChanges.map((change) => (
                                <span
                                  role="listitem"
                                  key={`${change.operation}-${change.path}-${change.destination ?? ""}`}
                                >
                                  {formatFileChange(change)}
                                </span>
                              ))}
                            </div>
                          ) : null}
                          {activity.output ? (
                            <details className="activity-output">
                              <summary>终端输出</summary>
                              <pre>{activity.output}</pre>
                            </details>
                          ) : null}
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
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
                  assistantName={runtimeInfo?.modelDisplayName ?? "模型"}
                  streaming
                />
              ) : null}
              {pendingApproval ? (
                <section className="approval-request" aria-label="需要批准">
                  <div className="approval-details">
                    <strong>需要批准</strong>
                    <p>{pendingApproval.risk}</p>
                    <small>
                      {approvalOperationLabel(pendingApproval.operationType)}
                      {" · "}
                      {pendingApproval.target}
                    </small>
                    {pendingApproval.command ? (
                      <code>{pendingApproval.command}</code>
                    ) : null}
                    {pendingApproval.cwd ? (
                      <small className="approval-cwd">
                        工作目录：{pendingApproval.cwd}
                      </small>
                    ) : null}
                    <time dateTime={pendingApproval.occurredAt}>
                      请求时间：
                      {new Date(pendingApproval.occurredAt).toLocaleTimeString(
                        "zh-CN",
                        { hour: "2-digit", minute: "2-digit" },
                      )}
                    </time>
                  </div>
                  <div className="approval-actions">
                    <button
                      type="button"
                      onClick={() => void respondToApproval("accept")}
                    >
                      {approving ? "正在批准" : "批准"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void respondToApproval("acceptForSession")}
                    >
                      本次会话始终允许
                    </button>
                    <button
                      type="button"
                      className="destructive"
                      onClick={() => void respondToApproval("decline")}
                    >
                      拒绝
                    </button>
                  </div>
                </section>
              ) : null}
              {approvalHistory.length ? (
                <section className="approval-audit" aria-label="审批记录">
                  <strong>审批记录</strong>
                  <ul>
                    {approvalHistory.map((entry) => (
                      <li key={`${entry.approvalId}-${entry.occurredAt}`}>
                        <span>
                          {approvalOperationLabel(entry.operationType)}
                        </span>
                        <span>{approvalDecisionLabel(entry.decision)}</span>
                        <time dateTime={entry.occurredAt}>
                          {new Date(entry.occurredAt).toLocaleTimeString(
                            "zh-CN",
                            {
                              hour: "2-digit",
                              minute: "2-digit",
                            },
                          )}
                        </time>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
            </div>
          )}
          {error ? (
            <div className="chat-error" role="alert">
              <p>{error}</p>
              {status === "failed" && lastRequest ? (
                <button
                  type="button"
                  onClick={() => {
                    setRequest(lastRequest);
                    setError(undefined);
                    window.setTimeout(
                      () => composerForm.current?.requestSubmit(),
                      0,
                    );
                  }}
                >
                  重试
                </button>
              ) : null}
            </div>
          ) : null}
        </div>

        <form className="composer" ref={composerForm} onSubmit={submit}>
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
          {pendingContexts.length ? (
            <div className="attached-contexts" aria-label="已添加上下文">
              {pendingContexts.map((context) => (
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
              <p>发送消息时，这些上下文会提交给当前模型。</p>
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
            placeholder={`给 ${runtimeInfo?.modelDisplayName ?? "模型"} 发送消息`}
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
                  aria-label="添加文件"
                  accept="text/*,.md,.json,.toml,.yaml,.yml,.rs,.ts,.tsx,.js,.jsx,.py,.go,.java,.c,.cpp,.h,.sh,.sql,.xml,image/png,image/jpeg,image/webp,image/gif"
                  multiple
                  onChange={(event) => void addFiles(event.target.files)}
                />
              </label>
              <select
                className="skill-picker"
                aria-label="选择 Skill"
                value={selectedSkill}
                onChange={(event) => setSelectedSkill(event.target.value)}
                disabled={capabilitiesLoading}
              >
                <option value="">不使用 Skill</option>
                {(capabilities?.skills ?? [])
                  .filter(({ enabled }) => enabled)
                  .map((skill) => (
                    <option key={skill.name} value={skill.name}>
                      ${skill.name}
                    </option>
                  ))}
              </select>
              <button
                type="button"
                className="composer-settings"
                aria-label="打开运行设置"
                onClick={() => setSettingsSection("settings")}
              >
                {reasoningEffort === "providerDefault"
                  ? "默认推理"
                  : `${reasoningEffort} 推理`}
                {permissionProfile ? ` · ${permissionProfile}` : ""}
              </button>
              <span className="local-notice">
                本机 Gateway · 密钥不离开本机
              </span>
            </div>
            <div className="composer-primary-actions">
              <button
                type="submit"
                className="send-control"
                aria-label="发送"
                disabled={
                  !request.trim() || status === "running" || !activeProject
                }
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

      {workspaceOpen && activeProject ? (
        <WorkspacePane
          key={activeProject.id}
          project={activeProject}
          onClose={() => setWorkspaceOpen(false)}
          onProductStateChanged={async () => {
            await reloadProductState();
          }}
        />
      ) : null}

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
          ) : activeContext.kind === "image" ? (
            <section className="image-inspector">
              <img src={activeContext.value} alt={activeContext.title} />
            </section>
          ) : (
            <section className="file-inspector">
              <File />
              <pre>{activeContext.value}</pre>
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

      {settingsSection ? (
        <SettingsDialog
          key={settingsSection}
          section={settingsSection}
          runtime={runtimeInfo}
          capabilities={capabilities}
          loading={capabilitiesLoading}
          error={capabilitiesError}
          reasoningEffort={reasoningEffort}
          permissionProfile={permissionProfile}
          changingMcp={changingMcp}
          onClose={() => setSettingsSection(undefined)}
          onReasoningEffortChange={setReasoningEffort}
          onPermissionProfileChange={setPermissionProfile}
          onToggleMcp={(server) => void toggleMcpServer(server)}
        />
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
    cwd: "",
    modelProvider: "ews_chat_bridge",
    status: "completed",
    native: false,
    messages: [],
    contexts: [],
  };
}

function conversationForView(
  conversation: ConversationSummary & { messages: ConversationMessage[] },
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

function sessionForProject(
  summaries: ConversationSummary[],
  selectedConversationId?: string,
): ConversationSession {
  if (summaries.length === 0) {
    return initialSession();
  }
  const selected = summaries.some(({ id }) => id === selectedConversationId)
    ? selectedConversationId!
    : summaries[0]!.id;
  return {
    conversations: summaries.map(summaryForView),
    activeConversationId: selected,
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
  assistantName,
  streaming = false,
}: {
  message: ChatMessage;
  contexts: ContextItem[];
  onOpenContext: (contextId: string) => void;
  assistantName: string;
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
            {assistantName}{" "}
            {streaming ? (
              <span className="typing-dot" aria-label="正在回答" />
            ) : null}
          </p>
        ) : null}
        {message.role === "assistant" ? (
          <MarkdownMessage content={message.content} />
        ) : (
          <p>{message.content}</p>
        )}
        <button
          type="button"
          className="copy-message"
          aria-label="复制消息"
          title="复制消息"
          onClick={() => void navigator.clipboard?.writeText(message.content)}
        >
          复制
        </button>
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
    return (url.protocol === "https:" || url.protocol === "http:") &&
      !url.username &&
      !url.password
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

function approvalOperationLabel(
  operation: Extract<
    BrowserVisibleRunEvent,
    { type: "approval.requested" | "approval.resolved" }
  >["operationType"],
): string {
  if (operation === "fileChange") return "文件修改";
  if (operation === "permissions") return "额外能力";
  return "命令执行";
}

function approvalDecisionLabel(decision: ApprovalAudit["decision"]): string {
  if (decision === "accept") return "已允许一次";
  if (decision === "acceptForSession") return "本次会话始终允许";
  return "已拒绝";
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

function formatDuration(durationMs: number): string {
  if (durationMs < 1_000) {
    return `${durationMs} 毫秒`;
  }
  return `${(durationMs / 1_000).toFixed(1)} 秒`;
}

function formatFileChange(
  change: NonNullable<AgentActivity["fileChanges"]>[number],
): string {
  const operation = {
    added: "新增",
    deleted: "删除",
    modified: "修改",
    renamed: "重命名",
  }[change.operation];
  return `${operation} · ${change.path}${change.destination ? ` → ${change.destination}` : ""}`;
}

function loadPreferences(): {
  reasoningEffort: ReasoningPreference;
  permissionProfile: string;
} {
  try {
    const value: unknown = JSON.parse(
      window.localStorage.getItem("ews-runtime.preferences") ?? "null",
    );
    if (isRecord(value)) {
      const reasoningEffort =
        value.reasoningEffort === "low" ||
        value.reasoningEffort === "medium" ||
        value.reasoningEffort === "high"
          ? value.reasoningEffort
          : "providerDefault";
      const permissionProfile =
        typeof value.permissionProfile === "string" &&
        /^:[A-Za-z0-9_-]{1,64}$/u.test(value.permissionProfile)
          ? value.permissionProfile
          : "";
      return { reasoningEffort, permissionProfile };
    }
  } catch {
    // Invalid browser preferences fall back to runtime defaults.
  }
  return { reasoningEffort: "providerDefault", permissionProfile: "" };
}

const IMAGE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);
const TEXT_FILE_EXTENSIONS = new Set([
  "c",
  "conf",
  "cpp",
  "css",
  "csv",
  "go",
  "h",
  "html",
  "ini",
  "java",
  "js",
  "json",
  "jsx",
  "md",
  "py",
  "rs",
  "scss",
  "sh",
  "sql",
  "toml",
  "ts",
  "tsx",
  "txt",
  "xml",
  "yaml",
  "yml",
]);

async function contextFromLocalFile(file: File): Promise<ContextItem> {
  const mimeType = file.type || mimeTypeForFileName(file.name);
  if (IMAGE_MIME_TYPES.has(mimeType)) {
    if (file.size > 2 * 1_024 * 1_024) {
      throw new Error(`图片 ${file.name} 超过 2 MB 限制。`);
    }
    return {
      id: createId("context"),
      kind: "image",
      title: file.name,
      detail: `${formatFileSize(file.size)} · 本地图片`,
      value: await readFileAsDataUrl(file),
      mimeType,
      pending: true,
    };
  }
  if (!isTextFile(file, mimeType)) {
    throw new Error(`不支持 ${file.name}；请选择 UTF-8 文本或常见图片。`);
  }
  if (file.size > 24 * 1_024) {
    throw new Error(`文本文件 ${file.name} 超过 24 KB 限制。`);
  }
  const contents = new Uint8Array(await readFileAsArrayBuffer(file));
  if (contents.includes(0)) {
    throw new Error(`${file.name} 不是可安全发送的文本文件。`);
  }
  let value: string;
  try {
    value = new TextDecoder("utf-8", { fatal: true }).decode(contents);
  } catch {
    throw new Error(`${file.name} 不是 UTF-8 文本。`);
  }
  return {
    id: createId("context"),
    kind: "file",
    title: file.name,
    detail: `${formatFileSize(file.size)} · 本地文本`,
    value,
    mimeType,
    pending: true,
  };
}

function runAttachmentFromContext(context: ContextItem): RunAttachment {
  if (context.kind === "link") {
    return { kind: "link", title: context.title, url: context.value };
  }
  if (context.kind === "image") {
    return {
      kind: "image",
      name: context.title,
      mimeType: context.mimeType as Extract<
        RunAttachment,
        { kind: "image" }
      >["mimeType"],
      dataUrl: context.value,
    };
  }
  return {
    kind: "text",
    name: context.title,
    mimeType: context.mimeType ?? "text/plain",
    content: context.value,
  };
}

function isTextFile(file: File, mimeType: string): boolean {
  const extension = file.name.split(".").at(-1)?.toLowerCase() ?? "";
  return (
    mimeType.startsWith("text/") ||
    mimeType === "application/json" ||
    TEXT_FILE_EXTENSIONS.has(extension)
  );
}

function mimeTypeForFileName(name: string): string {
  const extension = name.split(".").at(-1)?.toLowerCase();
  if (extension === "md") return "text/markdown";
  if (extension === "json") return "application/json";
  if (extension === "csv") return "text/csv";
  if (extension === "html") return "text/html";
  return "text/plain";
}

function readFileAsArrayBuffer(file: File): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`无法读取 ${file.name}。`));
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) resolve(reader.result);
      else reject(new Error(`无法读取 ${file.name}。`));
    };
    reader.readAsArrayBuffer(file);
  });
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`无法读取 ${file.name}。`));
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error(`无法读取 ${file.name}。`));
    };
    reader.readAsDataURL(file);
  });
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

function Chevron({ expanded }: { expanded?: boolean }) {
  return (
    <span className="chevron" aria-hidden="true">
      {expanded === false ? "›" : "⌄"}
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
