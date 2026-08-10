import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  Notification,
  safeStorage,
  session,
  shell,
} from "electron";

import { CredentialVault } from "./credential-vault.js";
import {
  parseDeepLink,
  parseNotification,
  type DesktopCommand,
} from "./desktop-contract.js";
import { GatewaySupervisor, type GatewayStatus } from "./gateway-supervisor.js";
import { desktopWorkspacePaths, validatedExternalUrl } from "./security.js";
import { DesktopWebServer } from "./web-server.js";

let mainWindow: BrowserWindow | undefined;
let gateway: GatewaySupervisor | undefined;
let rendererServer: DesktopWebServer | undefined;
let rendererOrigin: string | undefined;
let pendingDeepLink: string | undefined;
let rendererCrashRecoveryAvailable = true;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv) => {
    focusMainWindow();
    acceptDeepLink(
      argv.find((argument) => argument.startsWith("ews-runtime://")),
    );
  });
  app.on("open-url", (event, url) => {
    event.preventDefault();
    acceptDeepLink(url);
  });
  app.on("before-quit", () => {
    gateway?.stop();
    void rendererServer?.close();
  });
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
  app.on("activate", () => {
    if (!mainWindow) void createMainWindow();
  });
  void app.whenReady().then(startDesktop).catch(failDesktopStartup);
}

async function startDesktop(): Promise<void> {
  registerProtocolHandler();
  registerIpcHandlers();
  installApplicationMenu();
  lockDownSession();

  const inferredWorkspace = resolve(
    fileURLToPath(new URL("../../../../", import.meta.url)),
  );
  const paths = desktopWorkspacePaths(
    process.env.EWS_WORKSPACE_ROOT ?? inferredWorkspace,
  );
  const gatewayPort = parsePort(process.env.EWS_DESKTOP_GATEWAY_PORT, 14_319);
  const credentials = new CredentialVault(
    resolve(app.getPath("userData"), "credentials.v1.json"),
    {
      available: () => safeStorage.isEncryptionAvailable(),
      encrypt: (value) => safeStorage.encryptString(value),
      decrypt: (value) => safeStorage.decryptString(value),
    },
  );
  const providerToken = await credentials.providerToken(
    process.env.EWS_CODEX_BRIDGE_TOKEN,
  );
  const gatewayEnvironment = { ...process.env };
  if (providerToken) gatewayEnvironment.EWS_CODEX_BRIDGE_TOKEN = providerToken;
  gateway = new GatewaySupervisor({
    electronExecutable: process.execPath,
    paths,
    environment: gatewayEnvironment,
    port: gatewayPort,
    onStatus: handleGatewayStatus,
  });
  await gateway.start();

  rendererServer = new DesktopWebServer({
    webRoot: paths.webRoot,
    gatewayOrigin: `http://127.0.0.1:${gatewayPort}`,
  });
  rendererOrigin = await rendererServer.start();
  await createMainWindow();
}

async function createMainWindow(): Promise<void> {
  if (!rendererOrigin) return;
  // Sandboxed Electron preload scripts run in a restricted CommonJS environment.
  const preload = fileURLToPath(new URL("./preload.cjs", import.meta.url));
  const window = new BrowserWindow({
    width: 1_420,
    height: 940,
    minWidth: 920,
    minHeight: 640,
    backgroundColor: "#faf9f7",
    show: false,
    title: "EWS-runtime",
    ...(process.platform === "darwin"
      ? { titleBarStyle: "hiddenInset" as const }
      : {}),
    webPreferences: {
      allowRunningInsecureContent: false,
      contextIsolation: true,
      devTools: process.env.EWS_DESKTOP_DEVTOOLS === "1",
      nodeIntegration: false,
      preload,
      sandbox: true,
      spellcheck: true,
      webSecurity: true,
    },
  });
  mainWindow = window;
  secureWindowNavigation(window);
  window.once("ready-to-show", () => window.show());
  window.once("closed", () => {
    if (mainWindow === window) mainWindow = undefined;
  });
  window.webContents.on("render-process-gone", (_event, details) => {
    if (
      rendererCrashRecoveryAvailable &&
      (details.reason === "crashed" || details.reason === "oom")
    ) {
      rendererCrashRecoveryAvailable = false;
      window.webContents.reload();
      return;
    }
    if (Notification.isSupported()) {
      new Notification({
        title: "EWS-runtime",
        body: "Renderer 已停止，请重新打开应用。",
      }).show();
    }
  });
  await window.loadURL(rendererOrigin);
  deliverPendingDeepLink();
}

function secureWindowNavigation(window: BrowserWindow): void {
  window.webContents.setWindowOpenHandler(({ url }) => {
    const external = validatedExternalUrl(url);
    if (external) void shell.openExternal(external);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    let origin: string | undefined;
    try {
      origin = new URL(url).origin;
    } catch {
      origin = undefined;
    }
    if (rendererOrigin && origin === rendererOrigin) return;
    event.preventDefault();
    const external = validatedExternalUrl(url);
    if (external) void shell.openExternal(external);
  });
  window.webContents.on("will-attach-webview", (event) =>
    event.preventDefault(),
  );
}

function lockDownSession(): void {
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.setPermissionRequestHandler(
    (_webContents, _permission, callback) => callback(false),
  );
}

function registerIpcHandlers(): void {
  ipcMain.handle("desktop:select-project", async () => {
    const options: Electron.OpenDialogOptions = {
      title: "选择 EWS-runtime 项目文件夹",
      buttonLabel: "添加项目",
      properties: ["openDirectory"],
    };
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options);
    return result.canceled ? undefined : result.filePaths[0];
  });
  ipcMain.handle("desktop:open-external", async (_event, value: unknown) => {
    const url =
      typeof value === "string" ? validatedExternalUrl(value) : undefined;
    if (!url) return false;
    await shell.openExternal(url);
    return true;
  });
  ipcMain.handle("desktop:notify", (_event, value: unknown) => {
    const notification = parseNotification(value);
    if (!Notification.isSupported()) return false;
    new Notification(notification).show();
    return true;
  });
}

function installApplicationMenu(): void {
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(process.platform === "darwin"
      ? [
          {
            label: app.name,
            submenu: [
              { role: "about" as const },
              { type: "separator" as const },
              {
                label: "设置…",
                accelerator: "CommandOrControl+,",
                click: () => sendCommand("settings"),
              },
              { type: "separator" as const },
              { role: "services" as const },
              { type: "separator" as const },
              { role: "hide" as const },
              { role: "hideOthers" as const },
              { role: "unhide" as const },
              { type: "separator" as const },
              { role: "quit" as const },
            ],
          },
        ]
      : []),
    {
      label: "文件",
      submenu: [
        {
          label: "新建对话",
          accelerator: "CommandOrControl+N",
          click: () => sendCommand("newConversation"),
        },
        {
          label: "项目工作区",
          accelerator: "CommandOrControl+Shift+E",
          click: () => sendCommand("toggleWorkspace"),
        },
        ...(process.platform === "darwin"
          ? []
          : [{ type: "separator" as const }, { role: "quit" as const }]),
      ],
    },
    { role: "editMenu" },
    { role: "viewMenu" },
    { role: "windowMenu" },
    {
      label: "帮助",
      submenu: [
        {
          label: "检查更新（尚未接入签名发布通道）",
          enabled: false,
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function registerProtocolHandler(): void {
  if (process.defaultApp && process.argv[1]) {
    app.setAsDefaultProtocolClient("ews-runtime", process.execPath, [
      resolve(process.argv[1]),
    ]);
  } else {
    app.setAsDefaultProtocolClient("ews-runtime");
  }
}

function acceptDeepLink(value: string | undefined): void {
  if (!value) return;
  const conversationId = parseDeepLink(value);
  if (!conversationId) return;
  pendingDeepLink = conversationId;
  deliverPendingDeepLink();
}

function deliverPendingDeepLink(): void {
  if (!mainWindow || !pendingDeepLink) return;
  mainWindow.webContents.send("desktop:deep-link", pendingDeepLink);
  pendingDeepLink = undefined;
}

function sendCommand(command: DesktopCommand): void {
  mainWindow?.webContents.send("desktop:command", command);
}

function focusMainWindow(): void {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function handleGatewayStatus(status: GatewayStatus): void {
  if (status !== "failed" || !Notification.isSupported()) return;
  new Notification({
    title: "EWS-runtime Gateway 已停止",
    body: "有限自动重启已耗尽，请检查本机诊断。",
  }).show();
}

function parsePort(value: string | undefined, fallback: number): number {
  const port = value === undefined ? fallback : Number.parseInt(value, 10);
  if (!Number.isInteger(port) || port < 1_024 || port > 65_535) {
    throw new Error("EWS_DESKTOP_GATEWAY_PORT must be a valid non-system port");
  }
  return port;
}

function failDesktopStartup(error: unknown): void {
  const message =
    error instanceof Error ? error.message : "unknown desktop error";
  dialog.showErrorBox(
    "EWS-runtime 无法启动",
    message
      .replace(/Bearer\s+\S+/giu, "Bearer [REDACTED]")
      .replace(
        /((?:api[_-]?key|token|secret|password)\s*[:=]\s*)\S+/giu,
        "$1[REDACTED]",
      )
      .slice(0, 800),
  );
  app.quit();
}
