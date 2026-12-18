# Scenix 决策日志

更新：2026-11-27

| # | 议题 | 决策 |
|---|------|------|
| 1 | 核心用户 | 非技术知识工作者的通用 agent |
| 2 | Runtime 来源 | 启动时**自动探测**本地已装 CLI（类 multica），多 provider 并列；每 session 可切 model + thinking effort |
| 3 | 冷启动 | ~~引导安装 CLI~~ → 被 #10/#11 取代：MVP 内置 Pi，冷启动只需引导配置模型凭据；探测其他 CLI 是后续能力 |
| 4 | 权限 | 项目绑定工作文件夹为边界；权限请求翻译成「人话审批卡片」（允许一次/始终/拒绝）。「始终允许」设置该项目范围内所有需审批操作免审，可恢复逐次审批。 |
| 5 | UI 形态 | 聊天内联 + 可展开到侧边 Canvas（持久化） |
| 6 | MVP hero 场景 | 数据分析 + 可交互仪表盘 |
| 7 | 图表 | 自定义 catalog：Chart 组件包 Vega-Lite spec（vega-embed 渲染） |
| 8 | 终局定位 | 个人本地 agent 工作台 + 可扩展 catalog 生态 |
| 8b | 数据执行环境 | App 托管预装数据 runtime（uv + pandas/duckdb），以 Pi extension 工具暴露 |
| 9 | 产品取向（修正） | **不追求轻量**：配齐必要环境，macOS/Windows/Linux 都要「完美跑通」，可接受大安装包 |
| 10 | MVP runtime（修正） | **内置 Pi**（badlogic/earendil-works pi，MIT，有 TS SDK + RPC 模式 + extension 自定义工具）；Claude Code/Codex 等后移 |
| 11 | Runtime 分发（修正） | **Pi 随 app 内置安装，用户不做选择**；runtime 独立于 app 持续自动更新 |
| 12 | Runtime 更新策略 | 独立更新通道（不等 app 发版）+ 每版先过 Scenix 兼容性测试再放行 + 用户端启动自检失败自动回滚上一好版本 |
| 13 | 模型凭据 | 订阅登录 + API key 双轨，首屏引导式配置；凭据仅存本机系统 keychain，Scenix 不自建后端；可切 model + thinking effort |
| 14 | 桌面壳 | Electron + React（早先已选；与 #9「不追求轻量、全平台一致」相符，内置 Chromium 保证渲染一致） |
| 15 | MVP 平台 | macOS + Windows 同时首发；Linux 后置 |
| 16 | MVP 验收 | 非技术用户**零指导**跑通一次完整分析：安装→配模型→丢 CSV→得到可筛选仪表盘→Canvas 调整并保存；macOS 与 Windows 一致 |
| 17 | 数据出境 | 默认只发 schema + 少量样本行 + 聚合查询结果给模型；全量原始数据留本地 duckdb；UI 提供「已发给模型的内容」面板，用户可关闭样本行或手动放开全量 |
| 18 | 持久化对象 | 「活面板」：保存 A2UI surface（组件树 + dataModel）+ 数据源引用 + 查询定义；数据更新后点刷新即可重算，无需再找 agent |
| 19 | MVP non-goals | ❌ 其他 CLI runtime 探测 ❌ 团队协作 / 账号 / 云同步 ❌ 数据库 / API 数据源（仅本地 CSV / Excel）❌ Catalog 市场 / 模板分享导入（内部留扩展口，不对外）。Linux 沿用 #15 后置。 |
| 20 | 会话模型（修正） | **单一 agent runtime（Pi）+ 多 session 并行进 MVP**：不同项目/工作文件夹的会话可同时运行、互不阻塞，可回看与切换。❌ 多 agent 协作 / 编排不在产品范围内 |
| 21 | 后台 session 提醒 | 侧栏状态徽标（运行 / 等审批 / 完成 / 报错）+ 系统通知；后台审批请求暂停该 session 等用户确认，**永不因在后台而自动放行** |

SCEN-33 于 2026-12-07 按[工作台设计](../design/shell/DESIGN.md)移除第 17 条中的面板及开关。已保存的项目样本分享偏好继续生效。

## Pi 核实结果（2026-11-25）
- 集成方式：SDK（进程内，首选）/ RPC（子进程 JSONL）。来源：[README](https://raw.githubusercontent.com/earendil-works/pi/HEAD/README.md)
- 自定义工具走 **extension**，**无官方 MCP** → A2UI 的 `a2ui_render` 与数据 runtime 工具应写成 Pi extension 工具，不走 MCP server。
- npm 两个 scope：`@mariozechner/pi-coding-agent` 停在 0.73.1，`@earendil-works/pi-coding-agent` 已 1.6.0（MIT）→ 应选后者。
- **已验证**：SDK 有 `session.model` / `session.thinkingLevel`；RPC 有 `set_model` / `set_thinking_level` / `get_available_thinking_levels`；会话默认持久化（`SessionManager`，支持分支树）；有 OAuth + API key 凭据示例。

## 正式工程起点（2026-11-27）

| 议题 | 决策 | 实测依据 |
|---|---|---|
| Pi 嵌入方式 | Electron 主进程使用进程内 Pi SDK。共享 `ModelRuntime`，每个 session 独立持有工作目录、资源加载器和会话状态。正式工程先接入单会话，后续默认允许 3 个并发，其余排队。 | 三个会话同进程并行，取消一个时另外两个正常完成。Node 进程三会话活跃时 RSS 约 178 MiB。[Spike 02](../../spikes/02-pi-sessions/README.md) |
| A2UI 与会话 | Pi extension 在工具执行时把 A2UI 消息推给 React 渲染器。界面消息和操作按 session 路由，surface ID 在会话内生效。 | 本地测试确认实时推送。真实 GPT 两轮交互确认创建面板、回到原会话并更新原面板。[Spike 01](../../spikes/01-a2ui-extension/README.md) |
| 图表与操作 | Chart 接收 Vega-Lite spec 和 A2UI 数据模型绑定。已定义的筛选、刷新直接执行本地查询，更新原 surface 的数据。只有需要理解意图或推理的操作才调用模型。 | 两次筛选切换改变订单聚合和柱形数量，复用同一张图。[Spike 03](../../spikes/03-a2ui-chart/README.md) |

会话测量基于 macOS 上的小型模拟对话。完整 Electron 应用的资源占用与 Windows 表现留到对应阶段验证。

## Windows x64 开发恢复（2026-12-18）

macOS 与 Windows 分工并行，沿用同一套 Electron、Pi、React 和数据工具。该安排取代路线图中 Windows 暂缓的排期。第 15 项的双端体验目标保留，发布节奏仍需按各平台验收结果确定。

Windows 测试版使用每用户安装和免安装 ZIP。Python 与 Electron 通过 UTF-8 收发 JSON，随包携带 DuckDB 和 openpyxl，避免受系统代码页和开发机 Python 环境影响。Windows 的本机工具通过原生程序或已识别的 npm 入口启动，模型参数不交给命令解释器。

Windows 安装版和免安装版允许检测、选择和恢复已登录的本机 Codex CLI。用户首次使用时需手动勾选，沿用 CLI 默认模型和现有文件权限提示。macOS、Linux 打包版继续禁用本机 Codex，Linux ARM64 的隔离交接仍限源码验收。

当前开发先完成 macOS。Apple Silicon 安装包把 Pi 和本地 CSV 运行环境放进应用，安装验收以从 DMG 复制出的应用为准。
