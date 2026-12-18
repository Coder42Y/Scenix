# Scenix Hero 基准

[run.mjs](run.mjs) 无头运行 [cases.json](cases.json) 中的 CSV 和 Excel 用例，调用选定的模型生成仪表盘查询，并把结果写成 JSON。[report.mjs](report.mjs) 读取已有 JSON，重绘图表并生成前后对比报告。

## 运行一个用例

在仓库根目录开始。需要 Node.js、npm、PATH 中的 `uv` 和本机已获准使用的 Pi 登录。以下命令使用仓库自带的 `tips.csv`，会向真实模型发送请求。默认 Pi 路径要求未设置 `SCENIX_RUNTIME`、`SCENIX_PROVIDER` 和 `SCENIX_MODEL`。

```sh
cd app
npm ci
node bench/run.mjs tips-day-tip
```

脚本逐条打印 `PASS` 或 `FAIL`，并显示 JSON 输出路径。只检查脚本语法时，在 `app/` 内运行 `node --check bench/run.mjs && node --check bench/report.mjs`，这条命令只解析源码。

| 运行参数 | 行为 |
| --- | --- |
| `[caseId ...]` | 使用 `cases.json` 中的 ID，可传多个，按文件中的顺序执行。省略 ID 会运行全部用例。未知 ID 不会被选中。 |
| `SCENIX_RUNTIME` | 未设置时使用 Pi。脚本也接线了 `claude-code` 和 `codex`，这两条路径通过本地 MCP 服务使用基准工具。 |
| `SCENIX_PROVIDER`、`SCENIX_MODEL` | Pi 默认使用 `openai-codex/gpt-6.2-sol`。覆盖默认值时须同时设置两项。CLI 路径只使用 `SCENIX_MODEL`，省略时由 CLI 选择模型。 |
| `SCENIX_CLAUDE_PATH`、`SCENIX_CODEX_PATH` | 指向对应的本机 CLI 可执行文件。CLI 路径需要该 CLI 已具备获准使用的模型访问权限。 |

默认 Pi 结果写入 `app/bench/results/<timestamp>.json`。显式指定 Pi 模型时写入 `results/<provider>-<model>/`，CLI 路径写入 `results/<runtime>-<model-or-default>/`。这些子目录都在 `app/bench/` 下。

## 生成和解读报告

在 `app/` 内，安装 npm 依赖后运行以下命令。两组输入必须是 `app/bench/results/` 顶层已有的 JSON。例中的日期是脚本省略参数时使用的历史前缀。对于子目录中的结果，先把要比较的 JSON 复制到顶层，并确保文件名前缀能区分两组。

```sh
node bench/report.mjs 2026-12-03 2026-12-04
```

参数依次为 `[beforePrefix] [afterPrefix]`。脚本按文件名排序合并同组结果，同一用例以最后一份为准。两组都须包含脚本固定展示的五个用例（`taxis-zone-tip`、`riots-neighborhood`、`titanic-alive-class`、`flights-year`、`weather-month-rain`），单条用例的结果不足以生成对比报告。命令用已有聚合数据重绘图表，写入 `docs/bench/design.src.html`，无需调用模型。

- **静态输入与历史文案。** `cases.json` 和 `datasets/` 提供输入与预期。仓库中的[历史报告](../../docs/bench/design.html)对应当时的运行。生成器中的日期、模型、用例总数和案例点评等历史文案是写死的，换前缀时仍会沿用。
- **实跑数字。** `run.mjs` 的通过数来自本轮 JSON。它检查最后一条仪表盘查询是否符合 `expect`、聚合是否非空，以及运行是否报错。`report.mjs` 的「可用」统计还排除静默截断、筛选列等于分组列、筛选选项达上限的图。「诚实拒绝」是独立计数，要求用例有 `known` 标记，且模型给出了文本回答、未生成查询、运行未报错。用本轮 JSON 及其合并后的用例数解读这些数字，结论仅适用于对应的模型、配置和用例。

## 输入与结果边界

只使用仓库自带的数据，或已获准发送给所选模型服务的公开或合成数据与提示词。导入和聚合在本地 DuckDB 完成。基准固定启用样本，模型调用 `csv_describe` 时可收到列名、类型、总行数和最多三行样本。命令行参数没有样本开关。

结果 JSON 可包含查询、聚合行、筛选选项、组件树、模型回答和错误。终端摘要和生成的 HTML 也可能呈现其中的内容。共享报告或日志前检查这些内容，凭据留在各运行环境已有的认证配置中。
