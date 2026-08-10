import { isIP } from "node:net";
import { isAbsolute, resolve } from "node:path";

export type DesktopWorkspacePaths = {
  workspace: string;
  runtimeBinary: string;
  gatewayEntry: string;
  webRoot: string;
};

export function desktopWorkspacePaths(
  workspace: string,
): DesktopWorkspacePaths {
  if (!isAbsolute(workspace)) {
    throw new Error("Desktop requires an absolute EWS-runtime workspace path");
  }
  const resolvedWorkspace = resolve(workspace);
  return {
    workspace: resolvedWorkspace,
    runtimeBinary: resolve(
      resolvedWorkspace,
      "codex-rs",
      "target",
      "release",
      "codex",
    ),
    gatewayEntry: resolve(
      resolvedWorkspace,
      "product",
      "gateway",
      "dist",
      "src",
      "main.js",
    ),
    webRoot: resolve(resolvedWorkspace, "product", "web", "dist"),
  };
}

export function validatedExternalUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (
      (url.protocol !== "https:" && url.protocol !== "http:") ||
      url.username ||
      url.password ||
      isLocalHostname(url.hostname)
    ) {
      return undefined;
    }
    return url.href;
  } catch {
    return undefined;
  }
}

function isLocalHostname(value: string): boolean {
  const hostname = value.toLowerCase().replace(/^\[|\]$/gu, "");
  if (hostname === "localhost" || hostname.endsWith(".localhost")) return true;
  if (isIP(hostname) === 4) {
    const octets = hostname.split(".").map(Number);
    const first = octets[0] ?? 0;
    const second = octets[1] ?? 0;
    return (
      first === 10 ||
      first === 127 ||
      (first === 169 && second === 254) ||
      (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && second === 168)
    );
  }
  return (
    isIP(hostname) === 6 &&
    (hostname === "::1" ||
      hostname.startsWith("fc") ||
      hostname.startsWith("fd") ||
      hostname.startsWith("fe8") ||
      hostname.startsWith("fe9") ||
      hostname.startsWith("fea") ||
      hostname.startsWith("feb"))
  );
}
