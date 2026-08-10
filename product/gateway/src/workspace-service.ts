import { createHash, randomUUID } from "node:crypto";
import {
  chmod,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, extname, relative, resolve, sep } from "node:path";

import type { ProductStateStore } from "./product-state-store.js";

export type WorkspaceEntry = {
  name: string;
  path: string;
  kind: "directory" | "file";
  editable: boolean;
};

export type WorkspaceDirectory = {
  path: string;
  entries: WorkspaceEntry[];
};

export type WorkspaceTextFile = {
  path: string;
  content: string;
  language: string;
  version: string;
};

export type WorkspaceArtifact = {
  path: string;
  kind: "document" | "image" | "data";
  mimeType: string;
  editable: boolean;
  size: number;
  modifiedAt: string;
};

export type WorkspaceArtifactContent = {
  content: Buffer;
  mimeType: string;
};

type WorkspaceWrite = {
  content: string;
  expectedVersion: string;
};

const MAX_TEXT_FILE_BYTES = 1024 * 1024;
const MAX_ARTIFACT_BYTES = 10 * 1024 * 1024;
const MAX_ARTIFACTS = 200;
const MAX_ARTIFACT_DEPTH = 6;
const SKIPPED_ARTIFACT_DIRECTORIES = new Set([
  ".git",
  ".next",
  "dist",
  "node_modules",
  "target",
]);
const ARTIFACT_EXTENSIONS = new Map<
  string,
  { kind: WorkspaceArtifact["kind"]; mimeType: string; editable: boolean }
>([
  [".csv", { kind: "data", mimeType: "text/csv", editable: true }],
  [
    ".docx",
    {
      kind: "document",
      mimeType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      editable: false,
    },
  ],
  [".gif", { kind: "image", mimeType: "image/gif", editable: false }],
  [".html", { kind: "document", mimeType: "text/html", editable: true }],
  [".jpeg", { kind: "image", mimeType: "image/jpeg", editable: false }],
  [".jpg", { kind: "image", mimeType: "image/jpeg", editable: false }],
  [".json", { kind: "data", mimeType: "application/json", editable: true }],
  [".md", { kind: "document", mimeType: "text/markdown", editable: true }],
  [".pdf", { kind: "document", mimeType: "application/pdf", editable: false }],
  [".png", { kind: "image", mimeType: "image/png", editable: false }],
  [".txt", { kind: "document", mimeType: "text/plain", editable: true }],
  [".webp", { kind: "image", mimeType: "image/webp", editable: false }],
]);

const EDITABLE_EXTENSIONS = new Set([
  "",
  ".c",
  ".conf",
  ".cpp",
  ".css",
  ".csv",
  ".env",
  ".go",
  ".h",
  ".html",
  ".ini",
  ".java",
  ".js",
  ".json",
  ".jsx",
  ".md",
  ".py",
  ".rs",
  ".scss",
  ".sh",
  ".sql",
  ".toml",
  ".ts",
  ".tsx",
  ".txt",
  ".xml",
  ".yaml",
  ".yml",
]);

export class WorkspaceService {
  constructor(private readonly projects: ProductStateStore) {}

  async list(projectId: string, path: string): Promise<WorkspaceDirectory> {
    const { root, absolutePath, relativePath } = await this.resolvePath(
      projectId,
      path,
    );
    const entries = await readdir(absolutePath, { withFileTypes: true });
    const visible = entries
      .filter((entry) => entry.isDirectory() || entry.isFile())
      .map((entry) => {
        const entryPath = toProductPath(
          relative(root, resolve(absolutePath, entry.name)),
        );
        const kind = entry.isDirectory() ? "directory" : "file";
        return {
          name: entry.name,
          path: entryPath,
          kind,
          editable:
            kind === "file" &&
            EDITABLE_EXTENSIONS.has(extname(entry.name).toLowerCase()),
        } satisfies WorkspaceEntry;
      })
      .sort((left, right) => {
        if (left.kind !== right.kind) {
          return left.kind === "directory" ? -1 : 1;
        }
        return left.name.localeCompare(right.name, undefined, {
          numeric: true,
          sensitivity: "base",
        });
      });
    return { path: relativePath, entries: visible };
  }

  async read(projectId: string, path: string): Promise<WorkspaceTextFile> {
    const { absolutePath, relativePath } = await this.resolvePath(
      projectId,
      path,
    );
    const content = await readTextFile(absolutePath);
    return {
      path: relativePath,
      content,
      language: languageForPath(relativePath),
      version: versionFor(content),
    };
  }

  async listArtifacts(projectId: string): Promise<WorkspaceArtifact[]> {
    const { root } = await this.resolvePath(projectId, "");
    const artifacts: WorkspaceArtifact[] = [];
    const directories: Array<{ path: string; depth: number }> = [
      { path: root, depth: 0 },
    ];
    while (directories.length && artifacts.length < MAX_ARTIFACTS) {
      const current = directories.shift()!;
      const entries = await readdir(current.path, { withFileTypes: true });
      for (const entry of entries) {
        if (
          entry.isDirectory() &&
          current.depth < MAX_ARTIFACT_DEPTH &&
          !SKIPPED_ARTIFACT_DIRECTORIES.has(entry.name)
        ) {
          directories.push({
            path: resolve(current.path, entry.name),
            depth: current.depth + 1,
          });
          continue;
        }
        if (!entry.isFile()) continue;
        const descriptor = ARTIFACT_EXTENSIONS.get(
          extname(entry.name).toLowerCase(),
        );
        if (!descriptor) continue;
        const absolutePath = resolve(current.path, entry.name);
        const info = await stat(absolutePath);
        artifacts.push({
          path: toProductPath(relative(root, absolutePath)),
          ...descriptor,
          size: info.size,
          modifiedAt: info.mtime.toISOString(),
        });
        if (artifacts.length >= MAX_ARTIFACTS) break;
      }
    }
    return artifacts.sort(
      (left, right) =>
        right.modifiedAt.localeCompare(left.modifiedAt) ||
        left.path.localeCompare(right.path),
    );
  }

  async readArtifact(
    projectId: string,
    path: string,
  ): Promise<WorkspaceArtifactContent> {
    const descriptor = ARTIFACT_EXTENSIONS.get(extname(path).toLowerCase());
    if (!descriptor || descriptor.editable) {
      throw new Error("This artifact must be opened through the text editor");
    }
    const { absolutePath } = await this.resolvePath(projectId, path);
    const info = await stat(absolutePath);
    if (!info.isFile() || info.size > MAX_ARTIFACT_BYTES) {
      throw new Error("Artifact is unavailable or too large to preview");
    }
    return {
      content: await readFile(absolutePath),
      mimeType: descriptor.mimeType,
    };
  }

  async write(
    projectId: string,
    path: string,
    update: WorkspaceWrite,
  ): Promise<WorkspaceTextFile> {
    if (Buffer.byteLength(update.content) > MAX_TEXT_FILE_BYTES) {
      throw new Error("Workspace text file is too large");
    }
    const { absolutePath, relativePath } = await this.resolvePath(
      projectId,
      path,
    );
    const current = await readTextFile(absolutePath);
    if (versionFor(current) !== update.expectedVersion) {
      throw new Error("This file changed since it was opened");
    }
    const mode = (await stat(absolutePath)).mode & 0o777;
    const temporary = resolve(
      dirname(absolutePath),
      `.${randomUUID()}.ews-runtime.tmp`,
    );
    try {
      await writeFile(temporary, update.content, { encoding: "utf8", mode });
      await chmod(temporary, mode);
      await rename(temporary, absolutePath);
    } finally {
      await rm(temporary, { force: true });
    }
    return {
      path: relativePath,
      content: update.content,
      language: languageForPath(relativePath),
      version: versionFor(update.content),
    };
  }

  private async resolvePath(
    projectId: string,
    path: string,
  ): Promise<{ root: string; absolutePath: string; relativePath: string }> {
    const project = this.projects.project(projectId);
    const root = await realpath(project.cwd);
    const absolutePath = await realpath(resolve(root, path));
    const relativePath = toProductPath(relative(root, absolutePath));
    if (relativePath === ".." || relativePath.startsWith(`..${sep}`)) {
      throw new Error("Workspace path must stay inside the project");
    }
    return { root, absolutePath, relativePath };
  }
}

function toProductPath(path: string): string {
  return path.split(sep).join("/");
}

async function readTextFile(path: string): Promise<string> {
  const info = await stat(path);
  if (!info.isFile()) {
    throw new Error("Workspace path is not a file");
  }
  if (info.size > MAX_TEXT_FILE_BYTES) {
    throw new Error("Workspace text file is too large");
  }
  const contents = await readFile(path);
  if (contents.includes(0)) {
    throw new Error("Workspace file is not text");
  }
  try {
    return new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(contents);
  } catch {
    throw new Error("Workspace file is not UTF-8 text");
  }
}

function versionFor(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

function languageForPath(path: string): string {
  switch (extname(path).toLowerCase()) {
    case ".css":
    case ".scss":
      return "css";
    case ".html":
      return "html";
    case ".js":
    case ".jsx":
      return "javascript";
    case ".json":
      return "json";
    case ".md":
      return "markdown";
    case ".py":
      return "python";
    case ".rs":
      return "rust";
    case ".sh":
      return "shell";
    case ".sql":
      return "sql";
    case ".toml":
      return "toml";
    case ".ts":
    case ".tsx":
      return "typescript";
    case ".xml":
      return "xml";
    case ".yaml":
    case ".yml":
      return "yaml";
    default:
      return "plaintext";
  }
}
