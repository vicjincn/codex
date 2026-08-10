import type {
  BrowserMcpServer,
  ProjectCapabilities,
  RuntimeInfo,
} from "./api.js";

export type SettingsSection = "usage" | "settings" | "help";
export type ReasoningPreference = "providerDefault" | "low" | "medium" | "high";

export function SettingsDialog({
  section,
  runtime,
  capabilities,
  loading,
  error,
  reasoningEffort,
  permissionProfile,
  changingMcp,
  onClose,
  onReasoningEffortChange,
  onPermissionProfileChange,
  onToggleMcp,
}: {
  section: SettingsSection;
  runtime: RuntimeInfo | undefined;
  capabilities: ProjectCapabilities | undefined;
  loading: boolean;
  error: string | undefined;
  reasoningEffort: ReasoningPreference;
  permissionProfile: string;
  changingMcp: string | undefined;
  onClose: () => void;
  onReasoningEffortChange: (value: ReasoningPreference) => void;
  onPermissionProfileChange: (value: string) => void;
  onToggleMcp: (server: BrowserMcpServer) => void;
}) {
  return (
    <div className="settings-backdrop" role="presentation">
      <section
        className="settings-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="EWS-runtime 设置"
      >
        <header>
          <div>
            <p>EWS-runtime</p>
            <h2>
              {section === "usage"
                ? "用量"
                : section === "help"
                  ? "帮助与诊断"
                  : "设置"}
            </h2>
          </div>
          <button type="button" aria-label="关闭设置" onClick={onClose}>
            ×
          </button>
        </header>

        {section === "usage" ? (
          <section className="settings-section">
            <h3>模型用量</h3>
            <p>
              当前模型为 {runtime?.modelDisplayName ?? "正在读取"}，provider 为{" "}
              {runtime?.modelProvider ?? "正在读取"}。
            </p>
            <div className="unavailable-card">
              第三方 provider 尚未向 Gateway 提供可验证的用量接口 · 尚未接入
            </div>
          </section>
        ) : null}

        {section === "settings" ? (
          <>
            <section className="settings-section settings-grid">
              <label>
                <span>推理强度</span>
                <select
                  aria-label="推理强度"
                  value={reasoningEffort}
                  onChange={(event) =>
                    onReasoningEffortChange(
                      event.target.value as ReasoningPreference,
                    )
                  }
                >
                  <option value="providerDefault">Provider 默认</option>
                  <option value="low">低</option>
                  <option value="medium">中</option>
                  <option value="high">高</option>
                </select>
              </label>
              <label>
                <span>Sandbox / 权限配置</span>
                <select
                  aria-label="权限配置"
                  value={permissionProfile}
                  onChange={(event) =>
                    onPermissionProfileChange(event.target.value)
                  }
                >
                  <option value="">Runtime 默认</option>
                  {(capabilities?.permissionProfiles ?? []).map((profile) => (
                    <option
                      key={profile.id}
                      value={profile.id}
                      disabled={!profile.allowed}
                    >
                      {profile.description
                        ? `${profile.id} · ${profile.description}`
                        : profile.id}
                    </option>
                  ))}
                </select>
              </label>
            </section>

            <section className="settings-section diagnostic-list">
              <h3>Runtime 与 Gateway</h3>
              <p>
                当前模型：{runtime?.modelDisplayName ?? "正在读取"} · Provider：
                {runtime?.modelProvider ?? "正在读取"} · 推理：{reasoningEffort}
              </p>
              <Diagnostic label="Gateway" value={runtime?.status} />
              <Diagnostic label="Runtime" value={runtime?.runtime} />
              <p className="diagnostic-note">
                Sandbox 与权限选项来自当前 fork 的 Codex
                runtime；浏览器只提交所选 profile ID，不提交任意策略或本地路径。
              </p>
            </section>

            <section className="settings-section">
              <h3>MCP servers</h3>
              {loading ? <p role="status">正在读取 Codex MCP 状态…</p> : null}
              {error ? <p role="alert">{error}</p> : null}
              {!loading && !error && !capabilities?.mcpServers.length ? (
                <p className="settings-empty">
                  当前 Codex 配置没有 MCP server。
                </p>
              ) : null}
              <div className="mcp-list">
                {(capabilities?.mcpServers ?? []).map((server) => (
                  <article key={server.name}>
                    <div>
                      <strong>{server.name}</strong>
                      <small>
                        {mcpStateLabel(server.state)} · {server.toolCount}{" "}
                        个工具 · {server.resourceCount} 个资源
                      </small>
                      {server.error ? <p>{server.error}</p> : null}
                    </div>
                    <button
                      type="button"
                      aria-label={`${server.enabled ? "停用" : "启用"} MCP ${server.name}`}
                      disabled={
                        changingMcp === server.name ||
                        !/^[A-Za-z0-9_-]{1,64}$/u.test(server.name)
                      }
                      onClick={() => onToggleMcp(server)}
                    >
                      {changingMcp === server.name
                        ? "正在更新"
                        : server.enabled
                          ? "停用"
                          : "启用"}
                    </button>
                  </article>
                ))}
              </div>
            </section>

            <section className="settings-section">
              <h3>Skills</h3>
              {capabilities?.skills.length ? (
                <ul className="skill-list">
                  {capabilities.skills.map((skill) => (
                    <li key={skill.name}>
                      <strong>${skill.name}</strong>
                      <span>{skill.description}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="settings-empty">当前项目没有可用 Skill。</p>
              )}
            </section>

            <section className="settings-section">
              <h3>Git、Worktree 与终端</h3>
              <p>
                Git 状态、bounded diff、Stage、Commit、Push、分支与 Worktree
                位于项目工作区；所有写操作都通过可信 project ID 解析 cwd。
              </p>
              <p className="diagnostic-note">
                终端输出显示受限输出、可信
                cwd、退出码和耗时；运行中的操作使用对话停止按钮中断。
              </p>
            </section>

            <section className="settings-section">
              <h3>桌面集成</h3>
              <p>
                {window.ewsDesktop
                  ? "Electron 安全壳已启用：context isolation、sandbox、受限 preload 与系统文件夹选择器已生效。"
                  : "当前为浏览器模式；原生系统集成不可用。"}
              </p>
              <div className="unavailable-card">
                {window.ewsDesktop
                  ? "系统 Keychain 加密凭证已在主进程启用；签名安装包与自动更新 · 尚未接入"
                  : "Keychain 仅桌面版可用；签名安装包与自动更新 · 尚未接入"}
              </div>
            </section>
          </>
        ) : null}

        {section === "help" ? (
          <section className="settings-section diagnostic-list">
            <h3>运行诊断</h3>
            <Diagnostic label="Runtime 来源" value={runtime?.buildSource} />
            <Diagnostic label="二进制" value={runtime?.binaryPath} />
            <Diagnostic label="版本" value={runtime?.version} />
            <Diagnostic label="源码提交" value={runtime?.sourceCommit} />
            <Diagnostic label="模式" value={runtime?.runtime} />
            <Diagnostic
              label="app-server 参数"
              value={runtime?.appServerArgs}
            />
            <Diagnostic label="模型" value={runtime?.modelDisplayName} />
            <Diagnostic label="Provider model ID" value={runtime?.modelId} />
            <Diagnostic label="Provider" value={runtime?.modelProvider} />
            <Diagnostic label="Gateway 状态" value={runtime?.status} />
            <Diagnostic label="Web 构建" value={runtime?.webBuildVersion} />
            <Diagnostic
              label="最近安全错误"
              value={runtime ? (runtime.lastError ?? "无") : undefined}
            />
            <p className="diagnostic-note">
              EWS-runtime 仅使用当前仓库 fork 的 Codex runtime；不会回退到 Codex
              App 或全局 codex。
            </p>
          </section>
        ) : null}
      </section>
    </div>
  );
}

function Diagnostic({ label, value }: { label: string; value?: string }) {
  return (
    <div>
      <span>{label}</span>
      <code>{value ?? "正在读取"}</code>
    </div>
  );
}

function mcpStateLabel(state: BrowserMcpServer["state"]): string {
  switch (state) {
    case "ready":
      return "已就绪";
    case "starting":
      return "正在启动";
    case "needsAuth":
      return "需要登录";
    case "failed":
      return "启动失败";
    case "disabled":
      return "已停用";
  }
}
