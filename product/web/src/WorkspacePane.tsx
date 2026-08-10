import { useEffect, useRef, useState } from "react";

import {
  listWorkspaceArtifacts,
  listWorkspaceDirectory,
  readWorkspaceFile,
  workspaceArtifactUrl,
  writeWorkspaceFile,
  type Project,
  type WorkspaceArtifact,
  type WorkspaceDirectory,
  type WorkspaceTextFile,
} from "./api.js";
import { GitReview } from "./GitReview.js";

type WorkspacePaneProps = {
  project: Project;
  onClose: () => void;
  onProductStateChanged?: () => void | Promise<void>;
};

const DEFAULT_PANE_WIDTH = 560;
const MIN_PANE_WIDTH = 360;
const MAX_PANE_WIDTH = 960;
const PANE_WIDTH_KEY = "ews.workspacePaneWidth";

export function WorkspacePane({
  project,
  onClose,
  onProductStateChanged,
}: WorkspacePaneProps) {
  const [activeTab, setActiveTab] = useState<"files" | "artifacts" | "changes">(
    "files",
  );
  const [paneWidth, setPaneWidth] = useState(readPaneWidth);
  const resizeStart = useRef<{ pointerX: number; width: number } | undefined>(
    undefined,
  );
  const navigationRequest = useRef(0);
  const [directory, setDirectory] = useState<WorkspaceDirectory>();
  const [file, setFile] = useState<WorkspaceTextFile>();
  const [artifacts, setArtifacts] = useState<WorkspaceArtifact[]>([]);
  const [selectedArtifact, setSelectedArtifact] = useState<WorkspaceArtifact>();
  const [artifactsLoading, setArtifactsLoading] = useState(false);
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    setFile(undefined);
    setArtifacts([]);
    setSelectedArtifact(undefined);
    setDraft("");
    void openDirectory("");
  }, [project.id]);

  async function openDirectory(path: string): Promise<void> {
    const requestId = ++navigationRequest.current;
    setLoading(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const opened = await listWorkspaceDirectory(project.id, path);
      if (requestId === navigationRequest.current) {
        setDirectory(opened);
      }
    } catch (caught) {
      if (requestId === navigationRequest.current) {
        setError(errorMessage(caught, "无法读取项目目录。"));
      }
    } finally {
      if (requestId === navigationRequest.current) {
        setLoading(false);
      }
    }
  }

  async function openArtifacts(): Promise<void> {
    setActiveTab("artifacts");
    setArtifactsLoading(true);
    setError(undefined);
    try {
      setArtifacts(await listWorkspaceArtifacts(project.id));
    } catch (caught) {
      setError(errorMessage(caught, "无法读取项目工件。"));
    } finally {
      setArtifactsLoading(false);
    }
  }

  async function openArtifact(artifact: WorkspaceArtifact): Promise<void> {
    setSelectedArtifact(artifact);
    setNotice(undefined);
    if (artifact.editable) {
      await openFile(artifact.path);
    } else {
      navigationRequest.current += 1;
      setFile(undefined);
      setDraft("");
    }
  }

  async function openFile(path: string): Promise<void> {
    const requestId = ++navigationRequest.current;
    setLoading(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const opened = await readWorkspaceFile(project.id, path);
      if (requestId === navigationRequest.current) {
        setFile(opened);
        setDraft(opened.content);
      }
    } catch (caught) {
      if (requestId === navigationRequest.current) {
        setError(errorMessage(caught, "无法打开此文件。"));
      }
    } finally {
      if (requestId === navigationRequest.current) {
        setLoading(false);
      }
    }
  }

  async function saveFile(): Promise<void> {
    if (!file || draft === file.content) return;
    const requestId = navigationRequest.current;
    setSaving(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const saved = await writeWorkspaceFile(project.id, {
        path: file.path,
        content: draft,
        expectedVersion: file.version,
      });
      if (requestId !== navigationRequest.current) return;
      setFile(saved);
      setDraft(saved.content);
      setNotice("已保存");
    } catch (caught) {
      if (requestId === navigationRequest.current) {
        setError(errorMessage(caught, "无法保存此文件。"));
      }
    } finally {
      setSaving(false);
    }
  }

  const breadcrumbs = directory?.path ? directory.path.split("/") : [];

  function updatePaneWidth(value: number): void {
    const width = Math.min(MAX_PANE_WIDTH, Math.max(MIN_PANE_WIDTH, value));
    setPaneWidth(width);
    try {
      window.localStorage.setItem(PANE_WIDTH_KEY, String(width));
    } catch {
      // The pane remains resizable when browser storage is unavailable.
    }
  }

  return (
    <aside
      className="workspace-pane"
      aria-label="项目文件与变更"
      style={{ width: paneWidth }}
    >
      <div
        className="workspace-resizer"
        role="separator"
        aria-label="调整工作区宽度"
        aria-orientation="vertical"
        aria-valuemin={MIN_PANE_WIDTH}
        aria-valuemax={MAX_PANE_WIDTH}
        aria-valuenow={paneWidth}
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft") {
            event.preventDefault();
            updatePaneWidth(paneWidth + 32);
          }
          if (event.key === "ArrowRight") {
            event.preventDefault();
            updatePaneWidth(paneWidth - 32);
          }
        }}
        onPointerDown={(event) => {
          resizeStart.current = { pointerX: event.clientX, width: paneWidth };
          event.currentTarget.setPointerCapture?.(event.pointerId);
        }}
        onPointerMove={(event) => {
          if (!resizeStart.current) return;
          updatePaneWidth(
            resizeStart.current.width +
              resizeStart.current.pointerX -
              event.clientX,
          );
        }}
        onPointerUp={(event) => {
          resizeStart.current = undefined;
          event.currentTarget.releasePointerCapture?.(event.pointerId);
        }}
      />
      <header className="workspace-pane-header">
        <div>
          <p>工作区</p>
          <h2>{project.name}</h2>
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label="关闭工作区"
          onClick={onClose}
        >
          ×
        </button>
      </header>
      <div className="workspace-tabs" role="tablist" aria-label="工作区视图">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "artifacts"}
          onClick={() => void openArtifacts()}
        >
          工件
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "files"}
          onClick={() => setActiveTab("files")}
        >
          文件
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "changes"}
          onClick={() => setActiveTab("changes")}
        >
          Changes
        </button>
      </div>
      {activeTab === "files" ? (
        <div className="workspace-file-layout">
          <nav className="workspace-browser" aria-label="项目文件">
            <div className="workspace-breadcrumbs">
              <button type="button" onClick={() => void openDirectory("")}>
                {project.name}
              </button>
              {breadcrumbs.map((part, index) => {
                const path = breadcrumbs.slice(0, index + 1).join("/");
                return (
                  <span key={path}>
                    <span aria-hidden="true">/</span>
                    <button
                      type="button"
                      onClick={() => void openDirectory(path)}
                    >
                      {part}
                    </button>
                  </span>
                );
              })}
            </div>
            {loading && !directory ? (
              <p className="workspace-empty">正在读取…</p>
            ) : null}
            <div className="workspace-entry-list">
              {directory?.entries.map((entry) => (
                <button
                  type="button"
                  key={entry.path}
                  className="workspace-entry"
                  aria-label={`${entry.kind === "directory" ? "打开文件夹" : "打开文件"} ${entry.name}`}
                  onClick={() =>
                    void (entry.kind === "directory"
                      ? openDirectory(entry.path)
                      : openFile(entry.path))
                  }
                >
                  <span aria-hidden="true">
                    {entry.kind === "directory" ? "▸" : "◇"}
                  </span>
                  <span>{entry.name}</span>
                </button>
              ))}
            </div>
          </nav>
          <section className="workspace-editor" aria-label="文件编辑器">
            {file ? (
              <>
                <header className="workspace-editor-header">
                  <div>
                    <strong>{file.path.split("/").at(-1)}</strong>
                    <span>{file.path}</span>
                  </div>
                  <button
                    type="button"
                    className="workspace-save"
                    aria-label={`保存 ${file.path}`}
                    disabled={saving || draft === file.content}
                    onClick={() => void saveFile()}
                  >
                    {saving ? "保存中…" : "保存"}
                  </button>
                </header>
                <textarea
                  aria-label={`编辑 ${file.path}`}
                  value={draft}
                  spellCheck={false}
                  onChange={(event) => {
                    setDraft(event.target.value);
                    setNotice(undefined);
                  }}
                />
              </>
            ) : (
              <div className="workspace-empty workspace-editor-empty">
                <span aria-hidden="true">◇</span>
                <p>选择一个文本文件进行预览和编辑</p>
              </div>
            )}
          </section>
        </div>
      ) : activeTab === "artifacts" ? (
        <div className="workspace-file-layout artifact-layout">
          <nav
            className="workspace-browser artifact-list"
            aria-label="项目工件"
          >
            {artifactsLoading ? (
              <p className="workspace-empty">正在发现报告、文档、图片和数据…</p>
            ) : artifacts.length ? (
              artifacts.map((artifact) => (
                <button
                  type="button"
                  key={artifact.path}
                  className={`workspace-entry ${
                    selectedArtifact?.path === artifact.path ? "is-active" : ""
                  }`}
                  aria-label={`预览工件 ${artifact.path}`}
                  onClick={() => void openArtifact(artifact)}
                >
                  <span aria-hidden="true">
                    {artifact.kind === "image"
                      ? "▧"
                      : artifact.kind === "data"
                        ? "▦"
                        : "◇"}
                  </span>
                  <span>{artifact.path}</span>
                  <small>{formatArtifactSize(artifact.size)}</small>
                </button>
              ))
            ) : (
              <p className="workspace-empty">尚未发现可预览工件。</p>
            )}
          </nav>
          <section
            className="workspace-editor artifact-preview"
            aria-label="工件预览"
          >
            {selectedArtifact?.editable && file ? (
              <>
                <header className="workspace-editor-header">
                  <div>
                    <strong>{file.path.split("/").at(-1)}</strong>
                    <span>{file.path}</span>
                  </div>
                  <button
                    type="button"
                    className="workspace-save"
                    aria-label={`保存 ${file.path}`}
                    disabled={saving || draft === file.content}
                    onClick={() => void saveFile()}
                  >
                    {saving ? "保存中…" : "保存"}
                  </button>
                </header>
                <textarea
                  aria-label={`编辑 ${file.path}`}
                  value={draft}
                  spellCheck={false}
                  onChange={(event) => {
                    setDraft(event.target.value);
                    setNotice(undefined);
                  }}
                />
              </>
            ) : selectedArtifact?.kind === "image" ? (
              <img
                src={workspaceArtifactUrl(project.id, selectedArtifact.path)}
                alt={selectedArtifact.path}
              />
            ) : selectedArtifact?.mimeType === "application/pdf" ? (
              <iframe
                src={workspaceArtifactUrl(project.id, selectedArtifact.path)}
                title={`PDF 预览 ${selectedArtifact.path}`}
              />
            ) : selectedArtifact ? (
              <div className="workspace-empty workspace-editor-empty">
                <strong>{selectedArtifact.path}</strong>
                <p>此格式的内嵌预览尚未接入；文件仍保留在当前项目中。</p>
              </div>
            ) : (
              <div className="workspace-empty workspace-editor-empty">
                <span aria-hidden="true">◇</span>
                <p>选择工件进行预览；文本报告可直接编辑。</p>
              </div>
            )}
          </section>
        </div>
      ) : (
        <GitReview
          projectId={project.id}
          onProductStateChanged={onProductStateChanged}
        />
      )}
      {activeTab !== "changes" && error ? (
        <p className="workspace-notice is-error" role="alert">
          {error}
        </p>
      ) : null}
      {activeTab !== "changes" && notice ? (
        <p className="workspace-notice" role="status">
          {notice}
        </p>
      ) : null}
    </aside>
  );
}

function formatArtifactSize(size: number): string {
  if (size < 1_024) return `${size} B`;
  if (size < 1_024 * 1_024) return `${Math.round(size / 1_024)} KB`;
  return `${Math.round(size / (1_024 * 1_024))} MB`;
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function readPaneWidth(): number {
  try {
    const stored = Number.parseInt(
      window.localStorage.getItem(PANE_WIDTH_KEY) ?? "",
      10,
    );
    if (Number.isFinite(stored)) {
      return Math.min(MAX_PANE_WIDTH, Math.max(MIN_PANE_WIDTH, stored));
    }
  } catch {
    // Fall back to a stable width when browser storage is unavailable.
  }
  return DEFAULT_PANE_WIDTH;
}
