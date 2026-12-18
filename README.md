# Scenix

把 agent 的输出变成原生可交互界面的桌面工作台。

Scenix 内置 [Pi](https://github.com/earendil-works/pi) 作为 agent runtime，使用 Google 开源的 [A2UI](https://a2ui.org) 协议，让 agent 输出的不只是文字，而是图表、表单、仪表盘和审批卡片，由 Scenix 用原生组件渲染。

> **状态：macOS 和 Windows x64 并行开发中。** 已接通聊天、CSV 仪表盘、Canvas 和项目会话。两端共用 `app/`。开发以 `dev` 为基线，见[运行与打包](app/README.md)和[路线图](docs/roadmap.md)。

## 第一个版本要做到什么

面向不写代码的知识工作者：**丢进一份 CSV，零指导得到一个可筛选、可保存、可刷新的仪表盘**，并且在 macOS 与 Windows 上表现一致。

## 核心设计

- **内置 runtime**：Pi 随 app 安装，用户不用装任何命令行工具；runtime 走独立更新通道，先过兼容测试再放行，失败自动回滚
- **原生界面**：agent 通过工具调用输出 A2UI，聊天内联渲染，也可展开到持久化的侧边 Canvas
- **数据留在本地**：全量数据在本地 duckdb；模型默认只收到 schema、少量样本行和聚合结果
- **人话审批**：权限请求翻译成人话卡片，每个项目绑定一个工作文件夹作为边界
- **多 session 并行**：不同项目的会话同时运行，后台提醒，审批永不自动放行

## 文档

| 文档 | 说明 |
|---|---|
| [docs/prd/PRD.md](docs/prd/PRD.md) | 产品需求文档（Markdown，评审与修改以此为准） |
| [docs/prd/prd.html](docs/prd/prd.html) | 2026-11-25 PRD 评审快照，含架构图与时序图 |
| [docs/decisions/decision-log.md](docs/decisions/decision-log.md) | 原始决策、Pi 调研结果与正式工程选型 |

## 目录结构

```
Scenix/
├── README.md
├── docs/
│   ├── prd/                 产品需求
│   │   ├── PRD.md             Markdown 正文（主）
│   │   ├── prd.src.html       可视化版本源文件
│   │   └── prd.html           可视化版本（由 prd.src.html 构建，勿手改）
│   └── decisions/
│       └── decision-log.md    决策日志
├── app/                     Electron 桌面应用
└── spikes/                  可独立运行的技术验证
```

## 技术验证

| 验证 | 结果 |
|---|---|
| [01 · Pi extension 与 A2UI](spikes/01-a2ui-extension/README.md) | 本地测试验证实时推送，真实 GPT 验证面板创建和同会话原地更新 |
| [02 · Pi 多会话](spikes/02-pi-sessions/README.md) | 单进程三个会话并行，工作目录、上下文与取消各自独立 |
| [03 · A2UI Chart](spikes/03-a2ui-chart/README.md) | Vega-Lite 图表和 A2UI 数据模型联动，地区筛选在本地完成 |

Electron 主进程嵌入 Pi SDK，React 渲染进程负责 A2UI 与自定义 Chart。会话选型与交互规则见[决策日志](docs/decisions/decision-log.md)。

## 许可

暂未确定。
