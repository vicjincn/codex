export type ConversationMessage = {
  role: "assistant" | "user";
  content: string;
};

export type ConversationSummary = {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
};

export type Conversation = ConversationSummary & {
  messages: ConversationMessage[];
};

type StartRunRequest = {
  request: string;
  conversationId?: string;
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

export async function listConversations(): Promise<ConversationSummary[]> {
  const response = await fetch("/api/conversations");
  if (!response.ok) {
    throw new Error("本地 Gateway 无法加载 Codex 对话历史。");
  }
  const value: unknown = await response.json();
  if (!isRecord(value) || !Array.isArray(value.conversations)) {
    throw new Error("本地 Gateway 返回了无效的对话历史。");
  }
  return value.conversations.map(parseConversationSummary);
}

export async function readConversation(
  conversationId: string,
): Promise<Conversation> {
  const response = await fetch(
    `/api/conversations/${encodeURIComponent(conversationId)}`,
  );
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
  conversationId: string,
  title: string,
): Promise<void> {
  await sendConversationMutation(conversationId, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title }),
  });
}

export async function archiveConversation(
  conversationId: string,
): Promise<void> {
  await sendConversationMutation(
    conversationId,
    { method: "POST" },
    "/archive",
  );
}

export async function approveRun(
  runId: string,
  approvalId: string,
): Promise<void> {
  const response = await fetch(
    `/api/runs/${encodeURIComponent(runId)}/approve`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ approvalId }),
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

async function sendConversationMutation(
  conversationId: string,
  init: RequestInit,
  suffix = "",
): Promise<void> {
  const response = await fetch(
    `/api/conversations/${encodeURIComponent(conversationId)}${suffix}`,
    init,
  );
  if (!response.ok) {
    throw new Error("本地 Gateway 无法更新此 Codex 对话。");
  }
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
  };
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
