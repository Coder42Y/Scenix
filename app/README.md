# Scenix 桌面应用

## 源码运行

进入本目录后安装依赖。开发版使用 PATH 中的 uv 启动本地 DuckDB。

```sh
npm ci
npm start
```

首次启动按 [C 版首屏](../docs/design/onboarding/prototypes/c.src.html) 设置 Runtime。Claude Code 和 Codex 先检查本机的登录状态；这不保证远端授权仍有效。没有可用 CLI 时，选「Scenix 内置」，使用 ChatGPT 浏览器授权或测试 OpenAI API key。内置凭据由 macOS 钥匙串保护，不写进本机 Pi 的配置。当前 AGY、独立 Pi CLI、其他订阅/API key 厂商与自定义服务显示为暂未接入；本机 CLI 不显示示例模型，使用 CLI 默认模型。

选择或拖入一份 CSV 或 Excel（`.xlsx`），输入分析要求。Excel 只读取第一个可见且有数据的工作表，以第一行有内容的行为表头，公式取文件中已保存的计算结果。日期列支持按日、周、月、季度、年汇总。比如「按月份统计订单量，按地区筛选」。图表里已定义的筛选在本地执行。展开 Canvas 后可以切换布局、保存，再打开已保存的 Canvas 并刷新原文件或替换 CSV。

通过「新建项目」绑定工作文件夹，每个项目有独立会话和 Canvas。重启应用会恢复项目清单、历史对话、内联界面和上次导入的数据源引用。最多 3 个模型任务同时运行。工具导出项目文件时会触发审批，可允许一次、拒绝，或明确选择「始终允许所有操作」。选择始终允许后，该项目范围内的需审批工具操作免审，可随时恢复逐次审批。

CSV 描述工具默认给当轮请求附加最多 3 行样本。升级后，各项目已保存的样本分享偏好仍然生效。默认「询问」下，内置 Pi 和 Claude Code 的通用文本读取（含项目内文件）在发送前逐次说明路径和范围并等待批准，不沿用导出信任。Codex 只支持「默认同意」，不会自动选中。

内置授权缺失或失效时，可在顶栏 Runtime 中选择「恢复 Scenix 内置」，不会改变仍可用的本机 CLI、项目或读文件权限。只有旧密文无法解密时，才需要确认「保留旧密文并重新配置」。

`npm test` 使用临时 CSV、临时项目和回环模型服务。Electron 窗口保持隐藏并关闭前台焦点、唤醒锁和系统通知。在 Linux 需要虚拟显示时可运行 `xvfb-run -a -s '-screen 0 1440x1000x24' npm test`。

### 原生窗口检查：主工作台（约 20 分钟）

运行 `npm start`，按首屏选择一个可用 Runtime。以下步骤不使用设计稿网页：

1. 在空 Canvas 查看导入提示。选一份 CSV，或把 Excel 拖入中央 Canvas；再试一个损坏的 `.xlsx`，确认界面报错且不替换先前有效数据。
2. 提问并等待内联图表，筛选后展开到 Canvas、切布局并保存。重启后打开已保存的 Canvas，选一份值已改变的同结构数据并刷新；确认数值更新。
3. 在对话输入未发送草稿。把内容区宽度从 1101px 缩到 1100px，从顶栏「对话」打开抽屉，再缩至 720px 并从顶栏打开会话列表。切换项目、拉宽、切回，确认草稿和原图仍在，没有追加已发送的消息。
4. 分别切换系统浅色和深色模式，检查发送按钮、会话选中态、键盘焦点和图表主色。打开 Runtime chip，只显示已配置选项；切换思考强度后确认下一条请求使用新档位。
5. 在绑定工作文件夹的项目里让模型通过原有工具导出仪表盘。收起对话栏后，顶栏仍提示「待审批」；切回该项目能看到审批卡，切换项目不自动批准。macOS 上另确认原生窗控、拖拽区和按钮点击区域；Linux 不绘制仿制窗控。

## macOS 本地安装包

0.1.0 安装验证产物在 `out/Scenix-0.1.0-macOS-arm64.dmg`。打开镜像并将 Scenix 拖入 Applications。应用包含 Pi、Python 和 DuckDB。带有首次配置的构建从 Runtime 选择开始，不要求先在 Pi CLI 登录。

在 macOS 上执行 `npm run package:macos` 按构建机架构生成 DMG。构建机需要 uv 和命令行开发工具。`npm run test:macos` 静默挂载镜像，复制出应用并在隐藏窗口中验收。测试把 PATH 限制在系统目录，以验证内置的 CSV 运行环境。

构建产物使用本地临时签名，供本机测试。对外分发需要 Developer ID 签名和公证。

如单独安排 macOS 首跑验收，使用干净用户（约 25–40 分钟）：

1. 无可用 CLI 时进入「Scenix 内置」。先取消 ChatGPT 授权并重试，完成授权后选择模型/思考强度，回工作台发送一句话；确认收到真实响应，再重启发送一次。
2. 换另一干净用户，先测无效 OpenAI key，再测自己的有效 key。完成设置、发送首条请求、重启再发送。只记录 App 版本、模型 ID、档位和结果，不记录凭据或授权回调。
3. 本机已登录 Claude Code/Codex 时确认可选择且可跳过账号页；测试对应磁盘策略。导入 `bench/datasets/tips.csv`，按 `day` 计数并用 `time` 筛选；`Lunch` 应只显示 Fri 7、Thur 61。

### Apple Silicon CI 候选构建

[Scenix macOS candidate](../.github/workflows/macos-candidate.yml) 在面向 `dev` 或 `main`、且修改该工作流文件的 PR 上自动运行。PR 检查只验证 Apple Silicon runner、安装依赖并构建 renderer，不打包、测试或上传 DMG。

手动候选构建只允许选择 `dev` 或 `main`。须先确认 SCEN-12 验收已通过，再将 `acceptance_complete` 设为 `true`，并将 `expected_sha` 填为已获准候选的完整 40 位 commit SHA；它必须与所选分支本次运行的 SHA 完全一致。

从获准的候选归档接收方取得原生 age 公共接收者（格式为 `age1...`），填入必填项 `artifact_recipient`。私钥不得提交到仓库、填入该字段或用于工作流。

手动运行会打包并冒烟测试 DMG，上传经 age 加密的 `.dmg.age`、校验和及 commit SHA 作为内部候选归档；不会上传明文 DMG，也不属于对外发布。
