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

`npm test` 使用临时 CSV、临时项目和回环模型服务。Electron 窗口保持隐藏并关闭前台焦点、唤醒锁和系统通知。在 Linux 需要虚拟显示时可运行 `xvfb-run -a -s '-screen 0 1440x1000x24' npm test`。

### Linux：定向验收未登录订阅

```sh
SCENIX_SUBSCRIPTION_ELECTRON=/path/to/raw/electron xvfb-run -a npm run test:subscription-unlinked
```

`SCENIX_SUBSCRIPTION_ELECTRON` 指向获准的原始 Electron ELF；未设置时使用 `node_modules/electron/dist/electron`，不触发下载。它与供其余套件使用的 `SCENIX_TEST_EXECUTABLE` 分开，两者不可互换。此入口要求 Linux arm64/x64、`/usr/bin/python3`、Landlock ABI ≥4 和 `libseccomp.so.2`。它用新建的空 HOME/Pi/XDG 目录启动，不继承账号或代理变量；内核拒绝出站 TCP、UDP 和其他 IP socket，只保留本地 X11/IPC 与 Playwright 所需的入站回环监听。不满足隔离条件就退出，不回退到普通 launcher。定向看到「Pi 未连接」并验证无请求记录后，再带上同一个 `SCENIX_SUBSCRIPTION_ELECTRON` 复跑原 Xvfb 全套。

源码窗口套件有三条受控 Runtime 用例，覆盖审批结算后切换、通知只定位、CLI 证据及重启后验证 Canvas 来源和查询兼容性。同路径替换数据后，缺列或类型不兼容的 Canvas 不会被交接或改写为计数。它们仅在未打包、显式启用的无人值守回环 fixture 中注册测试 Runtime；打包版不包含测试 adapter，也不因此开放 Codex。

### 原生窗口检查：主工作台（约 20 分钟）

使用获准的现有 Pi 配置运行 `npm start`。以下步骤不使用设计稿网页：

1. 在空 Canvas 查看导入提示。选一份 CSV，或把 Excel 拖入中央 Canvas；再试一个损坏的 `.xlsx`，确认界面报错且不替换先前有效数据。
2. 提问并等待内联图表，筛选后展开到 Canvas、切布局并保存。重启后打开已保存的 Canvas，选一份值已改变的同结构数据并刷新；确认数值更新。
3. 在对话输入未发送草稿。把内容区宽度从 1101px 缩到 1100px，从顶栏「对话」打开抽屉，再缩至 720px 并从顶栏打开会话列表。切换项目、拉宽、切回，确认草稿和原图仍在，没有追加已发送的消息。
4. 在窄窗的 Canvas 上打开「已发给模型的内容」，再点「对话」或「会话」，确认新入口不被隐私面板盖住，图表也未收起。用未发过消息的项目核对空态，并在已有请求的项目核对只读请求体及样本开关。打开 Pi chip，确认无其他可用 Runtime 入口。
5. 在绑定工作文件夹的项目里让模型通过原有工具导出仪表盘。收起对话栏后，顶栏仍提示「待审批」；切回该项目能看到审批卡，切换项目不自动批准。macOS 上另确认原生窗控、拖拽区和按钮点击区域；Linux 不绘制仿制窗控。

## macOS 本地安装包

0.1.0 安装验证产物在 `out/Scenix-0.1.0-macOS-arm64.dmg`。打开镜像并将 Scenix 拖入 Applications。应用包含 Pi、Python 和 DuckDB。直接启动会复用本机已授权的 Pi ChatGPT 登录。

在 macOS 上执行 `npm run package:macos` 按构建机架构生成 DMG。构建机需要 uv 和命令行开发工具。`npm run test:macos` 静默挂载镜像，复制出应用并在隐藏窗口中验收。测试把 PATH 限制在系统目录，以验证内置的 CSV 运行环境。

已在 Apple Silicon 验收。构建产物使用本地临时签名，供本机测试。对外分发需要 Developer ID 签名和公证。
