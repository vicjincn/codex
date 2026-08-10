# EWS-runtime 对齐 Codex App 产品工程指南

## 1. 文档目的

本文用于指导 EWS-runtime 持续开发成一个在功能、信息架构、交互密度、运行可靠性和桌面集成方面尽可能接近官方 Codex App 的中文工作台。

目标不是复制官方专有代码或素材，也不是制作静态视觉 Demo，而是复现其通用产品模式：可信的 Codex thread 内核、项目化工作上下文、可观察的 Agent 执行过程、克制的工作台界面，以及安全的本地系统集成。

## 2. 对官方 Codex App 技术栈的实机判断

以下结论来自对本机已安装版本 `26.803.41515` 的应用包进行只读检查。安装目录当前名为 `/Applications/ChatGPT.app`，但 bundle identifier 为 `com.openai.codex`，内部 product name 为 Codex。

已确认的主要技术组件：

- 应用包内部名称：`openai-codex-electron`。
- Electron：`42.3.0`。
- Electron Forge：`7.11.2`。
- Renderer：React，生产 bundle 中存在 React root、StrictMode 和 JSX runtime。
- 前端构建：Vite `8.1.5`，bundle 使用 Rolldown runtime。
- TypeScript：`7.0.2`。
- 样式：Web renderer 的 HTML 明确建立 Tailwind layer 顺序。
- 桌面包：存在约 213 MB 的 `app.asar`。
- 浏览器内核：内置 Chromium/V8；Electron framework 被重命名为 `Codex Framework.framework`。
- 原生能力：包含 `better-sqlite3`、`node-pty`、Objective-C bridge、系统设备模块等原生 Node 模块。
- macOS 更新：使用 Sparkle framework。
- 自动化与测试：包含 Vitest 和 Playwright 相关配置。

因此，官方 Codex App 不是 SwiftUI/AppKit 全原生客户端。更准确的描述是：

```text
React/HTML/CSS Renderer
        ↓ Electron IPC
Electron Main Process
        ↓ stdio / JSON-RPC
Codex native runtime
        ↓
模型服务、Shell、Git、MCP、文件系统
```

它之所以不像常见 Electron 套壳应用，主要来自高质量的自定义窗口、原生菜单与快捷键、系统文件选择器、Keychain/通知/剪贴板等系统集成，以及独立 native Agent runtime，而不是来自某一种纯原生 UI 框架。

这些信息只能用于技术路线和通用交互参考。EWS-runtime 不得调用该应用包、其中的 Codex binary 或其内部服务。

## 3. EWS-runtime 不可改变的架构边界

### 3.1 正确调用链

EWS-runtime 必须保持：

```text
Web UI
  → EWS Gateway
  → 当前仓库 fork 编译的 Codex runtime
  → codex app-server --listen stdio://
  → 配置的第三方模型
```

### 3.2 唯一允许的 Agent runtime

唯一允许的 Codex binary 是：

```text
<repository>/codex-rs/target/release/codex
```

Gateway 必须以绝对路径启动它，并明确传入：

```text
app-server --listen stdio://
```

如果 binary 缺失、版本不匹配或无法启动，必须明确失败。禁止回退到：

- `/Applications/ChatGPT.app` 或其他官方 Codex App 内置 binary；
- 本机 Codex App 的内部服务；
- 全局 `@openai/codex`；
- PATH 中来源不明的 `codex`；
- 其他 checkout 构建的 binary。

### 3.3 当前模型身份

当前产品配置为：

- 展示名称：`HY3-Ioa`；
- provider model ID：`hy3`；
- provider：`ews_chat_bridge`。

Codex runtime 是 Agent harness，不是实际大模型。不得因为 runtime 来自 Codex，就宣称当前模型是 OpenAI Codex、GPT 或 Terra。

模型信息只能来自 Gateway launch configuration、app-server thread metadata 或安全诊断接口。不得把 `~/.codex/config.toml` 当作 EWS-runtime thread 的模型真相，也不得只在前端硬编码模型名称。

### 3.4 产品代码边界

- 产品能力优先放在 `product/` overlay。
- 只有当前 fork 的 Codex runtime 确实缺少通用能力时，才对 `codex-rs/` 做最小、可上游化的补丁。
- Browser renderer 不得直接访问 shell、文件系统、Codex stdio、模型 API key 或 provider credential。
- Gateway 是本地产品安全边界，但不能绕过 Codex runtime 直接把浏览器接到模型。
- 不加入 Doki 路由、配对、任务分发、Plane API 或 Doki 生命周期代码。

## 4. 应该向 Codex App 学习什么

### 4.1 优先学习产品结构，而不是只复制视觉

优先级从高到低为：

1. Codex thread 生命周期与刷新恢复。
2. 项目、cwd、Git repository 和 thread 的可信关联。
3. 对 Agent 执行、命令、工具、Diff 和审批的可观察性。
4. 三栏工作台的信息架构和稳定滚动布局。
5. 文件、附件、工件、Git、Skills、MCP 和权限闭环。
6. 原生桌面窗口与系统集成。
7. 视觉、动效和微交互的最终打磨。

Electron 不是第一阶段目标。可靠的 Web renderer 和 Gateway 完成后，再使用 Electron 提供桌面外壳。

### 4.2 推荐的信息架构

```text
┌──────────────┬────────────────────────┬──────────────┐
│ 项目与对话    │ 当前对话                │ 上下文预览    │
│              │                        │              │
│ 项目 A       │ 标题 / 项目 / 模型 / 状态│ 文件          │
│  今天        │                        │ Diff          │
│  昨天        │ 回答与执行过程           │ 图片          │
│  更早        │                        │ 链接或工件     │
│              │                        │              │
│ 用户与设置    │ 固定输入框               │ 按需出现       │
└──────────────┴────────────────────────┴──────────────┘
```

布局约束：

- 左侧项目和对话列表独立滚动。
- 顶部对话导航、底部用户区和输入框始终可见。
- 中间消息区域承担主要滚动。
- 右侧栏默认不存在；选择文件、Diff、图片、链接或工件后才出现。
- 右侧栏可关闭、可调整宽度。
- 窄屏下侧栏可收起，右栏成为覆盖式面板，但输入框仍可操作。

### 4.3 视觉语言

EWS-runtime 应采用浅色、克制、高信息密度的专业工具风格：

- 米白或低对比度浅灰背景；
- 系统字体和紧凑字号层级；
- 轻微分隔线，避免大面积阴影；
- 6–10px 的克制圆角；
- 消息正文保持舒适最大宽度；
- 明确但不刺眼的 selected 状态；
- 完整的 hover、focus、disabled、loading 和 error 状态；
- 执行过程视觉权重低于最终回答，但详情始终可展开；
- 动画只用于流式光标、展开折叠、加载、面板和状态过渡；
- 骨架屏保持布局稳定，避免页面跳动；
- 不使用官方专有图片、图标或受版权保护的视觉素材。

## 5. 数据权威与状态分层

### 5.1 Codex thread 数据

由当前 fork 的 Codex runtime 持久化，包括：

- thread；
- turns；
- 用户消息与最终回答；
- 执行历史；
- thread title/status；
- native approvals 和 tool events。

浏览器和 Gateway 不得建立第二套与 Codex thread 竞争的聊天历史数据库。

### 5.2 产品项目数据

由 EWS-runtime 本地产品状态层持久化：

- 项目显示名称；
- 真实 cwd；
- 项目顺序和折叠状态；
- 最近选择项目和对话；
- 对话置顶和产品排序；
- UI 偏好；
- 最近使用信息。

存储可先使用受限权限的原子 JSON 文件；需要复杂查询或审计后再迁移 SQLite。

### 5.3 临时运行状态

Renderer 或 Gateway 内存可以保存：

- 当前 SSE subscription；
- 临时输入草稿；
- 当前打开面板；
- 正在流式生成的局部文本；
- 当前折叠的执行详情。

这些状态丢失后必须能通过 `thread/list`、`thread/read` 和安全 run snapshot 对账，不得导致已完成回答永久消失。

### 5.4 敏感配置

- API key、token 和 provider credential 只能存在于本机 Gateway 环境或系统凭证存储。
- 不进入浏览器 bundle、HTTP response、console log、测试快照、Git diff 或诊断页面。
- Renderer 只能获得模型/provider 的非敏感元数据。

## 6. 核心能力的产品与工程要求

### 6.1 项目与对话

- 添加真实本地文件夹，并验证 cwd 存在。
- 新建、重命名、移除、折叠、展开和拖动排序项目。
- 移除项目只删除产品记录，不删除磁盘目录或 Codex thread。
- 每个项目按 cwd 查询真实 `thread/list`，不显示前端假历史。
- 使用 `thread/start` 创建，使用 `thread/resume` 续跑。
- 使用 `thread/read` 恢复完整 turns。
- 对话支持重命名、置顶、归档、删除和排序。
- 按今天、昨天和更早分组。
- 项目选择、对话选择和排序刷新后恢复。
- Gateway 必须验证 conversation 对应的 thread cwd 属于目标项目，禁止跨项目恢复、删除或写入。

### 6.2 对话可靠性

- 首轮、连续多轮、关闭页面后恢复、Gateway 重启后的历史读取都可用。
- 流式 delta 实时出现，不要求刷新。
- SSE 事件至少以 `runId + conversationId` 双重绑定。
- 切换对话时取消或隔离旧 subscription，后台回复不能写进新对话。
- 完成、停止或失败后执行 `thread/read` 对账。
- 停止使用 `turn/interrupt`，并区分“正在停止”和“已停止”。
- 失败重试复用正确 thread，只重发用户明确选择的输入。
- 防止提交重复消息、重复 completion 和过期事件。
- 长回答时输入框和停止按钮始终可见。

### 6.3 Agent 执行过程

界面必须区分：

- 最终回答；
- 正在规划；
- 正在读取文件；
- 正在搜索；
- 正在执行命令；
- 正在修改文件；
- 普通工具调用；
- MCP 调用；
- 等待审批；
- 已完成；
- 已停止；
- 失败。

执行详情默认可折叠，但用户能够查看命令、可信 cwd、退出状态、受限输出、文件变更摘要和错误。禁止把 raw app-server payload 或 secret 直接透传浏览器。

### 6.4 审批与权限

- 支持命令、文件修改、MCP/外部能力审批。
- 支持允许一次、当前会话始终允许、拒绝。
- 审批卡展示目标、命令或操作、cwd、风险摘要和请求时间。
- 审批后自动续跑对应 native request。
- 审批记录只保存安全审计元数据，不保存 token 或完整敏感参数。
- 权限与 sandbox 设置必须来自 Gateway/runtime 的真实能力。

### 6.5 文件、链接与工件

- 支持一个或多个本地文件、图片和网页链接。
- 每个附件显示类型、名称、大小、来源和是否将发送给模型。
- 本地文件必须位于可信项目中，或由用户通过系统选择器明确授权。
- 点击附件在右侧预览文本、Markdown、图片、Diff 或链接信息。
- 外部链接通过安全系统 API 打开，并阻止危险 scheme。
- 设定明确的单文件、总附件和文本 token 硬上限。
- 未经提示，不读取或发送敏感本地文件内容。
- 报告、文档等工件可以预览和编辑，但必须与普通聊天历史分离。

### 6.6 Git 与 Worktree

- 显示 Git root、当前分支和变更数量。
- 显示 staged、unstaged、untracked 文件及 bounded diff。
- 支持 Stage、Commit、创建/切换分支、Push 状态和基础 Worktree。
- 所有路径以受信 project ID 解析，浏览器不能指定任意 cwd。
- Git 写操作遵循确认规则，Commit 前显示 staged diff。
- Worktree 与任务、thread、cwd 和 branch 明确绑定。
- 终端输出使用专门视图，显示 cwd、退出码和停止操作。

### 6.7 Skills、MCP 与设置

- Skills 列表来自 Codex runtime，只允许选择 Gateway 允许公开的 Skill。
- 浏览器只能提交 Skill name 或稳定产品 ID，不能提交任意本地 Skill 路径。
- MCP 展示真实 server 状态、启用状态、错误和授权需求。
- 设置页覆盖模型、provider、推理强度、权限、sandbox、Gateway、runtime、Skills、MCP、Git、用量和诊断。
- 未接入能力必须明确显示“尚未接入”，不能制造静态成功状态。

### 6.8 诊断信息

诊断页必须分别显示：

- runtime source；
- runtime binary 绝对路径；
- runtime build version 或 commit；
- app-server mode 和完整固定参数摘要；
- 模型展示名称；
- provider model ID；
- provider；
- Gateway 状态；
- Web build version；
- 最近一次安全错误摘要。

每次启动、重启或诊断 runtime 时，还要确认没有调用 Codex App 或全局 Codex。

## 7. Electron 桌面化目标

Electron 应在 Web renderer、Gateway 和 runtime 生命周期稳定之后引入，推荐结构：

```text
Electron Renderer
  ↓ 受限 preload API / contextBridge
Electron Main
  ↓ 启动、监督与健康检查
EWS Gateway
  ↓ JSON-RPC over stdio
当前 fork 的 codex app-server
```

### 7.1 Electron Main 职责

- 窗口、系统菜单和快捷键；
- 原生文件/文件夹选择器；
- 系统通知；
- 安全打开外部链接；
- Keychain 凭证存储；
- Gateway 服务启动与监督；
- 崩溃后的有限自动重启和明确错误；
- 深链接和单实例管理；
- 签名、更新和安装包生命周期。

### 7.2 Renderer 安全要求

- `contextIsolation: true`；
- 不启用 renderer Node integration；
- preload 只暴露小而明确的 typed API；
- 使用严格 CSP；
- renderer 不持有 provider key；
- renderer 不接受任意 shell command IPC；
- 外部 URL、文件路径和 IPC payload 均做 schema validation。

### 7.3 不应放入 Electron Main 的内容

- Codex thread 的第二套持久层；
- 对模型 API 的直接调用；
- 替代 Gateway 的产品协议；
- 直接从 renderer 传来的未验证 cwd；
- 对官方 Codex App 服务或 binary 的依赖。

## 8. 分阶段实施顺序

### 阶段 A：Web 对话内核

完成项目管理、真实 thread 历史、首轮/多轮、流式、刷新恢复、取消、失败重试和跨对话隔离。

### 阶段 B：Codex 工作台体验

完成三栏布局、固定输入框、对话组织、执行步骤、命令、Diff、审批、错误和空状态。

### 阶段 C：上下文与代码工作流

完成文件、图片、链接、工件、Git、分支、Worktree 和终端输出。

### 阶段 D：平台能力

完成 Skills、MCP、权限、sandbox、模型/provider、用量、设置和诊断。

### 阶段 E：稳定性

完成 Gateway 常驻、崩溃恢复、长任务、并发隔离、安全日志、性能、键盘、无障碍和关键 E2E。

### 阶段 F：Electron

复用现有 Web renderer 和 Gateway，增加安全 preload、原生窗口、系统选择器、Keychain、通知、进程监督、签名和更新。

每个阶段必须形成一个可独立验收的纵向闭环，不能只完成 UI 或只留下 Gateway endpoint。

## 9. 测试与交付 Gate

每个完成阶段至少验证：

- contracts/unit tests；
- Gateway integration tests；
- TypeScript typecheck；
- Web production build；
- Playwright 关键流程；
- 大量历史记录与长回答；
- 页面刷新和 thread/read 恢复；
- 新建与续跑 thread；
- 中断与失败；
- 审批；
- 并发对话隔离；
- API key/token 不泄露；
- runtime binary 绝对路径；
- `app-server --listen stdio://`；
- 实际模型 ID 和 provider；
- 真实浏览器 smoke。

涉及 `codex-rs` 时，严格遵守根 `AGENTS.md` 的 Rust format、targeted tests、完整测试授权和 snapshot 规则。

## 10. 完成定义

只有同时满足以下条件，功能才可以标记为完成：

1. UI 中可以真实操作。
2. Gateway 有真实实现和输入验证。
3. 需要 Agent 能力时，调用链经过当前 fork 的 Codex runtime。
4. 数据刷新后不会无故丢失。
5. loading、empty、disabled 和 error 状态可理解。
6. 关键单元与集成测试通过。
7. 真实浏览器 smoke 通过。
8. 未调用 Codex App 或全局 Codex。
9. 未泄露 API key、token、任意本地路径权限或 raw provider payload。
10. 没有把静态占位或未接入按钮称为已完成功能。

## 11. 明确不做的事情

- 不复制官方专有图片、图标、音效、源代码或打包资源。
- 不以 Electron 包装掩盖 Web/Gateway/runtime 的可靠性问题。
- 不让 Web UI 直接连接模型。
- 不创建与 Codex thread 竞争的消息历史系统。
- 不把模型名称硬编码为浏览器唯一事实来源。
- 不为了看起来完整而返回静态假数据。
- 不在缺少 runtime binary 时静默回退。
- 不让 Doki 成为 EWS-runtime 的产品依赖。

## 12. 总结性工程判断

EWS-runtime 最应该复现的并不是“Electron”本身，而是：

> 可信的 Codex thread 内核、项目化工作上下文、透明的 Agent 执行过程、可靠的刷新恢复、安全的本地系统边界，以及克制而高密度的工作台 UI。

Electron 只是最后将这些能力交付为桌面产品的容器。先达到 Web 端的行为一致性，再追求桌面外观一致性，才能真正接近 Codex App。
