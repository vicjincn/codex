export type ChatToolCallDelta = {
  index: number;
  id?: string;
  name?: string;
  arguments?: string;
};

export type ChatCompletionDelta = {
  content?: string;
  completion?: "done-marker" | "finish-reason";
  toolCalls?: ChatToolCallDelta[];
};

/**
 * Parses one complete Server-Sent Event record from an OpenAI-compatible Chat
 * Completions stream. It only inspects protocol structure, never model text.
 */
export function chatCompletionDeltaForRecord(
  record: string,
): ChatCompletionDelta | undefined {
  const payload = record
    .split(/\r?\n/u)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice("data:".length).trim())
    .join("\n");
  if (!payload || payload === "[DONE]") {
    return payload === "[DONE]" ? { completion: "done-marker" } : undefined;
  }

  try {
    const value: unknown = JSON.parse(payload);
    if (!isRecord(value) || !Array.isArray(value.choices)) {
      return undefined;
    }
    const choice = value.choices[0];
    if (!isRecord(choice) || !isRecord(choice.delta)) {
      return undefined;
    }
    const toolCalls = Array.isArray(choice.delta.tool_calls)
      ? choice.delta.tool_calls
          .map((call, index) => chatToolCallDelta(call, index))
          .filter(
            (call): call is NonNullable<ReturnType<typeof chatToolCallDelta>> =>
              Boolean(call),
          )
      : undefined;
    return {
      ...(typeof choice.delta.content === "string"
        ? { content: choice.delta.content }
        : {}),
      ...(choice.finish_reason === "stop" ||
      choice.finish_reason === "tool_calls"
        ? { completion: "finish-reason" }
        : {}),
      ...(toolCalls?.length ? { toolCalls } : {}),
    };
  } catch {
    return undefined;
  }
}

function chatToolCallDelta(
  value: unknown,
  fallbackIndex: number,
): ChatToolCallDelta | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const index =
    typeof value.index === "number" && Number.isInteger(value.index)
      ? value.index
      : fallbackIndex;
  const functionValue = isRecord(value.function) ? value.function : undefined;
  return {
    index,
    ...(typeof value.id === "string" ? { id: value.id } : {}),
    ...(typeof functionValue?.name === "string"
      ? { name: functionValue.name }
      : {}),
    ...(typeof functionValue?.arguments === "string"
      ? { arguments: functionValue.arguments }
      : {}),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
