import type { CodexTransport } from "./run-service.js";

export type BrowserMcpServer = {
  name: string;
  enabled: boolean;
  state: "ready" | "starting" | "needsAuth" | "failed" | "disabled";
  authStatus:
    | "unknown"
    | "unsupported"
    | "notLoggedIn"
    | "bearerToken"
    | "oAuth";
  toolCount: number;
  resourceCount: number;
  error?: string;
};

export type BrowserPermissionProfile = {
  id: string;
  description: string | null;
  allowed: boolean;
};

type StartupState = {
  state: "starting" | "ready" | "failed";
  error?: string;
};

/** Reads runtime capability catalogs and projects only browser-safe metadata. */
export class RuntimeCapabilities {
  private readonly startupStates = new Map<string, StartupState>();

  constructor(private readonly transport: CodexTransport) {}

  observeNotification(method: string, params: unknown): void {
    if (
      method !== "mcpServer/startupStatus/updated" ||
      !isRecord(params) ||
      typeof params.name !== "string"
    ) {
      return;
    }
    if (params.status === "starting" || params.status === "ready") {
      this.startupStates.set(params.name, { state: params.status });
    } else if (params.status === "failed") {
      this.startupStates.set(params.name, {
        state: "failed",
        ...(typeof params.error === "string"
          ? { error: sanitizeRuntimeError(params.error) }
          : {}),
      });
    }
  }

  async listMcpServers(cwd?: string): Promise<BrowserMcpServer[]> {
    const [configured, inventory] = await Promise.all([
      this.configuredMcpServers(cwd),
      this.mcpInventory(),
    ]);
    const names = new Set([...configured.keys(), ...inventory.keys()]);
    return [...names].sort().map((name) => {
      const enabled = configured.get(name) ?? true;
      const entry = inventory.get(name);
      const startup = this.startupStates.get(name);
      const authStatus = mcpAuthStatus(entry?.authStatus);
      const state = !enabled
        ? "disabled"
        : startup?.state === "failed"
          ? "failed"
          : authStatus === "notLoggedIn"
            ? "needsAuth"
            : startup?.state === "starting"
              ? "starting"
              : entry
                ? "ready"
                : "starting";
      return {
        name,
        enabled,
        state,
        authStatus,
        toolCount:
          entry && isRecord(entry.tools) ? Object.keys(entry.tools).length : 0,
        resourceCount:
          (entry && Array.isArray(entry.resources)
            ? entry.resources.length
            : 0) +
          (entry && Array.isArray(entry.resourceTemplates)
            ? entry.resourceTemplates.length
            : 0),
        ...(state === "failed" && startup?.error
          ? { error: startup.error }
          : {}),
      };
    });
  }

  async setMcpServerEnabled(
    name: string,
    enabled: boolean,
    cwd?: string,
  ): Promise<void> {
    if (!/^[A-Za-z0-9_-]{1,64}$/u.test(name)) {
      throw new Error("This MCP server name cannot be changed safely");
    }
    const configured = await this.configuredMcpServers(cwd);
    if (!configured.has(name)) {
      throw new Error("Unknown MCP server");
    }
    await this.transport.request("config/value/write", {
      keyPath: `mcp_servers.${name}.enabled`,
      value: enabled,
      mergeStrategy: "upsert",
    });
    await this.transport.request("config/mcpServer/reload", {});
    this.startupStates.set(name, {
      state: enabled ? "starting" : "ready",
    });
  }

  async listPermissionProfiles(
    cwd?: string,
  ): Promise<BrowserPermissionProfile[]> {
    const profiles: BrowserPermissionProfile[] = [];
    let cursor: string | undefined;
    do {
      const response = await this.transport.request("permissionProfile/list", {
        ...(cwd ? { cwd } : {}),
        ...(cursor ? { cursor } : {}),
        limit: 100,
      });
      if (!isRecord(response) || !Array.isArray(response.data)) {
        throw new Error("Codex returned an invalid permission profile list");
      }
      for (const entry of response.data) {
        if (
          isRecord(entry) &&
          typeof entry.id === "string" &&
          (entry.description === null ||
            typeof entry.description === "string") &&
          typeof entry.allowed === "boolean"
        ) {
          profiles.push({
            id: entry.id,
            description: entry.description,
            allowed: entry.allowed,
          });
        }
      }
      cursor =
        typeof response.nextCursor === "string"
          ? response.nextCursor
          : undefined;
    } while (cursor);
    return profiles;
  }

  async assertPermissionProfileAllowed(
    id: string,
    cwd?: string,
  ): Promise<void> {
    if (!/^:[A-Za-z0-9_-]{1,64}$/u.test(id)) {
      throw new Error("Invalid permission profile");
    }
    const profiles = await this.listPermissionProfiles(cwd);
    if (!profiles.some((profile) => profile.id === id && profile.allowed)) {
      throw new Error("Permission profile is not available for this project");
    }
  }

  private async configuredMcpServers(
    cwd?: string,
  ): Promise<Map<string, boolean>> {
    const response = await this.transport.request("config/read", {
      includeLayers: false,
      ...(cwd ? { cwd } : {}),
    });
    if (!isRecord(response) || !isRecord(response.config)) {
      throw new Error("Codex returned an invalid config snapshot");
    }
    const raw = response.config.mcp_servers ?? response.config.mcpServers;
    const configured = new Map<string, boolean>();
    if (!isRecord(raw)) {
      return configured;
    }
    for (const [name, value] of Object.entries(raw)) {
      if (isRecord(value)) {
        configured.set(name, value.enabled !== false);
      }
    }
    return configured;
  }

  private async mcpInventory(): Promise<Map<string, Record<string, unknown>>> {
    const inventory = new Map<string, Record<string, unknown>>();
    let cursor: string | undefined;
    do {
      const response = await this.transport.request("mcpServerStatus/list", {
        detail: "toolsAndAuthOnly",
        limit: 100,
        ...(cursor ? { cursor } : {}),
      });
      if (!isRecord(response) || !Array.isArray(response.data)) {
        throw new Error("Codex returned an invalid MCP server list");
      }
      for (const entry of response.data) {
        if (isRecord(entry) && typeof entry.name === "string") {
          inventory.set(entry.name, entry);
        }
      }
      cursor =
        typeof response.nextCursor === "string"
          ? response.nextCursor
          : undefined;
    } while (cursor);
    return inventory;
  }
}

function mcpAuthStatus(value: unknown): BrowserMcpServer["authStatus"] {
  return value === "unsupported" ||
    value === "notLoggedIn" ||
    value === "bearerToken" ||
    value === "oAuth"
    ? value
    : "unknown";
}

function sanitizeRuntimeError(value: string): string {
  return value
    .replace(/Bearer\s+\S+/giu, "credential")
    .replace(
      /(?:api[_-]?key|token|secret|password)\s*[:=]\s*\S+/giu,
      "credential",
    )
    .slice(0, 240);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
