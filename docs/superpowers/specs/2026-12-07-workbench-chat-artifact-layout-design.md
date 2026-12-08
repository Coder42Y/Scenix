# Scenix 工作台主页布局重构设计规范（Chat-First + Artifact 侧栏）

- **日期**：2026-12-07
- **分支 / Worktree**：`docs/remove-privacy-inspector`（`/Users/kris/Codes/scenix-remove-privacy-inspector`）
- **范围**：仅更新设计规范与交互原型（`docs/design/shell/DESIGN.md`、`docs/design/shell/design.html`、`docs/design/shell/design.src/*`、`docs/design/shell/prototypes/shell.src.html`、`docs/design/shell/prototypes/shell.html`），不修改 `app/` 生产代码。

## 1. 背景与目标

当前设计规范采用常驻三段式布局（左会话列表 + 中央画布 + 右侧对话），在以对话驱动分析的场景下，画布长期占据主视野、对话区被压缩在 360px 窄栏内。

本次重构转向 **Chat-First + Claude App Artifacts 式按需分屏** 布局：
- 默认展示「左对话历史 + 主对话区」，让提问与阅读回答成为核心焦点。
- 模型生成可视化产出时，不在页面中自动挤出面板，而是在对话流中生成可点击的 `ArtifactCard`；用户点击后再展开右侧可视化边栏（`ArtifactPanel`）。
- 右侧可视化边栏支持**一键全屏**查看宽表格与多列图表，也支持在同一会话的多个产出版本间切换。
- 视觉延续已确立的**单色白黑反转主题**（浅色白底黑交互、深色黑底白交互），且不包含已移除的 `PrivacyInspector`（「已发给模型的内容」）。

## 2. 布局架构与四种页面状态

### 2.1 顶栏（52px）
- **左侧**：macOS 原生窗口按钮预留区（76px）+ 左侧历史栏折叠按钮 + 当前会话标题（空会话显示 `Scenix`）。
- **右侧**：仅保留 `RuntimeChip`（点击展开 `RuntimePopover`）。
- **移除**：原顶栏「画布 / 对话」Tab 切换与窄屏「对话」抽屉按钮（主区域本身即对话区）。

### 2.2 左侧对话历史栏（240px，可收起）
- 顶部为「新建对话」操作，下方为 `SessionItem` 会话列表。
- 选中会话在浅色模式下为黑底白字（`--accent` / `--accent-fg`），深色模式下反转为白底黑字。

### 2.3 主工作区四种状态

| 状态 | 触发条件 | 布局结构 | 退出 / 切换方式 |
|---|---|---|---|
| **空会话首页** | 新建对话或无历史消息 | 左侧历史栏（可选）+ 主区居中：`ChatEmpty`（标题 + CSV 拖放/选择区）+ 底部居中 `Composer`（内联灰色推荐词） | 拖入文件或发送首条消息进入纯对话态 |
| **纯对话态（默认）** | 已有消息且未打开右侧边栏 | 左侧历史栏（240px，可收起）+ 主对话区铺满（消息流与 `Composer` 按 `max-width: 760px` 居中） | 点击对话内任意 `ArtifactCard` 进入分屏态 |
| **分屏态** | 点击某张 `ArtifactCard` | 左侧历史栏（宽屏保留）+ 对话区（`minmax(380px, 44%)`）+ 1px hairline 分隔线 + 右侧 `ArtifactPanel`（`minmax(460px, 56%)`） | 点击边栏「全屏」进入全屏态；点击「关闭」或按 `Esc` 回到纯对话态；点击另一张 `ArtifactCard` 切换右侧内容 |
| **全屏态** | 点击右侧边栏「全屏」按钮 | 隐藏左侧历史栏与对话区，`ArtifactPanel` 占满顶栏下方 100% 宽度与高度 | 点击「退出全屏」或按 `Esc` 回到分屏态；点击「关闭」回到纯对话态 |

### 2.4 响应式断点
- **宽屏（> 1100px）**：分屏态可同时容纳左侧历史栏（240px）、对话区（44%）与右侧边栏（56%）；用户可手动收起左栏。
- **中屏（≤ 1100px）**：打开右侧 `ArtifactPanel` 时自动收起左侧历史栏，为对话与可视化让出宽度；手动展开左栏时以左侧浮层覆盖。
- **窄屏（≤ 860px）**：`ArtifactPanel` 打开时以全宽浮层覆盖对话区（等价于全屏查看体验）；≤ 720px 时左侧历史栏默认收起，打开时以左侧抽屉覆盖。

## 3. 核心交互与组件契约

### 3.1 新增：`ArtifactCard`（对话内可视化产出卡片）
- **定位**：紧随 AI 回复文本之后内联展示，每轮生成的可视化产出独立成卡，不自动弹出右侧边栏。
- **视觉结构**：
  - 表面色 `var(--surface)` + `var(--lift)` hairline 阴影 + `var(--r-md)` 圆角。
  - 左：图标徽章（图表/看板 Lucide 图标）。
  - 中：两行信息 —— 结论标题（字重 600）+ 单行元信息（如 `orders-2026q3.csv · 4 项指标 · 2 张图表 · 数据表`）。
  - 右：状态/动作标识（未打开时为右箭头 `chevron-right`；当前打开时显示「查看中」或强调态指示）。
- **状态矩阵**：
  - `default`：常规可点击态。
  - `hover-focus`：背景轻微过渡到 `var(--raised)`，焦点环 `2px solid var(--accent)`。
  - `selected`：当该产出正在右侧 `ArtifactPanel` 中展示时，`box-shadow: 0 0 0 1.5px var(--accent), var(--lift)` + `background: var(--accent-soft)`。
  - `loading`：生成中状态，图标替换为旋转 spinner，副标题显示「正在生成可视化…」，不可点击。
  - `error`：生成或渲染失败，红色提示点 + 失败原因 + 「重试」按钮。
  - `disabled` / `dark`：禁用降透明；暗色模式反转高亮边框为亮白。
- **Interface**：
```ts
interface ArtifactSummary {
  id: string;
  version: number;          // 本会话内递增版本号，如 1, 2
  title: string;            // 结论句标题
  sourceName: string;       // 数据文件名，如 orders-2026q3.csv
  meta: string;             // 摘要，如 "4 项指标 · 2 张图表 · 数据表"
  createdAt: string;
}

interface ArtifactCardProps {
  artifact: ArtifactSummary;
  active: boolean;
  status: 'ready' | 'loading' | 'error';
  error?: string;
  onOpen(id: string): void;
  onRetry?(): void;
}
```

### 3.2 新增：`ArtifactPanel`（右侧可视化边栏）
- **吸顶操作栏（48px）**：
  - 左侧：产出标题 + 数据源名称；若本会话存在 ≥ 2 份产出，标题区域提供下拉切换器（如 `v2 · 华东区退款率拆解 ▾`），可在同一会话的多个产出间直接切换（切换时同步更新对话中对应 `ArtifactCard` 的 `selected` 状态）。
  - 右侧：「导出 CSV」按钮 + 「全屏 / 退出全屏」图标按钮（`maximize-2` / `minimize-2`）+ 「关闭」图标按钮（`x`）。
- **内容区（独立垂直滚动）**：
  - 依次承载 `KpiCard` 网格、`ChartCard` 区域、`DataTable`。
  - 容器宽度自适应（CSS Container Queries 或断点）：边栏宽度 < 680px 时 `ChartCard` 自动单列排布；宽屏或全屏态恢复两列网格，数据表获得完整横向空间。
- **状态矩阵**：`default`（分屏）、`fullscreen`（全屏）、`loading`（骨架屏）、`error`（就地报错 + 重试）、`empty`（筛选无结果）、`dark`。
- **Interface**：
```ts
interface ArtifactDetail extends ArtifactSummary {
  kpis: { label: string; value: string; delta?: string; tone?: 'good' | 'bad' | 'neutral' }[];
  charts: ChartPayload[];
  table?: { columns: string[]; rows: (string | number)[][] };
}

interface ArtifactPanelProps {
  artifact: ArtifactDetail;
  artifacts: ArtifactSummary[];
  mode: 'split' | 'fullscreen';
  status: 'ready' | 'loading' | 'error' | 'empty';
  onSelectArtifact(id: string): void;
  onToggleFullscreen(): void;
  onExportCsv(): void;
  onClose(): void;
}
```

### 3.3 演进：`CanvasEmpty` → `ChatEmpty`（对话首页空态）
- 收进主对话区中央，仅保留简洁标题与拖放/点击选择 CSV 虚线区。
- **不包含** 3 个推荐问题胶囊按钮，避免视觉噪音。

### 3.4 演进：`Composer` 内联灰色推荐词（Ghost Suggestion）
- **显示时机**：当输入框内容为空（`value.length === 0`）时显示灰色推荐词（`color: var(--text-muted)`），并伴随轻量快捷键提示（`Tab` / `→`）。
- **消失与恢复**：
  - 用户输入任意字符后，推荐词立即隐藏。
  - 用户将已输入内容全部删空（回到 `value.length === 0`）时，推荐词重新出现。
- **键盘补全**：
  - 在输入框为空且聚焦时，按下 `Tab` 或 `ArrowRight`（右方向键），将推荐词文本写入输入框并将光标置于末尾，随后隐藏推荐词提示。
  - 若输入框已有文本，`ArrowRight` 保持正常光标移动，`Tab` 保持默认焦点切换行为。
- **Interface 补充**：
```ts
interface ComposerProps {
  value: string;
  ghostPrompt?: string;     // 输入框为空时显示的灰色推荐词，支持 Tab / → 补全
  attachment?: { name: string; rows: number };
  busy: boolean;
  onChange(value: string): void;
  onAcceptGhost?(): void;
  onSend(): void;
}
```

### 3.5 保留组件
`Button`、`Segmented`、`RuntimeTile`、`RuntimeChip`、`SessionItem`、`RuntimePopover`、`KpiCard`、`ChartCard`、`DataTable`、`ChatMessage`、`ToolCall`、`ApprovalCard` 保持原有职责，继续遵循单色白黑反转主题。

## 4. 文件变更清单

1. `docs/design/shell/DESIGN.md`：更新布局架构（Chat-First + Artifact 侧栏 + 全屏）、响应式断点、Ghost Suggestion 与组件契约。
2. `docs/design/shell/design.src/styles.css`：重写主布局样式为两栏/分屏/全屏弹性架构，新增 `.artifact-card`、`.artifact-panel`、`.chat-empty` 与 `.composer` ghost text 样式。
3. `docs/design/shell/design.src/states/`：
   - 新增 `artifact-card-*.html`（default / hover / selected / loading / error / disabled）
   - 新增 `artifact-panel-*.html`（default / fullscreen / loading / error / empty）
   - 更新 `canvas-empty-*.html` → `chat-empty-*.html`（去掉 3 个推荐问题按钮）
   - 更新 `composer-empty.html`（展示灰色推荐词与 `Tab / →` 补全提示）
4. `docs/design/shell/design.src/screens/`：
   - 新增/重构 4 个屏幕：`chat-default.html`（纯对话态，含 `ArtifactCard`）、`chat-split.html`（分屏态）、`chat-fullscreen.html`（全屏态）、`chat-empty.html`（空会话首页）；以及暗色对照 `chat-split-dark.html`、`chat-default-dark.html`。
5. `docs/design/shell/design.src/manifest.json` & `docs/design/shell/design.html`：同步侧边栏导航、概览缩略图、页面原型（4 屏）、暗色对照（2 屏）、组件详情页、Interface 总表与内嵌 CSS。
6. `docs/design/shell/prototypes/shell.src.html` & `docs/design/shell/prototypes/shell.html`：重构为真实可交互原型（默认纯对话态，点击 `ArtifactCard` 打开/切换右侧 `ArtifactPanel`，支持边栏内多产出切换、全屏/还原、`Esc` 逐级退出、以及 `Composer` `Tab` / `→` 补全与删空恢复）。

## 5. 验收标准

- `design.html` 中 0 残留常驻三栏旧布局、`PrivacyInspector` 或蓝色强调色，侧边栏导航与所有 `data-route` 100% 匹配，`manifest.json` 合法。
- 在浏览器打开 `design.html` 可清晰查看纯对话态、分屏态、全屏态、空会话首页四屏，以及 `ArtifactCard`、`ArtifactPanel`、`ChatEmpty`、`Composer`（含灰色推荐词）全部浅色/暗色状态。
- 在浏览器打开 `prototypes/shell.html` 可实际操作：
  1. 初始加载为纯对话态，右侧边栏默认关闭；
  2. 点击对话中两张不同 `ArtifactCard` 分别打开并切换右侧可视化边栏，对应卡片高亮；
  3. 在右侧边栏内切换产出、点击全屏展开、再点还原或按 `Esc` 逐级退回；
  4. 清空输入框后出现灰色推荐词，按 `Tab` 或 `→` 自动填入；键入字符后隐藏，全部删除后重新出现；
  5. 切换深浅色主题时，所有黑白反转交互态保持高对比度。
