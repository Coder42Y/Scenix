# Spike 03 · A2UI 图表与本地筛选

在本目录执行 `npm ci` 后运行 `npm start` 打开演示，或运行 `npm test` 执行 Electron 验收。演示使用内置订单样本。

A2UI 自定义 `Chart` 组件接收 Vega-Lite spec 和数据模型路径。点击地区筛选后，应用在本地重新聚合样本，发送 `updateDataModel` 更新 `/rows`，已有 Vega View 随之更新数据。Vega 表达式通过解释器执行。

测试在 macOS Electron 中实际点击按钮，验证「全部地区 → 华北 → 全部地区」的柱形数量为 3 → 2 → 3，订单值相应改变，SVG 实例始终相同。筛选和聚合路径无需模型。
