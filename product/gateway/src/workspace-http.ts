import type { IncomingMessage, ServerResponse } from "node:http";

import { GitWorkspaceService } from "./git-workspace-service.js";
import type { ProductStateStore } from "./product-state-store.js";
import { WorkspaceService } from "./workspace-service.js";

const MAX_FILE_BODY_BYTES = 2_100_000;
const MAX_GIT_BODY_BYTES = 64_000;

/** Routes project-scoped file and Git requests to trusted cwd services. */
export class WorkspaceHttp {
  private readonly files: WorkspaceService;
  private readonly git: GitWorkspaceService;

  constructor(private readonly projects: ProductStateStore) {
    this.files = new WorkspaceService(projects);
    this.git = new GitWorkspaceService(projects);
  }

  async handle(
    url: URL,
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<boolean> {
    const filesMatch = url.pathname.match(
      /^\/api\/projects\/(project_[A-Za-z0-9_-]+)\/files$/u,
    );
    const fileMatch = url.pathname.match(
      /^\/api\/projects\/(project_[A-Za-z0-9_-]+)\/file$/u,
    );
    const artifactsMatch = url.pathname.match(
      /^\/api\/projects\/(project_[A-Za-z0-9_-]+)\/artifacts$/u,
    );
    const artifactMatch = url.pathname.match(
      /^\/api\/projects\/(project_[A-Za-z0-9_-]+)\/artifact$/u,
    );
    const gitStatusMatch = url.pathname.match(
      /^\/api\/projects\/(project_[A-Za-z0-9_-]+)\/git\/status$/u,
    );
    const gitDiffMatch = url.pathname.match(
      /^\/api\/projects\/(project_[A-Za-z0-9_-]+)\/git\/diff$/u,
    );
    const gitDetailsMatch = url.pathname.match(
      /^\/api\/projects\/(project_[A-Za-z0-9_-]+)\/git\/details$/u,
    );
    const gitStageMatch = url.pathname.match(
      /^\/api\/projects\/(project_[A-Za-z0-9_-]+)\/git\/stage$/u,
    );
    const gitCommitMatch = url.pathname.match(
      /^\/api\/projects\/(project_[A-Za-z0-9_-]+)\/git\/commit$/u,
    );
    const gitPushMatch = url.pathname.match(
      /^\/api\/projects\/(project_[A-Za-z0-9_-]+)\/git\/push$/u,
    );
    const gitBranchMatch = url.pathname.match(
      /^\/api\/projects\/(project_[A-Za-z0-9_-]+)\/git\/branch$/u,
    );
    const gitWorktreeMatch = url.pathname.match(
      /^\/api\/projects\/(project_[A-Za-z0-9_-]+)\/git\/worktree$/u,
    );

    const filesProjectId = filesMatch?.[1];
    if (request.method === "GET" && filesProjectId) {
      const directory = await this.files.list(
        filesProjectId,
        url.searchParams.get("path") ?? "",
      );
      sendJson(response, 200, { directory });
      return true;
    }

    const fileProjectId = fileMatch?.[1];
    if (request.method === "GET" && fileProjectId) {
      const file = await this.files.read(
        fileProjectId,
        requireFilePath(url.searchParams.get("path")),
      );
      sendJson(response, 200, { file });
      return true;
    }
    if (request.method === "PUT" && fileProjectId) {
      const update = parseWorkspaceWrite(
        await readJson(request, MAX_FILE_BODY_BYTES),
      );
      const file = await this.files.write(fileProjectId, update.path, update);
      sendJson(response, 200, { file });
      return true;
    }

    const artifactsProjectId = artifactsMatch?.[1];
    if (request.method === "GET" && artifactsProjectId) {
      const artifacts = await this.files.listArtifacts(artifactsProjectId);
      sendJson(response, 200, { artifacts });
      return true;
    }

    const artifactProjectId = artifactMatch?.[1];
    if (request.method === "GET" && artifactProjectId) {
      const artifact = await this.files.readArtifact(
        artifactProjectId,
        requireFilePath(url.searchParams.get("path")),
      );
      response.writeHead(200, {
        "Cache-Control": "no-store",
        "Content-Disposition": "inline",
        "Content-Length": artifact.content.byteLength,
        "Content-Type": artifact.mimeType,
        "X-Content-Type-Options": "nosniff",
      });
      response.end(artifact.content);
      return true;
    }

    const gitStatusProjectId = gitStatusMatch?.[1];
    if (request.method === "GET" && gitStatusProjectId) {
      const status = await this.git.status(gitStatusProjectId);
      sendJson(response, 200, { status });
      return true;
    }

    const gitDiffProjectId = gitDiffMatch?.[1];
    if (request.method === "GET" && gitDiffProjectId) {
      const view = url.searchParams.get("view");
      if (view !== "staged" && view !== "unstaged") {
        throw new Error("A valid Git diff view is required");
      }
      const diff = await this.git.diff(
        gitDiffProjectId,
        requireFilePath(url.searchParams.get("path")),
        view,
      );
      sendJson(response, 200, { diff });
      return true;
    }

    const gitDetailsProjectId = gitDetailsMatch?.[1];
    if (request.method === "GET" && gitDetailsProjectId) {
      const details = await this.git.details(gitDetailsProjectId);
      sendJson(response, 200, { details });
      return true;
    }

    const gitStageProjectId = gitStageMatch?.[1];
    if (request.method === "POST" && gitStageProjectId) {
      const { paths } = parseGitStage(
        await readJson(request, MAX_GIT_BODY_BYTES),
      );
      const result = await this.git.stage(gitStageProjectId, paths);
      sendJson(response, 200, { result });
      return true;
    }

    const gitCommitProjectId = gitCommitMatch?.[1];
    if (request.method === "POST" && gitCommitProjectId) {
      const { message } = parseGitCommit(
        await readJson(request, MAX_GIT_BODY_BYTES),
      );
      const result = await this.git.commit(gitCommitProjectId, message);
      sendJson(response, 200, { result });
      return true;
    }

    const gitPushProjectId = gitPushMatch?.[1];
    if (request.method === "POST" && gitPushProjectId) {
      const result = await this.git.push(gitPushProjectId);
      sendJson(response, 200, { result });
      return true;
    }

    const gitBranchProjectId = gitBranchMatch?.[1];
    if (request.method === "POST" && gitBranchProjectId) {
      const branch = parseGitBranch(
        await readJson(request, MAX_GIT_BODY_BYTES),
      );
      const result = await this.git.switchBranch(
        gitBranchProjectId,
        branch.name,
        branch.create,
      );
      sendJson(response, 200, { result });
      return true;
    }

    const gitWorktreeProjectId = gitWorktreeMatch?.[1];
    if (request.method === "POST" && gitWorktreeProjectId) {
      const input = parseGitWorktree(
        await readJson(request, MAX_GIT_BODY_BYTES),
      );
      const worktree = await this.git.createWorktree(
        gitWorktreeProjectId,
        input.branch,
        input.createBranch,
      );
      const project = await this.projects.addProject({
        cwd: worktree.path,
        name: input.branch,
      });
      sendJson(response, 201, { worktree, project });
      return true;
    }
    return false;
  }
}

async function readJson(
  request: IncomingMessage,
  maxBytes: number,
): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > maxBytes) {
      throw new Error("Request body is too large");
    }
    chunks.push(buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function parseWorkspaceWrite(value: unknown): {
  path: string;
  content: string;
  expectedVersion: string;
} {
  if (
    !isRecord(value) ||
    Object.keys(value).some(
      (key) => key !== "path" && key !== "content" && key !== "expectedVersion",
    ) ||
    typeof value.path !== "string" ||
    typeof value.content !== "string" ||
    typeof value.expectedVersion !== "string" ||
    !/^[a-f0-9]{64}$/u.test(value.expectedVersion)
  ) {
    throw new Error("Invalid workspace file update");
  }
  return {
    path: requireFilePath(value.path),
    content: value.content,
    expectedVersion: value.expectedVersion,
  };
}

function parseGitStage(value: unknown): { paths: string[] } {
  if (
    !hasExactKeys(value, ["paths"]) ||
    !Array.isArray(value.paths) ||
    value.paths.some((path) => typeof path !== "string")
  ) {
    throw new Error("Invalid Git stage request");
  }
  return { paths: value.paths };
}

function parseGitCommit(value: unknown): { message: string } {
  if (!hasExactKeys(value, ["message"]) || typeof value.message !== "string") {
    throw new Error("Invalid Git commit request");
  }
  return { message: value.message };
}

function parseGitBranch(value: unknown): { name: string; create: boolean } {
  if (
    !hasExactKeys(value, ["name", "create"]) ||
    typeof value.name !== "string" ||
    typeof value.create !== "boolean"
  ) {
    throw new Error("Invalid Git branch request");
  }
  return { name: value.name, create: value.create };
}

function parseGitWorktree(value: unknown): {
  branch: string;
  createBranch: boolean;
} {
  if (
    !hasExactKeys(value, ["branch", "createBranch"]) ||
    typeof value.branch !== "string" ||
    typeof value.createBranch !== "boolean"
  ) {
    throw new Error("Invalid Git worktree request");
  }
  return { branch: value.branch, createBranch: value.createBranch };
}

function hasExactKeys(
  value: unknown,
  keys: readonly string[],
): value is Record<string, unknown> {
  return (
    isRecord(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

function requireFilePath(value: string | null): string {
  if (!value?.trim()) {
    throw new Error("A workspace file path is required");
  }
  return value;
}

function sendJson(
  response: ServerResponse,
  status: number,
  body: unknown,
): void {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
  });
  response.end(JSON.stringify(body));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
