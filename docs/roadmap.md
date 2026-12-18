# Scenix Roadmap

> 日期：2026-12-03｜范围：macOS（Apple Silicon）先行，Windows 暂缓
> 依据：[PRD](prd/PRD.md) 第 7、9 节，[决策日志](decisions/decision-log.md)

## 当前基线

已有：项目会话、A2UI 内联渲染、Chat-First 产出卡片与按需展开的可视化面板、Chart、本地 CSV 筛选、Canvas 保存与刷新、审批卡片、3 并发、macOS DMG 打包。

缺口：hero 场景成功率无数据、onboarding 与 keychain、Excel、更新通道、签名公证、零指导验收。

## 排期

单人估算，每块约 1 周。顺序即优先级，后块依赖前块稳定。

| # | 块 | 交付 | 完成标准 |
|---|---|---|---|
| 1 | Hero 可靠性 | 5 到 10 份真实数据集基准；A2UI 校验与自修；Excel 支持 | 基准报告给出合法率；不合法输出能自修或明确报错；`.xlsx` 能走完 CSV 同一路径 |
| 2 | Runtime 接入与凭据 | 首屏「选择 Runtime」：检测本机 CLI（Claude Code、Codex、AGY）可多选，没有就登录订阅或填 API key；CLI 适配器（统一接口，工具经本地 MCP 服务共用）；keychain 存储；model 与 thinking 切换 | 干净用户能在首屏完成配置；每个接入的 CLI 通过 33 条基准；凭据只在系统 keychain |
| 3 | 多 session 体验 | 侧栏状态徽标（运行、等审批、完成、报错）；系统通知；后台审批暂停 | 后台 session 请求审批时暂停且不自动放行；通知可点回对应 session |
| 4 | 更新通道与回滚 | runtime 独立更新；兼容测试门控；启动自检失败自动回滚 | 人为放入坏版本，启动自检失败后回到上一个好版本 |
| 5 | 发布与零指导验收 | Developer ID 签名、公证；干净 Mac 上跑完 PRD 第 7 节路径 | 非技术人员零指导走通 5 步；DMG 通过 Gatekeeper |

总计约 5 周。

## 暂缓

| 项 | 状态 | 说明 |
|---|---|---|
| Windows | 暂缓，不排期 | 与决策 #15「macOS + Windows 同时首发」不同，现改为 macOS 先行。首发范围需在恢复 Windows 前复议 |
| Linux | 后置 | 沿用决策 #15 |
| 图表视觉与 UI 打磨 | MVP 之后 | 当前图表只求正确可读（排序、截断提示、筛选有效），不做风格化设计。MVP 验收后再投入 |

## 风险

| 风险 | 影响块 | 应对 |
|---|---|---|
| 模型生成合法 A2UI 的成功率偏低 | 1 | 块 1 先量化，再决定校验与自修的投入 |
| 订阅登录流程在 Electron 内的可行性 | 2 | 已验证：Pi 的登录交互可由我们的界面接管，凭据用 `safeStorage` |
| 各 CLI 无头协议与版本差异 | 2 | 参照 multica 的适配器模式；每个 CLI 单独跑基准，达标才接入；检测按登录 shell 解析 PATH |
| 方向不限于非技术用户（后续可能做前端相关应用） | 2 及以后 | CLI 权限按任务配置工具白名单，不写死「只读分析」 |
| Developer ID 与公证账号准备耗时 | 5 | 块 3 期间提前申请 |
| Pi 上游变动 | 4 | 固定 `@earendil-works` scope，兼容测试门控 |
