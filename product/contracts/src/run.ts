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

export type ApprovalRequestedEvent = {
  type: "approval.requested";
  runId: string;
  occurredAt: string;
  approvalId: string;
  message: string;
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
  | ApprovalRequestedEvent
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
    case "approval.requested":
      return parseApprovalRequestedEvent(value);
    case "run.completed":
      return parseRunCompletedEvent(value);
    default:
      throw new Error("Unsupported browser-visible run event");
  }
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

  return {
    type: "approval.requested",
    runId: value.runId,
    occurredAt: value.occurredAt,
    approvalId: value.approvalId,
    message: value.message,
  };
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
