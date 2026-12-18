# Spike 01 · Pi 与 A2UI

Electron 主进程内嵌一个 Pi 会话。模型通过 `a2ui_render` 发送 A2UI v0.9 消息，React 渲染器即时显示面板。点击「为这组数据想个标题」后，同一个 Pi 会话根据虚构样本拟标题并更新原面板。

在本目录安装依赖并启动。模型需已经在 Pi 中配置，以下以 Z.ai Coding Plan 为例。

```sh
npm ci
SCENIX_PROVIDER=zai SCENIX_MODEL=glm-4.7 npm start
```

`npm test` 启动 Electron 和一个只监听回环地址的模型测试服务，验证工具消息在对话结束前显示、按钮事件返回同一会话、标题在同一面板上更新。测试无需模型凭据。

日期筛选、地区筛选和刷新可以直接执行已定义的本地查询。这个演示按钮要求模型理解样本并拟标题。
