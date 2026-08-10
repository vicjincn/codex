/** Converts the bounded Responses request shape to Chat Completions messages. */
export function chatMessagesForResponsesRequest(
  value: unknown,
): Array<Record<string, unknown>> {
  if (!isRecord(value) || !Array.isArray(value.input)) {
    throw new Error("Responses input must be an array");
  }
  const messages: Array<Record<string, unknown>> = [];
  if (typeof value.instructions === "string" && value.instructions.trim()) {
    messages.push({ role: "system", content: value.instructions });
  }
  for (const item of value.input) {
    const message = chatMessageFor(item);
    if (message) {
      messages.push(message);
    }
  }
  if (!messages.length) {
    throw new Error("Responses input must contain text or a tool result");
  }
  return messages;
}

/** Converts Responses tool definitions to the OpenAI-compatible tool schema. */
export function chatToolsForResponsesRequest(
  value: unknown,
): Array<Record<string, unknown>> {
  if (!isRecord(value) || !Array.isArray(value.tools)) {
    return [];
  }
  return value.tools.flatMap((tool) => {
    if (
      !isRecord(tool) ||
      tool.type !== "function" ||
      typeof tool.name !== "string"
    ) {
      return [];
    }
    return [
      {
        type: "function",
        function: {
          name: tool.name,
          ...(typeof tool.description === "string"
            ? { description: tool.description }
            : {}),
          ...(isRecord(tool.parameters) ? { parameters: tool.parameters } : {}),
        },
      },
    ];
  });
}

function chatMessageFor(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  if (value.type === "message" && typeof value.role === "string") {
    const content = textForContent(value.content);
    if (!content) {
      return undefined;
    }
    return {
      role: value.role === "developer" ? "system" : value.role,
      content,
    };
  }
  if (
    value.type === "function_call" &&
    typeof value.call_id === "string" &&
    typeof value.name === "string"
  ) {
    return {
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: value.call_id,
          type: "function",
          function: {
            name: value.name,
            arguments:
              typeof value.arguments === "string" ? value.arguments : "{}",
          },
        },
      ],
    };
  }
  if (
    value.type === "function_call_output" &&
    typeof value.call_id === "string"
  ) {
    return {
      role: "tool",
      tool_call_id: value.call_id,
      content: textForContent(value.output) ?? "",
    };
  }
  return undefined;
}

function textForContent(value: unknown): string | undefined {
  if (typeof value === "string") {
    return value;
  }
  if (!Array.isArray(value)) {
    return undefined;
  }
  const text = value
    .filter(isRecord)
    .map((part) => {
      if (typeof part.text === "string") {
        return part.text;
      }
      if (typeof part.content === "string") {
        return part.content;
      }
      return "";
    })
    .join("\n");
  return text || undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
