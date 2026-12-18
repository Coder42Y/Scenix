# Scenix 桌面应用

## 源码运行

进入本目录后安装依赖。开发版使用 PATH 中的 uv 启动本地 DuckDB。

```sh
npm ci
npm start
```

首次启动按 [C 版首屏](../docs/design/onboarding/prototypes/c.src.html) 设置 Runtime。普通源码模式的 Claude Code 和 Codex 先检查本机登录；没有可用 CLI 时可选「Scenix 内置」。隔离的 Pi → Codex Handoff 仍仅限 Linux ARM64 源码版显式 opt-in，且要求[校验通过的专用 launcher](#linux-arm64-源码隔离交接契约)。内置凭据受平台的系统保护，不会写进本机 Pi 配置。

在空对话选择或拖入 CSV 或 Excel（`.xlsx`），再输入分析要求，例如「按月份统计订单量，按地区筛选」。Excel 读取第一个可见且有数据的工作表；第一行有内容的行作表头，公式取文件中已保存的计算结果。日期列支持按日、周、月、季度、年汇总。分析结果先出现在对话中的可视化卡片，点卡片才打开右侧面板。面板可切换不同产出、筛选、导出聚合 CSV 或全屏查看；筛选和刷新在本地执行。需要持久化布局和查询时，在面板保存 Canvas，之后可从输入区上方打开、刷新原文件或替换数据文件。

「新建对话」通过现有工作文件夹选择器创建项目会话；每个项目有独立会话和 Canvas。重启应用会恢复项目、历史对话、产出版本和上次导入的数据源引用。最多 3 个模型任务同时运行。用户直接导出要通过保存对话框选择新文件；绑定项目的导出仍限于项目文件夹。模型发起的项目文件导出继续经过审批，可允许一次、拒绝，或选择「始终允许所有操作」；已授权项目可以恢复逐次审批。

全量源数据默认留在本机。CSV 描述工具默认附加最多 3 行样本，升级后继续遵循保存的项目偏好；不显示旧的请求检查器或样本开关。默认「询问」下，内置 Pi 和 Claude Code 的通用读取须逐次批准，不沿用导出信任。内置 Pi 选「默认同意」时，只有实际位于当前项目已绑定工作文件夹内的文本免审；范围外、未绑定、旧项目未登记目录身份，或目录已被替换／无法确认时，仍须「允许一次」。通用读取最多将文件前 16 KiB 发送给模型，不受 CSV 样本设置限制。此目录规则针对内置 Pi，不代表外部 CLI 的原生隔离。Codex 只支持「默认同意」，不会自动选中。

内置授权缺失或失效时，可在顶栏 Runtime 中选择「恢复 Scenix 内置」，不会改变仍可用的本机 CLI、项目或读文件权限。只有旧密文无法解密时，才需要确认「保留旧密文并重新配置」。

`npm test` 使用临时 CSV、临时项目和回环模型服务。Electron 窗口保持隐藏并关闭前台焦点、唤醒锁和系统通知。在 Linux 需要虚拟显示时可运行 `xvfb-run -a -s '-screen 0 1440x1000x24' npm test`。

### Linux ARM64 源码隔离交接契约

此契约仅描述宿主如何认定专用 Codex 就绪，不提供 launcher、存储、出站许可或登录步骤。未独审这些条件时保持禁用。

1. 宿主只在 Linux ARM64 未打包源码且 `SCENIX_CODEX_HANDOFF_ACCEPTANCE=1` 时进入隔离模式。维护者须同时配置 `SCENIX_CODEX_HANDOFF_LAUNCHER`（受审且受保护的绝对路径）、`SCENIX_CODEX_HANDOFF_LAUNCHER_SHA256`（小写 SHA-256）及 `SCENIX_CODEX_HANDOFF_PROFILE_ID`（1–64 位 ASCII 字母、数字、`_` 或 `-` 的非敏感专用 profile 标签）。路径及其父目录、间接依赖和配置必须由受信环境保护；宿主 pin 不是隔离证明。macOS 和 Linux 安装包禁用 Codex。Windows 安装包可使用普通 CLI。普通模式不使用这些隔离配置。
2. 宿主只运行同一经过 pin 校验的 launcher 的 `scenix-readiness` 子命令（launcher 所在目录，固定 `PATH=/usr/bin:/bin`、`LANG=C.UTF-8`，无继承 HOME、凭据、代理或 MCP 令牌）。该命令只做本地可信就绪检查，不登录、不请求模型、不使用普通 `login status` 作为就绪信号；须验证受审的专用 CLI、配置、存储及 ChatGPT 身份，用单个严格 JSON 如 `{"version":"0.177.4","auth":"chatgpt","profileId":"qa-codex"}` 输出到 stdout，并以 0 退出且 stderr 为空。标签不是账号标识，不能包含凭据。缺配置、错 pin、就绪异常、错标签或超过 3.5 秒均拒绝；启动恢复、手动刷新及执行前均不查找或退回普通 Codex。
3. 执行前宿主重查 pin 与绑定身份，向同一 launcher 的 `exec` 提供 `SCENIX_CODEX_PROFILE_ID` 和单轮 MCP 令牌。launcher 必须在执行边界核对该标签仍绑定同一受审原生 CLI、专用身份及存储；状态或身份变化须在模型或工具执行前拒绝，不能仅回显传入标签或返回固定 ready。标签及路径不发给 renderer 或模型；launcher 必须把控制信息留在受信边界，不能下传给模型可控命令。
4. 模型通过本轮 MCP 导出时，旧 `allow-all` 不生效，只能由宿主「允许一次」。拒绝当前导出会立即关闭本轮 MCP 路由，不等子进程退出；迟到或重放的决定不会影响其他轮次、写入或保存信任。项目内隔离轮复用权限控件「撤销本轮权限」：`ask` 和 `allow-all` 下均可用，即使审批卡刚消失。只有匹配当前轮次的撤销请求才会结束本轮，再按需将旧 `allow-all` 恢复为 `ask`；旧轮次的撤销请求没有副作用。不带轮次的「恢复逐次审批」只修改项目策略，不停止正在运行的轮次。未开始写的批准作废，已开始的排他写照实结算，不回滚。保留首个导出开始后 30 秒的宿主单调截止。若 launcher 有更早截止，须在该边界及时切断工具访问，不能等退出后才撤销。

### 原生窗口检查：主工作台（约 20 分钟）

运行 `npm start`，按首屏选择一个可用 Runtime。以下步骤不使用设计稿网页：

1. 打开空对话：顶栏右侧有 Runtime chip，中间有 CSV/Excel 拖放区。空输入框按 `Tab` 和 `→` 分别补全；键入任意字符后提示隐藏，删空恢复。导入损坏的 `.xlsx`，确认报错且不替换先前有效数据。
2. 用同一数据源发两轮分析：结果先出现在两张卡片，不自动展开面板。点第一张、用面板版本菜单切换第二张，确认卡片高亮跟随。筛选到无结果时确认空态和导出禁用；取消筛选后导出 CSV，核对导出行与表格一致。
3. 在输入框留下未发送草稿。打开可视化产出，把窗口内容宽度依次调为 1101、1100、861、860、720 px，确认历史栏收起、面板全宽覆盖、历史栏可作抽屉打开。拉宽后点击「全屏」，连续按两次 `Esc` 确认先回分屏再关闭；草稿仍在。切换系统浅色与深色主题，核对发送按钮、选中态、键盘焦点框和图表颜色反转；打开 Runtime chip，核对已配置的选项及模型、思考强度设置。
4. 将 Canvas 设为「宽屏」并保存。打开已保存的 Canvas，从版本菜单切走再切回，确认仍是「宽屏」；直接保存后重启，再打开已保存的 Canvas 核对布局。替换为结构相同但数值不同的数据并刷新，核对表格和图表；再试无法读取的数据文件，确认失败提示与重试。
5. 在已绑定工作文件夹的会话里让模型调用导出工具，切去另一会话。确认后台未写文件，切回后仍能看到审批卡，再作决定。在 macOS 核对原生窗控、拖拽区和按钮点击区域；Linux 不绘制仿制窗控。

### 原生窗口检查：后台审批（约 5 分钟）

1. 在有仪表盘的项目 A 要求导出，切到 B，确认 A 显示「待审批」、项目文件夹无导出文件，B 还能完成一轮请求。
2. 在 macOS 点 A 的系统通知。确认只定位 A 并显示原审批卡，文件夹仍无导出文件；点「拒绝」，确认仍未写入。
3. 在 macOS 系统设置禁用 Scenix 通知后重试。从侧栏切回 A，确认仍需明确点「允许一次」才写入一份文件，再发一次导出仍须审批。`npm test` 使用替身检查通知回跳，不替代原生系统通知验证。

## Windows x64 本地测试版

首启使用绿色的 C 版引导。进入会话后，工作台按[主界面设计](../docs/design/shell/DESIGN.md)显示明暗主题，窗口右上角保留 Windows 原生控件。[展示页源码](../docs/design/shell/design.src/)用于核对界面，示例会话和示例数字不随应用启动。Windows 额外样式和[离线字体](./windows/fonts/README.md)位于 `app/windows/`，仅 Windows 加载，macOS 打包范围不变。

可从首页拖入文件，也可用输入框左下角的「附件」。产生图表后，点击回复中的卡片进入分屏。再点「全屏」，连续按两次 `Esc` 可逐级返回分屏和对话。面板根据当前分组显示真实的汇总指标，筛选或刷新后同步更新。

安装版使用 `out/Scenix-0.1.0-Windows-x64-Setup.exe`，默认安装在当前用户的 `%LOCALAPPDATA%\Programs\Scenix`，可从开始菜单启动。免安装版请解压完整的 `out/Scenix-0.1.0-Windows-x64.zip`，再运行 `Scenix-win32-x64\Scenix.exe`。保留同目录的 `resources` 和 DLL。两个版本都应包含 Python、DuckDB 和 openpyxl，最终用户无需安装 uv。当前测试包未使用 Windows 代码签名证书。

初次使用可选「Scenix 内置」。系统凭据保护使用 Electron `safeStorage`。Windows 的本机工具查找支持 PATH 中的原生 EXE 和带有标准入口文件与 Node.js 的 Claude Code、Codex npm 安装。应用不会直接执行未知的批处理脚本。

Windows 安装版和免安装版均会检测本机 Codex CLI。确认 `codex --version` 和 `codex login status` 成功后，在「选择 Runtime」页手动勾选显示「登录状态已确认」的 Codex。只使用 Codex 时取消勾选「Scenix 内置」即可跳过内置账号登录。Codex 使用 CLI 默认模型，文件读取权限固定为「默认同意」，可能将读取的文件内容发送给模型。

首次试用建议导入 `bench/datasets/tips.csv`，要求按 `day` 统计笔数并用 `time` 筛选。选择 `Lunch` 后应得到 Fri 7 和 Thur 61。保存 Canvas，关闭重开，替换同结构文件再刷新。

### 从源码开发

建议在本地 NTFS 磁盘使用 Node.js 24 x64、npm、uv 和 Python 3.13。PowerShell 下在 `app` 目录执行以下命令。

```powershell
uv python install 3.13
$env:UV_PYTHON = '3.13'
uv sync --script runtime/csv.py
npm.cmd ci
node node_modules/electron/install.js
npm.cmd start
```

安装好依赖后，也可以双击 `app/start-windows.cmd` 启动开发版。它优先使用本地 `out/tools/bin/uv.exe`（相对仓库根目录），否则从 PATH 查找 uv。脚本不会修改系统环境变量。

运行 `npm.cmd test` 验证源码。测试使用临时项目、合成凭据和本机回环服务。对 Windows 目录联接和硬链接的测试需要 NTFS 临时目录。Python 数据进程通过 UTF-8 JSON 与 Electron 通信，测试应保留中文文件名、表头和中文错误文案。

### 生成和验证安装包

完整构建需要 Inno Setup 6.7.3。若编译器未安装到默认目录，将环境变量 `ISCC` 指向 `ISCC.exe`。仅需 ZIP 时运行 `npm.cmd run package:windows -- --zip-only`。如已有官方 Electron ZIP，可将 `SCENIX_ELECTRON_ZIP_DIR` 指向 ZIP 所在目录，脚本按锁定版本校验 SHA-256。

```powershell
npm.cmd run package:windows
npm.cmd run test:windows
```

`test:windows` 默认验收 `out/Scenix-win32-x64`，可传入其他已安装的应用目录，如 `npm.cmd run test:windows -- "$env:LOCALAPPDATA\Programs\Scenix"`。它限制子进程 PATH，验证打包后的真实 Electron 窗口和内置数据工具。运行时不会使用现有账号。手工验收还需在干净 Windows 账户上验证真实模型登录、通知点击回到待审批会话、拒绝不写文件及卸载。仅在本地构建和验证，Windows 工作流不上传安装包。

## macOS 本地安装包

0.1.0 安装验证产物在 `out/Scenix-0.1.0-macOS-arm64.dmg`。打开镜像并将 Scenix 拖入 Applications。应用包含 Pi、Python 和 DuckDB。带有首次配置的构建从 Runtime 选择开始，不要求先在 Pi CLI 登录。

macOS 安装包禁用本机 Codex CLI：不会发现、恢复、选择或执行 Codex。启动时会忽略旧配置中的 Codex，不改写配置文件。已登录的 Claude Code 和「Scenix 内置」仍可用。

在 macOS 上执行 `npm run package:macos` 按构建机架构生成 DMG。构建机需要 uv 和命令行开发工具。拿到获准验收的同架构 DMG 后，`npm run test:macos` 会静默挂载镜像、复制并验签 `Scenix.app`，再启动包内可执行文件。CSV 流程仅用系统 PATH 验证内置数据运行环境；独立的 Codex 用例用临时 HOME 和 profile、合成 CLI 与旧配置，验证 Codex 不被探测、不恢复或选中、不执行，并确认可用的 Claude Code 替身仍能回复。不会使用真实账号或现有配置。单独运行 `node --test test/packaged-codex.test.mjs` 只自测替身，不能作为 DMG 实测证据。

构建产物使用本地临时签名，供本机测试。对外分发需要 Developer ID 签名和公证。

如单独安排 macOS 首跑验收，使用干净用户（约 25–40 分钟）：

1. 无可用 CLI 时进入「Scenix 内置」。先取消 ChatGPT 授权并重试，完成授权后选择模型/思考强度，回工作台发送一句话；确认收到真实响应，再重启发送一次。
2. 换另一干净用户，先测无效 OpenAI key，再测自己的有效 key。完成设置、发送首条请求、重启再发送。只记录 App 版本、模型 ID、档位和结果，不记录凭据或授权回调。
3. 本机已登录 Claude Code 时确认可选择且可跳过账号页；测试对应磁盘策略。安装包中不应显示 Codex 选项。导入 `bench/datasets/tips.csv`，按 `day` 计数并用 `time` 筛选；`Lunch` 应只显示 Fri 7、Thur 61。

### Apple Silicon CI 候选构建

[Scenix macOS candidate](../.github/workflows/macos-candidate.yml) 对目标为 `dev` 或 `main` 的 PR，以及这两个分支的 push，运行 **macOS ARM64 non-packaging checks**。PR 检查的是精确 PR head，不是 GitHub 临时 merge ref；push 检查的是 push SHA。工作流先核对 checkout SHA，在 job summary 记下 commit 和 tree，再运行门槛测试、构建 renderer 并运行 `npm run test:non-electron`（需要 uv）。本地可在仓库根目录执行 `node --test .github/scripts/candidate-gate.test.mjs`，不触发候选构建。

这项检查不运行 Electron、不打包或上传 DMG，不等同于必需检查已配置。SCEN-36 冻结 `main` base、`dev` head 和拟合入树后，Reviewer 须核对同 SHA 的 job summary、另查拟合入树和获准 sandbox 下的 Electron／真实模型回归。人工 Mac 实机豁免不代替这些检查，也不代替 runner 冒烟。

1. **Reviewer** 完成 SCEN-12 前置核对；维护者通过受保护 PR 将 Scenix 的 `dev` 合入 `main`。仓库所有者核对最终 `main` commit、经审 tree、合入的 workflow、同版本检查和回归，并确认允许将未加密的 DMG 上传至公开仓库的 Actions Artifacts。登录 GitHub 且有仓库读取权限的用户均可下载。
2. **仓库所有者** 在该已合入 PR 上新建一条普通评论。正文按下面四行填写，不含代码围栏；建议合入后至少等一秒再贴。评论会公开，请勿放入凭据。旧的加密归档批准不能用于未加密的 DMG。需要修正或撤回时删掉旧批准；修正后另发一条新批准，不编辑原评论。

   ```text
   SCEN-12 APPROVED
   commit <完整 main commit SHA>
   tree <完整 Git tree SHA>
   artifact unencrypted-dmg
   ```

3. **Release Manager** 在 `main` 选择候选 workflow，填写 `expected_sha`、`release_pr`（PR 编号）、`approval_comment`（评论链接 `#issuecomment-` 后的数字）。打包前和上传前均通过 GitHub 公共 API 核对实际合入记录、实时 `main` tip、未编辑的同一条 owner 批准及 checkout commit/tree。查不到证据或 API 限流时停止。`main` 已移动时重新核对候选，不重跑旧 SHA。
4. **Release Manager** 核对本次 Apple Silicon runner 的构建及安装冒烟，再记录 run URL、commit、tree、时间和 DMG 的 SHA-256。仅上传未加密 `.dmg`、`DMG.sha256` 和构建元数据，保留 7 天。下载解压后在产物目录运行 `shasum -a 256 -c DMG.sha256`，校验通过后归档至 18。不打 tag、不发 GitHub Release。
