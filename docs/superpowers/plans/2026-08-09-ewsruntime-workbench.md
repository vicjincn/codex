# EWS-runtime 中文 Web 工作台 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将 EWS-runtime 产品 overlay 完善为以当前 fork 的 Codex runtime 为唯一 Agent harness、可恢复且可审计的中文 Web 工作台。

**Architecture:** 浏览器仅调用同源 Gateway；Gateway 持久化产品项目/UI 状态并把 Codex app-server v2 的 thread、turn、审批和事件投影成无敏感信息的产品 API。对话与执行历史始终由 Codex runtime 持久化，产品层不复制消息历史；项目、排序和界面偏好存入本机状态文件。

**Tech Stack:** React 19、TypeScript、Vite、Node HTTP/SSE、当前 checkout 编译的 `codex app-server`、Playwright、Node test runner。

---

## 2026-08-09 基线审计

- Runtime：`/Users/jinyunfei/ClaudeProjects/EWS-Codex/codex-rs/target/release/codex` 存在且可执行，版本为 `codex-cli 0.0.0`；Gateway 的实际子进程使用该绝对路径和 `app-server --listen stdio://`。
- 模型：Gateway 读取本机环境配置，实际 `/api/runtime` 返回 display name `HY3-Ioa`、provider model ID `hy3`、provider `ews_chat_bridge`。没有从 `~/.codex/config.toml` 读取模型事实。
- Host boundary：检查到 Codex App 自身的独立宿主进程；EWS-runtime Gateway 不调用它，产品子进程为上述 current-fork binary。后续验收必须继续分别报告两者。
- 已完成或已有实现：项目记录/排序/折叠持久化、按 cwd 查询的 Codex `thread/list`、thread 创建/续跑/读/改名/归档/删除、SSE 事件投影、批准/停止、allowlisted Skill、工作区文本编辑、只读 Git status/diff、右侧上下文预览、中文响应式界面。
- 部分完成：运行内存只在 Gateway 生命周期内存留，MCP/设置/附件/真实 Git 写操作/Worktree/用量尚未完成；界面中的未接入能力必须明确标记，不得模拟成功。
- 基线验证：contracts（6）、Gateway（46）、Web（21）、Web production build、Playwright（5）均通过。
- 用户未提交修改：当前分支包含广泛的 product、文档、测试及未跟踪文件改动。执行时仅 stage 自己新增的文件或 hunk，绝不 reset、checkout、回退或把既有改动混入提交。

## 交付顺序与 Gate

1. **项目与对话基础**：项目和对话的选择、组织与所有变更路由均验证其归属项目；刷新恢复状态，历史来自 `thread/list`/`thread/read`。Gate：Gateway integration、Web unit、browser reload smoke。
2. **对话可靠性**：为 active run 提供可重连事件读取和 thread/read 对账；保持 run/conversation 绑定，支持停止和失败重试，禁止串流。Gate：并发、切换、刷新、中断和失败回归测试。
3. **Codex 风格工作台**：压缩布局、可关闭/可调整的 contextual pane、键盘操作、loading/error/empty states。Gate：窄屏和可访问性 browser tests。
4. **执行过程与审批**：把 native notification/server request 分类为计划、文件、搜索、命令、编辑、MCP、批准及终态；批准含目标、cwd、风险与审计记录。Gate：safe projection 及批准续跑 integration tests。
5. **文件、链接和工件**：以显式附件 metadata 管理多个本地文件、图片和链接，提供大小/路径/发送提示；预览内容限定在受信项目中。Gate：权限、限制及不提示不发送 regression tests。
6. **Git 与工作区**：在显式确认边界内增加 stage/commit/branch/worktree，保留终端输出和 diff 预览。Gate：隔离临时仓库 integration tests；所有写操作有确认 UI。
7. **Skills、MCP 和设置**：Gateway 查询 Codex native capabilities/status；只将无敏感元数据发送浏览器，设置来源可追踪。Gate：密钥泄露、allowlist、状态错误测试。
8. **产品化**：服务 supervision、诊断、恢复、长任务、性能和 keyboard/a11y smoke。Gate：release build、runtime identity、provider identity、真实浏览器 smoke。

### Task 1: 将项目选择绑定到真实 Codex thread

**Files:**

- Modify: `product/gateway/src/product-state-store.ts`
- Modify: `product/gateway/src/run-service.ts`
- Modify: `product/gateway/src/http-server.ts`
- Modify: `product/gateway/test/product-state-store.test.ts`
- Modify: `product/gateway/test/run-service.test.ts`
- Modify: `product/gateway/test/http-server.test.ts`

- [ ] **Step 1: 写出失败的跨项目选择与运行测试。**

  断言 `POST /api/projects/:projectId/conversations/:conversationId/select` 拒绝另一个 cwd 的 Codex thread；断言合法 thread 会持久记录 `projectId`，刷新 store 后仍可验证归属。

- [ ] **Step 2: 运行 Gateway tests，确认现有实现尚未阻止错误归属。**

  Run: `pnpm --filter @ews/gateway test`
  Expected: 新增测试 FAIL，错误为未验证 conversation/project relationship。

- [ ] **Step 3: 最小化实现归属记录和验证。**

  `ProductStateStore` 为 conversation organization 持久化 `projectId`；`RunService` 仅在 `thread/list` cwd 过滤或 `thread/read` cwd 一致后绑定；HTTP route 在写 selection/organization 前要求已绑定且 projectId 一致。没有映射的历史 thread 必须通过其 Codex `cwd` 对账后才可绑定。

- [ ] **Step 4: 重新运行 Gateway tests 并检查生产类型。**

  Run: `pnpm --filter @ews/gateway test && pnpm --filter @ews/web build`
  Expected: PASS，浏览器不获得 Codex thread ID、provider credential 或跨项目 thread。

- [ ] **Step 5: 仅提交本 task 新增 hunk。**

  Run: `git diff --cached --check && git diff --cached --stat`
  Expected: staged diff 仅包含本 task 文件的明确 hunk；如既有用户改动重叠，保留 staged 为空并在阶段汇报中记录原因。

### Task 2: 刷新后对活动运行进行可验证对账

**Files:**

- Modify: `product/gateway/src/run-service.ts`
- Modify: `product/gateway/src/http-server.ts`
- Modify: `product/web/src/api.ts`
- Modify: `product/web/src/App.tsx`
- Modify: `product/gateway/test/run-service.test.ts`
- Modify: `product/gateway/test/http-server.test.ts`
- Modify: `product/web/src/App.test.tsx`
- Modify: `product/web/e2e/run-flow.spec.ts`

- [ ] **Step 1: 写出失败的刷新/重连测试。**

  发起 run、订阅一部分 delta、重新创建浏览器状态；断言用 product `runId` 回放安全事件并以 `thread/read` 的持久 turns 对账，绝不从浏览器提交历史。

- [ ] **Step 2: 最小化实现安全 snapshot/reconnect endpoint。**

  Endpoint 只接受 product run ID，返回 `parseBrowserVisibleRunEvent` 验证过的事件及终态；未知或已淘汰 run 返回明确 404，并由 `thread/read` 恢复完整生成消息。

- [ ] **Step 3: 在 App 保持 conversation-bound subscription。**

  切换当前对话时取消旧 subscription；事件以 run ID 和 conversation ID 双重匹配，不能写入当前以外的消息数组；完成或失败后刷新 history。

- [ ] **Step 4: 执行 unit、Gateway、生产构建和 Playwright。**

  Run: `pnpm --filter @ews/gateway test && pnpm --filter @ews/web test && pnpm --filter @ews/web build && pnpm --filter @ews/web e2e`
  Expected: PASS，包含刷新、快速切换、停止和失败提示。

### Task 3: 完成每个后续阶段的同构闭环

**Files:** 仅修改对应产品 overlay，避免在 `codex-rs/` 添加产品专用逻辑。

- [ ] **Step 1: 先用 Gateway integration test 锁定 native app-server method 与安全投影。**

  每一个 UI capability 必须先指定一个明确 method（例如 `mcpServerStatus/list`、`permissionProfile/list` 或 `thread/read`）；若 v2 缺失，记录限制后添加最小 adapter，而不是静态前端数据。

- [ ] **Step 2: 用 Web unit test 覆盖 loading、error、disabled 和真实可用操作。**

  未接入能力按钮显示“尚未接入”，不会请求伪造成功 endpoint。

- [ ] **Step 3: 用 Playwright 加入真实用户路径。**

  每条流程从 browser interaction 到 Gateway mock contract；针对 runtime 接入阶段额外执行真实本地 Gateway smoke。

- [ ] **Step 4: 在完成每一个完整阶段后独立检查与提交。**

  Run: `pnpm --filter @ews/contracts test && pnpm --filter @ews/gateway test && pnpm --filter @ews/web test && pnpm --filter @ews/web build && pnpm --filter @ews/web e2e`
  Expected: 全部 PASS；提交前 `git diff --cached --check`，不包含 `.env.local`、token、API key 或用户既有 hunk。

## 2026-08-10 完成交付记录

本节记录实际落地结果；实现过程中保留了用户原有的大范围未提交改动，因此没有把重叠 hunk 强行拆分、stage 或提交。

| 阶段                | 已实现闭环                                                                                                                                                                   | 主要 runtime / 产品接口                                                                                                                                  | 持久化与验证                                                                                                                           |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| 1. 项目与对话       | 本地项目、真实 cwd、重命名/移除/折叠/排序；每项目真实 thread；对话改名、置顶、排序、归档、删除和日期分组                                                                     | `thread/list`、`thread/start`、`thread/read`、`thread/name/set`、`thread/archive`、`thread/delete`                                                       | `~/.ews-runtime/product-state.json` 仅保存产品组织数据；Codex thread 由隔离的 current-fork runtime 保存                                |
| 2. 对话可靠性       | 首轮/多轮、SSE 流、Last-Event-ID 重连、`thread/read` 对账、停止、失败重试、并发流隔离、刷新恢复                                                                              | `thread/resume`、`turn/start`、`turn/interrupt`、native notifications                                                                                    | 真实模型完成首轮和同线程第二轮；runtime 崩溃重启后仍恢复 4 条消息                                                                      |
| 3. Web 工作台       | 浅色中文三栏布局、按需右栏、关闭/拖动/键盘调整、固定输入框、响应式窄屏、快捷键和错误边界                                                                                     | React 产品层                                                                                                                                             | Web 单测、窄屏/长历史 Playwright、真实 Chromium smoke                                                                                  |
| 4. Agent 过程       | 计划、读取/搜索、命令、文件修改、工具/MCP、终端输出、完成/停止/失败分层展示；命令详情包含可信 cwd、退出码、耗时和 bounded 输出                                               | `turn/plan/updated`、`item/*`、`turn/completed`                                                                                                          | 所有浏览器事件经过 bounded contract 校验和敏感信息投影；文件变更只投影项目相对摘要                                                     |
| 5. 审批权限         | 命令、文件、额外能力审批；允许一次、本会话始终允许、拒绝；目标、命令、cwd、风险和审计记录                                                                                    | `item/commandExecution/requestApproval`、`item/fileChange/requestApproval`、`item/permissions/requestApproval`                                           | 初始化协商 `experimentalApi`；决策直接响应 native request 并自动续跑                                                                   |
| 6. 文件与工件       | 多文本/图片/链接上下文、附件卡片与消息关联、发送提示；项目文件树、版本冲突保护编辑；文档/图片/PDF/数据工件                                                                   | `turn/start.input` 加显式附件；项目限定文件 API                                                                                                          | 1 MiB 文本、10 MiB 二进制预览、8 个附件、200 个工件和目录深度硬上限；不支持的内嵌文档明确“尚未接入”                                    |
| 7. Git 工作流       | Git root、分支、变更数、diff、stage、两步 staged-diff commit、创建/切换分支、upstream push、ahead/behind、Worktree、终端输出                                                 | Gateway 使用参数数组调用本机 Git；所有写操作需 UI 二次确认                                                                                               | 真实 bare remote 与临时仓库 integration 覆盖；Worktree 创建后成为真实产品项目                                                          |
| 8. Skills/MCP/设置  | allowlisted Skill 真实发现与调用；MCP 状态/启停/错误；推理强度、sandbox/权限、模型/provider、Git、Gateway/runtime、诊断、用户菜单                                            | `skills/extraRoots/set`、`skills/list`、`config/read`、`config/value/write`、`config/mcpServer/reload`、`mcpServerStatus/list`、`permissionProfile/list` | 用量与退出登录因没有可验证上游接口而明确标记“尚未接入”                                                                                 |
| 9. 产品化           | Gateway/Web launchd 常驻、current-fork 子进程监督、崩溃自动恢复、安全日志、生产预览服务、刷新/并发/长回答 gate                                                               | current checkout release binary 的 `app-server --listen stdio://`                                                                                        | contracts 13/13、Gateway 69/69、Web 31/31、Playwright 5/5、production build 与真实浏览器 smoke 通过                                    |
| 10. Electron 桌面壳 | Electron 42.3.0 复用现有 Web/Gateway；sandbox + context isolation、CommonJS restricted preload、原生项目选择器/菜单/快捷键/通知/安全外链、深链接、单实例、有限重启与退出清理 | Electron main 仅监督 checkout Gateway；provider token 可由 main 导入 OS-backed `safeStorage`，renderer 无凭证/Node/shell/fs IPC                          | Desktop 11/11；真实 Electron 双回合、preload 暴露面、诊断和进程清理均通过；签名安装包与自动更新因没有签名凭据/发布源明确标记“尚未接入” |

### Runtime 边界最终验证

- runtime source：当前 checkout 的 release build。
- binary：`/Users/jinyunfei/ClaudeProjects/EWS-Codex/codex-rs/target/release/codex`，版本 `codex-cli 0.0.0`。
- mode：`app-server --listen stdio://`，无 Codex App 或全局 `codex` 回退。
- model：展示名 `HY3-Ioa`，provider model ID `hy3`，provider `ews_chat_bridge`。
- config isolation：Codex 子进程固定使用权限为 `0700` 的 `~/.ews-runtime/codex-home`；真实 `mcpServerStatus/list` 不再继承宿主 `~/.codex`，Doki 和其他 Codex App MCP 均不进入 EWS-runtime。
- secret gate：生产 bundle 与 EWS-runtime 日志中 provider key 精确匹配、Bearer、常见 token 形态和带引号 credential 均为 0。
