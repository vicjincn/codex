export type DesktopCommand = "newConversation" | "settings" | "toggleWorkspace";

export type DesktopNotification = {
  title: string;
  body: string;
};

export type EwsDesktopApi = {
  platform: NodeJS.Platform;
  selectProjectFolder(): Promise<string | undefined>;
  openExternal(url: string): Promise<boolean>;
  notify(notification: DesktopNotification): Promise<boolean>;
  onCommand(listener: (command: DesktopCommand) => void): () => void;
  onDeepLink(listener: (conversationId: string) => void): () => void;
};

export function parseNotification(value: unknown): DesktopNotification {
  if (
    !isRecord(value) ||
    Object.keys(value).some((key) => key !== "title" && key !== "body") ||
    !isBoundedLine(value.title, 80) ||
    !isBoundedLine(value.body, 200)
  ) {
    throw new Error("Invalid desktop notification");
  }
  return { title: value.title, body: value.body };
}

export function parseDeepLink(value: string): string | undefined {
  try {
    const url = new URL(value);
    const conversationId = decodeURIComponent(url.pathname.slice(1));
    return url.protocol === "ews-runtime:" &&
      url.hostname === "conversation" &&
      /^conversation_[A-Za-z0-9_-]{20}$/u.test(conversationId)
      ? conversationId
      : undefined;
  } catch {
    return undefined;
  }
}

export function isDesktopCommand(value: unknown): value is DesktopCommand {
  return (
    value === "newConversation" ||
    value === "settings" ||
    value === "toggleWorkspace"
  );
}

function isBoundedLine(value: unknown, maxLength: number): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maxLength &&
    !/[\u0000-\u001f\u007f]/u.test(value)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
