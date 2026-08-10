export type RunStartedEvent = {
  type: "run.started";
  runId: string;
  occurredAt: string;
};

export type AssistantDeltaEvent = {
  type: "assistant.delta";
  runId: string;
  occurredAt: string;
  delta: string;
};

export type AgentActivityKind =
  | "planning"
  | "reading"
  | "searching"
  | "command"
  | "fileChange"
  | "tool"
  | "mcp";

export type AgentActivityStatus = "running" | "completed" | "failed";

export type AgentActivityEvent = {
  type: "activity.updated";
  runId: string;
  occurredAt: string;
  activityId: string;
  kind: AgentActivityKind;
  status: AgentActivityStatus;
  label: string;
  command?: string;
  cwd?: string;
  exitCode?: number;
  durationMs?: number;
  fileChanges?: Array<{
    path: string;
    operation: "added" | "deleted" | "modified" | "renamed";
    destination?: string;
  }>;
};

export type AgentActivityOutputEvent = {
  type: "activity.output";
  runId: string;
  occurredAt: string;
  activityId: string;
  delta: string;
};

export type PlanUpdatedEvent = {
  type: "plan.updated";
  runId: string;
  occurredAt: string;
  steps: Array<{
    step: string;
    status: "pending" | "inProgress" | "completed";
  }>;
};

export type ApprovalRequestedEvent = {
  type: "approval.requested";
  runId: string;
  occurredAt: string;
  approvalId: string;
  message: string;
  operationType: "commandExecution" | "fileChange" | "permissions";
  target: string;
  risk: string;
  command?: string;
  cwd?: string;
};

export type ApprovalResolvedEvent = {
  type: "approval.resolved";
  runId: string;
  occurredAt: string;
  approvalId: string;
  operationType: "commandExecution" | "fileChange" | "permissions";
  target: string;
  decision: "accept" | "acceptForSession" | "decline";
};

export type RunCompletionStatus = "completed" | "failed" | "cancelled";

export type RunCompletedEvent = {
  type: "run.completed";
  runId: string;
  occurredAt: string;
  status: RunCompletionStatus;
};

export type BrowserVisibleRunEvent =
  | RunStartedEvent
  | AssistantDeltaEvent
  | AgentActivityEvent
  | AgentActivityOutputEvent
  | PlanUpdatedEvent
  | ApprovalRequestedEvent
  | ApprovalResolvedEvent
  | RunCompletedEvent;

export function parseBrowserVisibleRunEvent(
  value: unknown,
): BrowserVisibleRunEvent {
  if (!isRecord(value)) {
    throw new Error("Expected a browser-visible run event");
  }

  switch (value.type) {
    case "run.started":
      return parseRunStartedEvent(value);
    case "assistant.delta":
      return parseAssistantDeltaEvent(value);
    case "activity.updated":
      return parseAgentActivityEvent(value);
    case "activity.output":
      return parseAgentActivityOutputEvent(value);
    case "plan.updated":
      return parsePlanUpdatedEvent(value);
    case "approval.requested":
      return parseApprovalRequestedEvent(value);
    case "approval.resolved":
      return parseApprovalResolvedEvent(value);
    case "run.completed":
      return parseRunCompletedEvent(value);
    default:
      throw new Error("Unsupported browser-visible run event");
  }
}

function parsePlanUpdatedEvent(
  value: Record<string, unknown>,
): PlanUpdatedEvent {
  assertExactKeys(value, ["type", "runId", "occurredAt", "steps"]);
  assertRunMetadata(value);
  if (!Array.isArray(value.steps) || value.steps.length > 50) {
    throw new Error("plan.updated.steps must be a bounded array");
  }
  const steps = value.steps.map((entry) => {
    if (
      !isRecord(entry) ||
      Object.keys(entry).some((key) => key !== "step" && key !== "status") ||
      !isNonEmptyString(entry.step) ||
      entry.step.length > 240 ||
      (entry.status !== "pending" &&
        entry.status !== "inProgress" &&
        entry.status !== "completed")
    ) {
      throw new Error("plan.updated contains an invalid step");
    }
    assertSafeDisplayText(entry.step, "plan.updated.step");
    return {
      step: entry.step,
      status: entry.status,
    } satisfies PlanUpdatedEvent["steps"][number];
  });
  return {
    type: "plan.updated",
    runId: value.runId,
    occurredAt: value.occurredAt,
    steps,
  };
}

function parseApprovalResolvedEvent(
  value: Record<string, unknown>,
): ApprovalResolvedEvent {
  assertExactKeys(value, [
    "type",
    "runId",
    "occurredAt",
    "approvalId",
    "operationType",
    "target",
    "decision",
  ]);
  assertRunMetadata(value);
  if (!isProductIdentifier(value.approvalId, "approval_")) {
    throw new Error("approval.resolved.approvalId is invalid");
  }
  if (!isApprovalOperationType(value.operationType)) {
    throw new Error("approval.resolved.operationType is invalid");
  }
  if (!isNonEmptyString(value.target) || value.target.length > 160) {
    throw new Error("approval.resolved.target is invalid");
  }
  assertSafeDisplayText(value.target, "approval.resolved.target");
  if (
    value.decision !== "accept" &&
    value.decision !== "acceptForSession" &&
    value.decision !== "decline"
  ) {
    throw new Error("approval.resolved.decision is invalid");
  }
  return {
    type: "approval.resolved",
    runId: value.runId,
    occurredAt: value.occurredAt,
    approvalId: value.approvalId,
    operationType: value.operationType,
    target: value.target,
    decision: value.decision,
  };
}

function parseAgentActivityOutputEvent(
  value: Record<string, unknown>,
): AgentActivityOutputEvent {
  assertExactKeys(value, [
    "type",
    "runId",
    "occurredAt",
    "activityId",
    "delta",
  ]);
  assertRunMetadata(value);
  if (!isProductIdentifier(value.activityId, "activity_")) {
    throw new Error("activity.output.activityId is invalid");
  }
  if (
    typeof value.delta !== "string" ||
    value.delta.length === 0 ||
    new TextEncoder().encode(value.delta).byteLength > 8_192 ||
    /[\u0000\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value.delta) ||
    containsUnsafeCommandDetail(value.delta) ||
    /\b(?:thread|turn|item)_[A-Za-z0-9_-]+\b/iu.test(value.delta)
  ) {
    throw new Error("activity.output.delta is invalid or sensitive");
  }
  return {
    type: "activity.output",
    runId: value.runId,
    occurredAt: value.occurredAt,
    activityId: value.activityId,
    delta: value.delta,
  };
}

function parseAgentActivityEvent(
  value: Record<string, unknown>,
): AgentActivityEvent {
  assertExactKeys(value, [
    "type",
    "runId",
    "occurredAt",
    "activityId",
    "kind",
    "status",
    "label",
    "command",
    "cwd",
    "exitCode",
    "durationMs",
    "fileChanges",
  ]);
  assertRunMetadata(value);
  if (!isProductIdentifier(value.activityId, "activity_")) {
    throw new Error("activity.updated.activityId is invalid");
  }
  if (!isAgentActivityKind(value.kind)) {
    throw new Error("activity.updated.kind is invalid");
  }
  if (!isAgentActivityStatus(value.status)) {
    throw new Error("activity.updated.status is invalid");
  }
  if (!isNonEmptyString(value.label) || value.label.length > 160) {
    throw new Error(
      "activity.updated.label must be a bounded non-empty string",
    );
  }
  assertSafeDisplayText(value.label, "activity.updated.label");
  const hasCommandDetails =
    value.command !== undefined ||
    value.cwd !== undefined ||
    value.exitCode !== undefined ||
    value.durationMs !== undefined;
  if (hasCommandDetails && value.kind !== "command") {
    throw new Error("Only command activities may include command details");
  }
  if (value.fileChanges !== undefined && value.kind !== "fileChange") {
    throw new Error("Only file change activities may include file summaries");
  }
  const fileChanges = parseActivityFileChanges(value.fileChanges);
  if (
    value.command !== undefined &&
    (typeof value.command !== "string" ||
      value.command.length === 0 ||
      value.command.length > 2_000 ||
      containsUnsafeCommandDetail(value.command))
  ) {
    throw new Error("activity.updated.command is invalid or sensitive");
  }
  if (
    value.cwd !== undefined &&
    (typeof value.cwd !== "string" ||
      value.cwd.length === 0 ||
      value.cwd.length > 1_024 ||
      /[\u0000-\u001f\u007f]/u.test(value.cwd))
  ) {
    throw new Error("activity.updated.cwd is invalid");
  }
  if (
    value.exitCode !== undefined &&
    (!Number.isSafeInteger(value.exitCode) ||
      (value.exitCode as number) < -2_147_483_648 ||
      (value.exitCode as number) > 2_147_483_647)
  ) {
    throw new Error("activity.updated.exitCode is invalid");
  }
  if (
    value.durationMs !== undefined &&
    (!Number.isSafeInteger(value.durationMs) ||
      (value.durationMs as number) < 0 ||
      (value.durationMs as number) > 604_800_000)
  ) {
    throw new Error("activity.updated.durationMs is invalid");
  }
  return {
    type: "activity.updated",
    runId: value.runId,
    occurredAt: value.occurredAt,
    activityId: value.activityId,
    kind: value.kind,
    status: value.status,
    label: value.label,
    ...(typeof value.command === "string" ? { command: value.command } : {}),
    ...(typeof value.cwd === "string" ? { cwd: value.cwd } : {}),
    ...(typeof value.exitCode === "number" ? { exitCode: value.exitCode } : {}),
    ...(typeof value.durationMs === "number"
      ? { durationMs: value.durationMs }
      : {}),
    ...(fileChanges ? { fileChanges } : {}),
  };
}

function parseActivityFileChanges(
  value: unknown,
): AgentActivityEvent["fileChanges"] {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0 || value.length > 100) {
    throw new Error("activity.updated.fileChanges is invalid");
  }
  return value.map((change) => {
    if (
      !isRecord(change) ||
      Object.keys(change).some(
        (key) => key !== "path" && key !== "operation" && key !== "destination",
      ) ||
      !isSafeProjectRelativePath(change.path) ||
      (change.operation !== "added" &&
        change.operation !== "deleted" &&
        change.operation !== "modified" &&
        change.operation !== "renamed") ||
      (change.destination !== undefined &&
        !isSafeProjectRelativePath(change.destination)) ||
      (change.operation === "renamed") !==
        (typeof change.destination === "string")
    ) {
      throw new Error("activity.updated.fileChanges is invalid");
    }
    return {
      path: change.path,
      operation: change.operation,
      ...(typeof change.destination === "string"
        ? { destination: change.destination }
        : {}),
    };
  });
}

function isSafeProjectRelativePath(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 1_024 &&
    !value.startsWith("/") &&
    !value.startsWith("\\") &&
    !/^[A-Za-z]:/u.test(value) &&
    !/[\u0000-\u001f\u007f]/u.test(value) &&
    value.split(/[\\/]/u).every((part) => part !== "" && part !== "..")
  );
}

function parseRunStartedEvent(value: Record<string, unknown>): RunStartedEvent {
  assertExactKeys(value, ["type", "runId", "occurredAt"]);
  assertRunMetadata(value);

  return {
    type: "run.started",
    runId: value.runId,
    occurredAt: value.occurredAt,
  };
}

function parseAssistantDeltaEvent(
  value: Record<string, unknown>,
): AssistantDeltaEvent {
  assertExactKeys(value, ["type", "runId", "occurredAt", "delta"]);
  assertRunMetadata(value);

  if (typeof value.delta !== "string") {
    throw new Error("assistant.delta.delta must be a string");
  }
  assertSafeDisplayText(value.delta, "assistant.delta.delta");

  return {
    type: "assistant.delta",
    runId: value.runId,
    occurredAt: value.occurredAt,
    delta: value.delta,
  };
}

function parseApprovalRequestedEvent(
  value: Record<string, unknown>,
): ApprovalRequestedEvent {
  assertExactKeys(value, [
    "type",
    "runId",
    "occurredAt",
    "approvalId",
    "message",
    "operationType",
    "target",
    "risk",
    "command",
    "cwd",
  ]);
  assertRunMetadata(value);

  if (!isProductIdentifier(value.approvalId, "approval_")) {
    throw new Error(
      "approval.requested.approvalId must be a product approval identifier",
    );
  }

  if (!isNonEmptyString(value.message)) {
    throw new Error("approval.requested.message must be a non-empty string");
  }
  assertSafeDisplayText(value.message, "approval.requested.message");
  if (!isApprovalOperationType(value.operationType)) {
    throw new Error("approval.requested.operationType is invalid");
  }
  if (!isNonEmptyString(value.target) || !isNonEmptyString(value.risk)) {
    throw new Error("approval.requested target and risk are required");
  }
  assertSafeDisplayText(value.target, "approval.requested.target");
  assertSafeDisplayText(value.risk, "approval.requested.risk");
  if (
    value.command !== undefined &&
    (typeof value.command !== "string" ||
      value.command.length === 0 ||
      value.command.length > 2_000 ||
      containsUnsafeCommandDetail(value.command))
  ) {
    throw new Error("approval.requested.command is invalid or sensitive");
  }
  if (
    value.cwd !== undefined &&
    (typeof value.cwd !== "string" ||
      value.cwd.length === 0 ||
      value.cwd.length > 1_024 ||
      /[\u0000-\u001f\u007f]/u.test(value.cwd))
  ) {
    throw new Error("approval.requested.cwd is invalid");
  }

  return {
    type: "approval.requested",
    runId: value.runId,
    occurredAt: value.occurredAt,
    approvalId: value.approvalId,
    message: value.message,
    operationType: value.operationType,
    target: value.target,
    risk: value.risk,
    ...(typeof value.command === "string" ? { command: value.command } : {}),
    ...(typeof value.cwd === "string" ? { cwd: value.cwd } : {}),
  };
}

function isApprovalOperationType(
  value: unknown,
): value is ApprovalRequestedEvent["operationType"] {
  return (
    value === "commandExecution" ||
    value === "fileChange" ||
    value === "permissions"
  );
}

function parseRunCompletedEvent(
  value: Record<string, unknown>,
): RunCompletedEvent {
  assertExactKeys(value, ["type", "runId", "occurredAt", "status"]);
  assertRunMetadata(value);

  if (!isRunCompletionStatus(value.status)) {
    throw new Error(
      "run.completed.status must be completed, failed, or cancelled",
    );
  }

  return {
    type: "run.completed",
    runId: value.runId,
    occurredAt: value.occurredAt,
    status: value.status,
  };
}

function assertRunMetadata(
  value: Record<string, unknown>,
): asserts value is Record<string, unknown> & {
  runId: string;
  occurredAt: string;
} {
  if (!isProductIdentifier(value.runId, "run_")) {
    throw new Error("runId must be a product run identifier");
  }

  if (
    !isNonEmptyString(value.occurredAt) ||
    Number.isNaN(Date.parse(value.occurredAt))
  ) {
    throw new Error("occurredAt must be an ISO-8601 timestamp");
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertExactKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
): void {
  if (Object.keys(value).some((key) => !keys.includes(key))) {
    throw new Error(
      "Browser-visible events may not contain unrecognized fields",
    );
  }
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isProductIdentifier(value: unknown, prefix: string): value is string {
  return (
    isNonEmptyString(value) &&
    value.startsWith(prefix) &&
    /^[A-Za-z0-9_-]+$/u.test(value.slice(prefix.length))
  );
}

function isRunCompletionStatus(value: unknown): value is RunCompletionStatus {
  return value === "completed" || value === "failed" || value === "cancelled";
}

function isAgentActivityKind(value: unknown): value is AgentActivityKind {
  return (
    value === "planning" ||
    value === "reading" ||
    value === "searching" ||
    value === "command" ||
    value === "fileChange" ||
    value === "tool" ||
    value === "mcp"
  );
}

function isAgentActivityStatus(value: unknown): value is AgentActivityStatus {
  return value === "running" || value === "completed" || value === "failed";
}

function assertSafeDisplayText(value: string, field: string): void {
  if (
    containsAbsolutePath(value) ||
    containsCredential(value) ||
    containsRawCommand(value) ||
    containsPrivatePrompt(value) ||
    containsSerializedRuntimePayload(value) ||
    containsInternalThreadReference(value)
  ) {
    throw new Error(`${field} contains prohibited execution data`);
  }
}

function containsAbsolutePath(value: string): boolean {
  return (
    /(?:^|[\s"'`(=])\/(?:[^/\s]+\/)*[^/\s]+/u.test(value) ||
    /(?:^|[\s"'`(=])[A-Za-z]:\\/u.test(value) ||
    /\\\\[^\s]+/u.test(value)
  );
}

function containsCredential(value: string): boolean {
  return /\b(?:api[ _-]?key|token|authorization)\b\s*[:=]\s*\S+|\bbearer\s+\S+|\bsk-[A-Za-z0-9_-]{8,}|\bgh[pousr]_[A-Za-z0-9_]{8,}/iu.test(
    value,
  );
}

function containsRawCommand(value: string): boolean {
  return (
    /^\s*(?:[$#]\s+|(?:bash|cargo|cat|cmd|curl|git|ls|node|npm|pnpm|powershell|pwsh|python(?:3)?|rm|sh|zsh)\s+)/imu.test(
      value,
    ) ||
    /`+\s*(?:bash|cargo|cat|cmd|curl|git|ls|node|npm|pnpm|powershell|pwsh|python(?:3)?|rm|sh|zsh)\s+[^`]+`+/iu.test(
      value,
    )
  );
}

function containsPrivatePrompt(value: string): boolean {
  return /\b(?:system|developer)\s+prompt\s*:/iu.test(value);
}

function containsSerializedRuntimePayload(value: string): boolean {
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "object" && parsed !== null;
  } catch {
    return false;
  }
}

function containsInternalThreadReference(value: string): boolean {
  return /\b(?:codex\s+)?thread(?:\s*id|id)?\s*[:=]\s*[A-Za-z0-9_-]+/iu.test(
    value,
  );
}

function containsUnsafeCommandDetail(value: string): boolean {
  return (
    /(?:[A-Za-z0-9_]*(?:api[_-]?key|token|secret|password)[A-Za-z0-9_]*)\s*[:=]\s*(?!\[REDACTED\](?:\s|$))\S+/iu.test(
      value,
    ) ||
    /\bbearer\s+(?!\[REDACTED\](?:\s|$))\S+/iu.test(value) ||
    /\bsk-[A-Za-z0-9_-]{8,}|\bgh[pousr]_[A-Za-z0-9_]{8,}/iu.test(value) ||
    containsPrivatePrompt(value) ||
    containsInternalThreadReference(value)
  );
}
