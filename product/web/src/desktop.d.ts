type EwsDesktopCommand = "newConversation" | "settings" | "toggleWorkspace";

interface Window {
  ewsDesktop?: {
    platform: string;
    selectProjectFolder(): Promise<string | undefined>;
    openExternal(url: string): Promise<boolean>;
    notify(notification: { title: string; body: string }): Promise<boolean>;
    onCommand(listener: (command: EwsDesktopCommand) => void): () => void;
    onDeepLink(listener: (conversationId: string) => void): () => void;
  };
}
