import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { extname, relative, resolve, sep } from "node:path";

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "base-uri 'none'",
  "connect-src 'self'",
  "font-src 'self' data:",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "object-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
].join("; ");

const API_METHODS = new Set(["DELETE", "GET", "HEAD", "PATCH", "POST", "PUT"]);

type DesktopWebServerOptions = {
  webRoot: string;
  gatewayOrigin: string;
  port?: number;
};

/** Serves the built renderer and forwards its same-origin `/api` traffic. */
export class DesktopWebServer {
  private server: Server | undefined;
  private canonicalRoot: string | undefined;

  constructor(private readonly options: DesktopWebServerOptions) {}

  async start(): Promise<string> {
    if (this.server) throw new Error("Desktop Web server is already running");
    this.canonicalRoot = await realpath(this.options.webRoot);
    this.server = createServer((request, response) => {
      void this.handle(request, response).catch(() => {
        if (!response.headersSent) {
          response.writeHead(500, securityHeaders("text/plain; charset=utf-8"));
        }
        response.end("Desktop renderer request failed");
      });
    });
    await new Promise<void>((resolvePromise, reject) => {
      this.server?.once("error", reject);
      this.server?.listen(this.options.port ?? 0, "127.0.0.1", resolvePromise);
    });
    const address = this.server.address();
    if (!address || typeof address === "string") {
      throw new Error("Desktop Web server address is unavailable");
    }
    return `http://127.0.0.1:${address.port}`;
  }

  async close(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    if (!server) return;
    await new Promise<void>((resolvePromise, reject) =>
      server.close((error) => (error ? reject(error) : resolvePromise())),
    );
  }

  private async handle(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      if (!request.method || !API_METHODS.has(request.method)) {
        response.writeHead(405, securityHeaders("text/plain; charset=utf-8"));
        response.end("Method not allowed");
        return;
      }
      this.proxyApi(request, response);
      return;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, securityHeaders("text/plain; charset=utf-8"));
      response.end("Method not allowed");
      return;
    }
    const requestedPath = decodeURIComponent(url.pathname);
    const relativePath =
      requestedPath === "/" ? "index.html" : requestedPath.slice(1);
    const candidate = await this.safeStaticFile(relativePath);
    const file =
      candidate ??
      (extname(relativePath) === ""
        ? await this.safeStaticFile("index.html")
        : undefined);
    if (!file) {
      response.writeHead(404, securityHeaders("text/plain; charset=utf-8"));
      response.end("Renderer build is missing");
      return;
    }
    response.writeHead(200, securityHeaders(contentTypeFor(file)));
    if (request.method === "HEAD") {
      response.end();
      return;
    }
    createReadStream(file).pipe(response);
  }

  private proxyApi(request: IncomingMessage, response: ServerResponse): void {
    const upstreamUrl = new URL(
      request.url ?? "/api",
      this.options.gatewayOrigin,
    );
    const upstream = httpRequest(
      upstreamUrl,
      {
        method: request.method,
        headers: proxyRequestHeaders(request, upstreamUrl.host),
      },
      (upstreamResponse) => {
        const headers: Record<string, string | string[]> = {};
        for (const name of [
          "cache-control",
          "content-type",
          "x-content-type-options",
        ]) {
          const value = upstreamResponse.headers[name];
          if (value !== undefined) headers[name] = value;
        }
        response.writeHead(upstreamResponse.statusCode ?? 502, headers);
        upstreamResponse.pipe(response);
      },
    );
    upstream.once("error", () => {
      if (!response.headersSent) {
        response.writeHead(502, { "Content-Type": "application/json" });
      }
      response.end('{"error":"Gateway unavailable"}');
    });
    request.pipe(upstream);
  }

  private async safeStaticFile(path: string): Promise<string | undefined> {
    const root = this.canonicalRoot;
    if (!root || path.length === 0 || path.length > 2_048) return undefined;
    const candidate = resolve(root, path);
    const scoped = relative(root, candidate);
    if (scoped === ".." || scoped.startsWith(`..${sep}`)) return undefined;
    try {
      const canonical = await realpath(candidate);
      const canonicalScoped = relative(root, canonical);
      if (
        canonicalScoped === ".." ||
        canonicalScoped.startsWith(`..${sep}`) ||
        !(await stat(canonical)).isFile()
      ) {
        return undefined;
      }
      return canonical;
    } catch {
      return undefined;
    }
  }
}

function proxyRequestHeaders(
  request: IncomingMessage,
  host: string,
): Record<string, string | string[]> {
  const headers: Record<string, string | string[]> = { host };
  for (const name of [
    "accept",
    "cache-control",
    "content-type",
    "last-event-id",
  ]) {
    const value = request.headers[name];
    if (value !== undefined) headers[name] = value;
  }
  return headers;
}

function securityHeaders(contentType: string): Record<string, string> {
  return {
    "Cache-Control": "no-store",
    "Content-Security-Policy": CONTENT_SECURITY_POLICY,
    "Content-Type": contentType,
    "Cross-Origin-Opener-Policy": "same-origin",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  };
}

function contentTypeFor(path: string): string {
  const types: Record<string, string> = {
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".jpeg": "image/jpeg",
    ".jpg": "image/jpeg",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".webp": "image/webp",
  };
  return types[extname(path).toLowerCase()] ?? "application/octet-stream";
}
