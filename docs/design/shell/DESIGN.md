# DESIGN — Scenix 主界面（Chat-First + Artifact 侧栏）

## 意图
让做数据分析的人在 3 秒内看出数据在说什么，以提问与阅读回答为核心焦点，按需展开可视化侧栏，界面冷静、可控。

## 方向与旋钮
- 主方向：quiet-precision
- 借用特质：高对比单色黑白交互、中性底色、毛玻璃侧栏、hairline 层次（浅色白底黑交互，深色黑底白交互）
- DESIGN_VARIANCE: 3  MOTION_INTENSITY: 3  VISUAL_DENSITY: 6
- 记忆点：纯黑白单色交互，对话流内联可视化产出卡（`ArtifactCard`）与读盘审批卡，右侧可视化侧栏（`ArtifactPanel`）按需分屏或全屏展开。

## 字体
| 角色 | 英文 | 中文 | 字重 | 用途 |
|---|---|---|---|---|
| display | -apple-system（SF），回退 Inter Tight | 苹方，回退思源黑体 SC | 600，字距 -0.025em 到 -0.035em | 页面标题、KPI 数字 |
| body | 同上 | 同上 | 400、500 | 对话、表格、表单、侧栏 |
| mono | ui-monospace / SF Mono，回退 JetBrains Mono | 同 body | 400 | 数字、路径、工具名、版本号 |

- 打包：Inter Tight latin 400/500/600、JetBrains Mono latin 400、思源黑体 SC 400/600（子集化到 GB2312 常用字，约 300KB 每字重）。macOS 不依赖这些，走系统字体。
- 许可：Inter Tight、JetBrains Mono、思源黑体均为 OFL-1.1，可随 app 分发。
- 字号刻度：12 / 12.5 / 13 / 15 / 22 / 32。主界面正文 13；[C 版首启原型](../onboarding/prototypes/c.html) 单独定义首屏（Geist 15px、版本号 JetBrains Mono 12px、系统中文回退，拉丁字体离线打包）。
- 行高：标题 1.2，正文 1.55（中文 1.6）。
- 数字：所有数据列、KPI 开 `font-variant-numeric: tabular-nums`。

## 颜色（oklch）
```css
:root {
  --bg:        oklch(0.985 0 0);
  --surface:   oklch(1 0 0);
  --raised:    oklch(0.99 0 0);
  --tint:      oklch(0.945 0 0);
  --border:    oklch(0.9 0 0);
  --text:      oklch(0.18 0 0);
  --text-muted:oklch(0.52 0 0);
  --accent:    oklch(0.18 0 0);
  --accent-fg: oklch(1 0 0);
  --c1:        oklch(0.18 0 0);
  --success: oklch(0.64 0.16 150);  --warning: oklch(0.74 0.15 70);
  --danger:  oklch(0.6 0.2 25);     --info:    oklch(0.58 0.16 245);
}
[data-theme="dark"] {
  --bg: oklch(0.145 0 0);  --surface: oklch(0.19 0 0);
  --raised: oklch(0.23 0 0); --tint: oklch(0.25 0 0); --border: oklch(0.3 0 0);
  --text: oklch(0.96 0 0); --text-muted: oklch(0.68 0 0);
  --accent: oklch(0.96 0 0);  --accent-fg: oklch(0.145 0 0);  --c1: oklch(0.96 0 0);
}
```
- 浅色模式以白色为主体、黑色为按钮与交互强调色；深色模式反转为黑底白交互。
- 图表分类色 6 个：黑/白（随主题等于 accent）、橙、青、红粉、紫、灰（参照/其他）；语义色不进分类色。
- 状态必须「颜色 + 文字或图形」同时表达，不单靠颜色。
- 深色模式下，未选中卡片与控件保留清晰 1px hairline 描边；选中态使用 `--accent`（浅色黑、深色白）描边与高亮底色，保持高对比度。
- `design.html` 的 RuntimeTile 定义 shell 组件状态；C 版首启保留自己的绿色 tokens、品牌 SVG / Plug 和勾选标记。未登录、状态无法确认或暂未接入的 Runtime 用虚线禁用态，不跟随原型的模拟可选状态。

## 间距 / 圆角 / 阴影
- 间距刻度：4 / 8 / 12 / 16 / 24 / 32 / 48
- 圆角：8（控件）/ 12（卡片）/ 20（弹窗，onboarding 卡片）
- 阴影：卡片用 hairline（0.5px 低对比描边）加双层极淡阴影；浮层（菜单、弹窗）用更深的一层；顶栏和侧栏半透明毛玻璃（`backdrop-filter: saturate(180%) blur(20px)`）

## 动效
- 时长：快 120ms（hover、按下）/ 中 200ms（面板收起展开、消息出现）
- easing：`cubic-bezier(0.2, 0, 0, 1)`
- 动的元素：控件背景色、会话栏宽度、面板展开收起、新消息（透明度加 8px 上移）
- `prefers-reduced-motion` 时：去掉位移，只留透明度

## 桌面窗口（Electron）
- macOS 窗口用 `titleBarStyle: 'hiddenInset'`。仅 macOS 在顶栏左侧预留 76px 给原生窗口按钮，空白处可拖拽，按钮、chip 和浮层不进入 drag 区。Linux 保留系统窗框，不画仿制窗口按钮。
- 顶栏高度 52px，毛玻璃背景：
  - 左侧：原生窗口按钮预留区（76px）+ 左侧历史栏折叠按钮 + 当前会话标题（空会话显示 `Scenix`）。
  - 右侧：仅保留 `RuntimeChip`（点击展开 `RuntimePopover`）。移除旧顶栏切换 Tab 与抽屉开关。

## 布局架构与响应式断点
- **默认结构（Chat-First）**：左侧对话历史栏 `240px`（顶部「新建对话」，下方为 `SessionItem` 列表，可收起）+ 主对话区铺满（消息流与 `Composer` 按 `max-width: 760px` 居中）。
- **四种页面状态**：
  1. **空会话首页**：左历史栏（可选）+ 主对话区居中展示 `ChatEmpty`（简洁标题 + CSV/Excel 拖放/选择虚线区，不展示推荐问题胶囊）+ 底部居中 `Composer`（内联灰色推荐词）。
  2. **纯对话态（默认）**：已有消息且右侧边栏关闭；模型生成可视化产出时，在对应 AI 回复末尾内联生成可点击的 `ArtifactCard`，不自动挤出右侧面板。
  3. **分屏态**：点击任意 `ArtifactCard` 展开右侧 `ArtifactPanel`。宽屏保留左历史栏（240px）+ 对话区（`minmax(380px, 44%)`）+ 1px hairline 分隔线 + 右侧 `ArtifactPanel`（`minmax(460px, 56%)`）；点击另一张 `ArtifactCard` 切换右侧展示内容，点击「关闭」或按 `Esc` 回到纯对话态。
  4. **全屏态**：点击 `ArtifactPanel` 顶栏「全屏」按钮触发，隐藏左历史栏与对话区，`ArtifactPanel` 占满顶栏下方 100% 宽高；点击「退出全屏」或按 `Esc` 回到分屏态，点击「关闭」回到纯对话态（`Esc` 遵循「全屏 → 分屏 → 关闭」逐级退出）。
- **响应式断点**：
  - **宽屏（`> 1100px`）**：分屏态可同时容纳左历史栏（240px）、对话区（44%）与右侧 `ArtifactPanel`（56%）；用户可手动收起左栏。
  - **中屏（`≤ 1100px`）**：打开右侧 `ArtifactPanel` 时自动收起左历史栏，为对话与可视化让出宽度；手动展开左栏时以左侧浮层覆盖。
  - **窄屏（`≤ 860px`）**：`ArtifactPanel` 打开时以全宽浮层覆盖对话区（等价全屏查看体验）；`≤ 720px` 时左历史栏默认收起，打开时以左侧抽屉覆盖，选中会话后自动收起且不丢失当前草稿。

## 核心组件契约
- **`ArtifactCard`（对话内可视化产出卡片）**：
  - 紧随 AI 回复文本之后内联展示，每轮产出独立成卡。
  - 结构：左图标徽章（Lucide `bar-chart-2`）+ 中两行信息（结论标题 600 字重 + 单行元信息 `文件名 · N 项指标 · N 张图表 · 数据表`）+ 右动作/状态指示（未打开时 `chevron-right`；展示中显示「查看中」并高亮 `--accent` 边框与 `--accent-soft` 底色）。
  - 状态矩阵：`default`、`hover-focus`、`selected`、`loading`（旋转 spinner +「正在生成可视化…」）、`error`（红色提示点 + 失败原因 +「重试」按钮）、`disabled` / `dark`。
- **`ArtifactPanel`（右侧可视化边栏）**：
  - 吸顶操作栏（48px）：左侧产出标题 + 数据源名称；当会话存在 `≥ 2` 份产出时，标题区提供版本下拉切换器（如 `v2 · 华东区退款率拆解 ▾`），切换时反向同步对话流对应 `ArtifactCard` 的 `selected` 高亮。右侧「导出 CSV」按钮 +「全屏 / 退出全屏」（`maximize-2` / `minimize-2`）图标按钮 +「关闭」（`x`）图标按钮。
  - 内容区（独立垂直滚动）：依次承载 `KpiCard` 网格、`ChartCard` 区域、`DataTable`。使用 CSS Container Queries（`@container` 宽度 `< 680px` 时图表单列排布；`≥ 680px` 宽屏或全屏态恢复两列网格，数据表获得完整横向空间）。
  - 状态矩阵：`default`（分屏）、`fullscreen`（全屏）、`loading`（骨架屏）、`error`（就地报错 + 重试）、`empty`（筛选无结果）、`dark`。
  - 既有 Canvas 布局、替换数据、刷新和保存操作保留在面板内容区；右侧操作栏不增加其他按钮。CSV 导出只包含当前筛选后的聚合表，用户选址保存；绑定项目不向项目文件夹外写入。
- **`ChatEmpty`（对话首页空态）**：
  - 居中于主对话区，仅保留简洁标题、本地解析说明与拖放/点击选择 CSV/Excel 虚线区。不放置推荐问题按钮。
- **`Composer`（内联灰色推荐词 Ghost Suggestion）**：
  - 当输入框内容为空（`value.length === 0`）时，在输入区展示灰色推荐词（`--text-muted`）与轻量按键提示（`Tab / →`）。
  - 输入任意字符（或开启输入法拼字）时立即隐藏；将已输入内容全部删空时立即恢复显示。
  - 空态聚焦下按 `Tab` 或 `ArrowRight` 自动填入推荐词并将光标置于末尾，随后隐藏提示；已有文本时 `ArrowRight` 保持正常光标移动，`Tab` 保持默认焦点切换。
- **审批卡与 Runtime 面板**：
  - Runtime 面板从顶栏 `RuntimeChip` 打开，显示首次配置中已接通的 Runtime；模型和思考强度的改动只影响当前会话。未接通的选项保持不可用。
  - 运行中或待审批时可以改选目标，顶栏显示「本轮完成后切换」，面板同时显示当前 Runtime 和待切换目标。待审批不是终态；旧轮结算后才应用目标，下一条显式消息才启动新 Runtime。
  - 读盘审批卡内联在对话流中：「允许一次」独占一行，「始终允许所有操作」和「拒绝」并排；审批结果是 `once | always | deny`，对应 `renderer.jsx` 的 `decide(choice)`。

## 与代码对齐的契约
- 会话侧栏按各自的运行状态显示「运行中」「待审批」「完成」「出错」；切换会话不改变状态。后台审批的系统通知只打开对应会话并显示同一张审批卡。忽略通知、通知不可用、点击通知或从侧栏切回均不构成授权。
- 审批结果是 `once | always | deny`，对应 `renderer.jsx` 的 `decide(choice)`；`always` 的按钮文案是「始终允许所有操作」。
- 图表沿用 A2UI v0.9 组件目录里的 Vega-Lite v6 规格（`app/src/catalog.mjs`），配色取 `--c1` 到 `--c6`；背景透明，坐标轴、网格和文字随工作台主题变化。图表或筛选失败在 `ArtifactPanel` 内就地提示。当前 CSV 工具每份产出生成一张图表，宽面板里的单图横跨两列；设计样例的多图、多 KPI 均为组件示意。
- KPI 的对比值颜色看业务好坏（`good / bad / neutral`），不看数字升降：退款率 +0.6pt 是 bad。
- Runtime 面板展示的是当前会话配置，不是模型服务健康探测。内置授权失效时，仍可使用已配置的本机 CLI，或从顶栏恢复内置账号；无可用 Runtime 时回到首启修复。

## 组件底座
手写 CSS 加 CSS 变量，沿用项目现状，不引入 Radix、Semi 一类组件库。交互形态参照 shadcn-ui 的对应组件，视觉全部由上面的 token 决定。

## 文案规范
- 尽量减少不必要的说明性文字：控件状态本身能表达的（如禁用置灰、选中态、标题），不额外加解释文案。
- 主操作用「动词 + 名词」：导出 CSV、允许一次、新建对话；单义的次操作可以简写：拒绝、重试、收起、关闭。
- 报错写原因和下一步，不道歉，不用感叹号。
- 不用「请」「您」；状态用名词短语：分析中、等你批准、已完成、查看中。
- 中文用全角标点，数字和千分位保持半角（18,420、¥2.84M）。
- Runtime、模型、工具名保持原文：Claude Code、gpt-6.2-sol、csv_dashboard。
- 图表和卡片标题写结论句，不写「趋势」「概览」。

## 本页禁用
- 不用紫蓝渐变，全站不出现任何渐变（毛玻璃是模糊，不是渐变）。
- 不用 emoji 当图标，图标统一用 Lucide。
- 不用「了解更多」「立即体验」「智能赋能」这类空话按钮和文案。
- 卡片里不再套卡片；KPI 一行不超过 5 个，不每个配图标。
- 不用弹跳、脉冲、悬浮上浮这类装饰动效。
- 不打包 SF Pro；不用 Lorem、John Doe 一类占位数据。
- critical 红色不做大面积底色，用文字加色点。
