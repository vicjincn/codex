import { contextBridge, ipcRenderer } from "electron";

import type {
  DesktopCommand,
  DesktopNotification,
  EwsDesktopApi,
} from "./desktop-contract.js";

const DESKTOP_COMMANDS = new Set<DesktopCommand>([
  "newConversation",
  "settings",
  "toggleWorkspace",
]);

function isDesktopCommand(value: unknown): value is DesktopCommand {
  return (
    typeof value === "string" && DESKTOP_COMMANDS.has(value as DesktopCommand)
  );
}

const api: EwsDesktopApi = Object.freeze({
  platform: process.platform,
  async selectProjectFolder(): Promise<string | undefined> {
    const value: unknown = await ipcRenderer.invoke("desktop:select-project");
    return typeof value === "string" && value.length <= 4_096
      ? value
      : undefined;
  },
  async openExternal(url: string): Promise<boolean> {
    const value: unknown = await ipcRenderer.invoke(
      "desktop:open-external",
      url,
    );
    return value === true;
  },
  async notify(notification: DesktopNotification): Promise<boolean> {
    const value: unknown = await ipcRenderer.invoke(
      "desktop:notify",
      notification,
    );
    return value === true;
  },
  onCommand(listener: (command: DesktopCommand) => void): () => void {
    const handler = (
      _event: Electron.IpcRendererEvent,
      value: unknown,
    ): void => {
      if (isDesktopCommand(value)) listener(value);
    };
    ipcRenderer.on("desktop:command", handler);
    return () => ipcRenderer.removeListener("desktop:command", handler);
  },
  onDeepLink(listener: (conversationId: string) => void): () => void {
    const handler = (
      _event: Electron.IpcRendererEvent,
      value: unknown,
    ): void => {
      if (
        typeof value === "string" &&
        /^conversation_[A-Za-z0-9_-]{20}$/u.test(value)
      ) {
        listener(value);
      }
    };
    ipcRenderer.on("desktop:deep-link", handler);
    return () => ipcRenderer.removeListener("desktop:deep-link", handler);
  },
});

contextBridge.exposeInMainWorld("ewsDesktop", api);
