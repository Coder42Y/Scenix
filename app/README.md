# Scenix 桌面应用

## 源码运行

进入本目录后安装依赖。开发版使用 PATH 中的 uv 启动本地 DuckDB，模型凭据复用本机 Pi 配置。

```sh
npm ci
SCENIX_PROVIDER=openai-codex SCENIX_MODEL=gpt-6.2-sol npm start
```

选择或拖入一份 CSV 或 Excel（`.xlsx`），输入分析要求。Excel 只读取第一个可见且有数据的工作表，以第一行有内容的行为表头，公式取文件中已保存的计算结果。日期列支持按日、周、月、季度、年汇总。比如「按月份统计订单量，按地区筛选」。图表里已定义的筛选在本地执行。展开 Canvas 后可以切换布局、保存，再打开已保存的 Canvas 并刷新原文件或替换 CSV。

通过「新建项目」绑定工作文件夹，每个项目有独立会话和 Canvas。重启应用会恢复项目清单、历史对话、内联界面和上次导入的数据源引用。最多 3 个模型任务同时运行。工具导出项目文件时会触发审批，可允许一次、拒绝，或明确选择「始终允许所有操作」。选择始终允许后，该项目范围内的需审批工具操作免审，可随时恢复逐次审批。

「已发给模型的内容」显示本次启动后该会话最近一次请求的正文和 HTTP 状态。每个项目可独立关闭 CSV 样本。开启时，CSV 描述工具给当轮请求附加最多 3 行样本。

`npm test` 使用临时 CSV、临时项目和回环模型服务。Electron 窗口保持隐藏并关闭前台焦点、唤醒锁和系统通知。

## macOS 本地安装包

0.1.0 安装验证产物在 `out/Scenix-0.1.0-macOS-arm64.dmg`。打开镜像并将 Scenix 拖入 Applications。应用包含 Pi、Python 和 DuckDB。直接启动会复用本机已授权的 Pi ChatGPT 登录。

在 macOS 上执行 `npm run package:macos` 按构建机架构生成 DMG。构建机需要 uv 和命令行开发工具。`npm run test:macos` 静默挂载镜像，复制出应用并在隐藏窗口中验收。测试把 PATH 限制在系统目录，以验证内置的 CSV 运行环境。

已在 Apple Silicon 验收。构建产物使用本地临时签名，供本机测试。对外分发需要 Developer ID 签名和公证。
