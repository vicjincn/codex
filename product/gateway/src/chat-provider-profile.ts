export type ChatProviderProfile = {
  name: "openai-compatible" | "single-tool-call" | "text-only";
  supportsTools: boolean;
  supportsParallelToolCalls: boolean;
};

const PROFILES: Record<ChatProviderProfile["name"], ChatProviderProfile> = {
  "openai-compatible": {
    name: "openai-compatible",
    supportsTools: true,
    supportsParallelToolCalls: true,
  },
  "single-tool-call": {
    name: "single-tool-call",
    supportsTools: true,
    supportsParallelToolCalls: false,
  },
  "text-only": {
    name: "text-only",
    supportsTools: false,
    supportsParallelToolCalls: false,
  },
};

/** Returns the explicit compatibility contract for a Chat Completions provider. */
export function chatProviderProfileFor(
  name: string | undefined = "openai-compatible",
): ChatProviderProfile {
  if (Object.hasOwn(PROFILES, name)) {
    return PROFILES[name as ChatProviderProfile["name"]];
  }
  throw new Error(`Unsupported Chat Completions provider profile: ${name}`);
}
