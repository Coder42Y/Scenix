# DESIGN — Scenix 主界面

## 意图
让做数据分析的人在 3 秒内看出数据在说什么，并且始终知道哪些内容发给了模型，感觉冷静、可控。

## 方向与旋钮
- 主方向：quiet-precision
- 借用特质：Apple 系统应用的中性底色、单一 accent、毛玻璃侧栏、hairline 层次（只取特质，不用 SF Pro、不用 Apple 品牌色值）
- DESIGN_VARIANCE: 3  MOTION_INTENSITY: 3  VISUAL_DENSITY: 6
- 记忆点：「已发给模型的内容」常驻顶栏，读盘审批卡内联在对话里。隐私可见是全站唯一的大胆决定，其余保持克制。

## 字体
| 角色 | 英文 | 中文 | 字重 | 用途 |
|---|---|---|---|---|
| display | -apple-system（SF），回退 Inter Tight | 苹方，回退思源黑体 SC | 600，字距 -0.025em 到 -0.035em | 页面标题、KPI 数字 |
| body | 同上 | 同上 | 400、500 | 对话、表格、表单、侧栏 |
| mono | ui-monospace / SF Mono，回退 JetBrains Mono | 同 body | 400 | 数字、路径、工具名、版本号 |

- 打包：Inter Tight latin 400/500/600、JetBrains Mono latin 400、思源黑体 SC 400/600（子集化到 GB2312 常用字，约 300KB 每字重）。macOS 不依赖这些，走系统字体。
- 许可：Inter Tight、JetBrains Mono、思源黑体均为 OFL-1.1，可随 app 分发。
- 字号刻度：12 / 12.5 / 13 / 15 / 22 / 32。主界面正文 13，onboarding 15。
- 行高：标题 1.2，正文 1.55（中文 1.6）。
- 数字：所有数据列、KPI 开 `font-variant-numeric: tabular-nums`。

## 颜色（oklch）
```css
:root {
  --bg:        oklch(0.972 0.002 270);
  --surface:   oklch(1 0 0);
  --tint:      oklch(0.945 0.003 270);
  --border:    oklch(0.9 0.003 270);
  --text:      oklch(0.22 0.005 270);
  --text-muted:oklch(0.55 0.006 270);
  --accent:    oklch(0.58 0.16 245);
  --accent-fg: oklch(1 0 0);
  --success: oklch(0.64 0.16 150);  --warning: oklch(0.74 0.15 70);
  --danger:  oklch(0.6 0.2 25);     --info:    oklch(0.58 0.16 245);
}
[data-theme="dark"] {
  --bg: oklch(0.17 0.003 270);  --surface: oklch(0.215 0.004 270);
  --accent: oklch(0.7 0.14 245);  /* 其余见 shell.src.html */
}
```
- 图表分类色 6 个：蓝、橙、青、红粉、紫、灰（参照/其他），第一个等于 accent；语义色不进分类色。
- 状态必须「颜色 + 文字或图形」同时表达，不单靠颜色。
- 深色模式下，未选中 Runtime 卡片用 1px 内描边 `oklch(0.42 0.005 270)`，选择圈用 1.5px `oklch(0.56 0.005 270)`。选中态保留蓝色描边和勾号；不改浅色模式或全局分隔线。

## 间距 / 圆角 / 阴影
- 间距刻度：4 / 8 / 12 / 16 / 24 / 32 / 48
- 圆角：8（控件）/ 12（卡片）/ 20（弹窗，onboarding 卡片）
- 阴影：卡片用 hairline（0.5px 低对比描边）加双层极淡阴影；浮层（菜单、弹窗）用更深的一层；顶栏和侧栏半透明毛玻璃（`backdrop-filter: saturate(180%) blur(20px)`）

## 动效
- 时长：快 120ms（hover、按下）/ 中 200ms（面板收起展开、消息出现）
- easing：`cubic-bezier(0.2, 0, 0, 1)`
- 动的元素：控件背景色、会话栏宽度、新消息（透明度加 8px 上移）
- `prefers-reduced-motion` 时：去掉位移，只留透明度

## 桌面窗口（Electron）
- macOS 窗口用 `titleBarStyle: 'hiddenInset'`。仅 macOS 在顶栏左侧预留 76px 给原生窗口按钮，空白处可拖拽，按钮、chip 和浮层不进入 drag 区。Linux 保留系统窗框，不画仿制窗口按钮。
- 顶栏高度 52px，毛玻璃背景。

## 布局与窄屏
- 宽屏三栏：会话列表 220px、中央画布自适应、对话 360px，两侧栏都可收起。侧栏沿用「新建项目」，不创建额外的会话层级。
- 宽度 ≤ 1100px：对话栏默认收起，通过顶栏「对话」打开右侧抽屉（200ms 滑入），不做底部布局；缩放只改变呈现，不重建会话。
- 宽度 ≤ 720px：顶栏会话按钮仍可用。会话列表默认收起，打开时从左侧覆盖画布，选中项目后收起；不丢失当前会话草稿。
- 画布标题栏空间不足时可换行；「导出 CSV」作为完整按钮移到下一行，不压缩、不拆字，按钮内文字水平和垂直居中。此处定义视觉，不新增导出功能。
- 「已发给模型的内容」是画布上方的浮动面板（380px），窄屏下贴右边；其开关不关闭 Canvas。Runtime 面板（360px）从顶栏 chip 打开；本版仅只读显示已接通的内置 Pi 及实际配置，不提供 Runtime 切换。设计稿中的其他 Runtime 是状态示意，不代表已经接通。
- 审批卡在 360px 对话栏内：「允许一次」独占一行，「始终允许所有操作」和「拒绝」并排。

## 与代码对齐的契约
- 审批结果是 `once | always | deny`，对应 `renderer.jsx` 的 `decide(choice)`；`always` 的按钮文案是「始终允许所有操作」。
- 图表是 A2UI v0.9 组件目录里的 Vega-Lite v6 规格（`app/src/catalog.mjs`），配色取 `--c1` 到 `--c6`。
- KPI 的对比值颜色看业务好坏（`good / bad / neutral`），不看数字升降：退款率 +0.6pt 是 bad。
- 「已发给模型的内容」对应 `workbench.jsx` 的 request inspector：最近请求状态、只读请求体、样本行开关。开关只在保存成功后改变；保存失败在浮层内说明原因与重试方式，不收起 Canvas 或打开对话。
- Pi 只读入口展示的是本机配置，不是模型服务健康探测。仅有订阅模型配置而无 OAuth 登录时显示「Pi 未连接」；不要求本地无密钥 provider 登录订阅。

## 组件底座
手写 CSS 加 CSS 变量，沿用项目现状，不引入 Radix、Semi 一类组件库。交互形态参照 shadcn-ui 的对应组件，视觉全部由上面的 token 决定。

## 文案规范
- 主操作用「动词 + 名词」：导出 CSV、允许一次、新建会话；单义的次操作可以简写：拒绝、重试、收起。
- 报错写原因和下一步，不道歉，不用感叹号。
- 不用「请」「您」；状态用名词短语：分析中、等你批准、已完成。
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
