import Type from 'typebox';
import { csvToolError } from './csv-runtime.mjs';

// Scenix 的工具定义，与具体 runtime 无关：Pi 通过扩展注册，其他 CLI 通过本地 MCP 服务使用。
// execute 返回 { text, sample? }；失败时抛出带可读原因的 Error，由各 runtime 的封装转成工具错误。
export function createTools({ csv, render, dashboard, exportDashboard, sampleEnabled }) {
  // 同一轮里仪表盘已经显示后，不再允许 a2ui_render 重复展示同样的内容。轮次结束由 runtime 适配器通知。
  let dashboardShown = false;

  const tools = [
    {
      name: 'a2ui_render',
      label: '渲染界面',
      description: '批量发送 A2UI v0.9 界面消息。更改时更新原有 surface。',
      parameters: Type.Object({ messages: Type.Array(Type.Record(Type.String(), Type.Unknown())) }),
      execute: async ({ messages }) => {
        if (dashboardShown) throw new Error('仪表盘已经显示，请直接用文字回答，不要再用 a2ui_render 重复展示。');
        render(messages);
        return { text: '已更新界面。' };
      },
    },
    {
      name: 'csv_describe',
      label: '查看 CSV 结构',
      description: '返回本地 CSV 的列名、列类型、总行数和用户启用的少量样本。',
      parameters: Type.Object({}),
      execute: async () => {
        try {
          const profile = await csv.describe();
          if (!sampleEnabled()) return { text: JSON.stringify(profile) };
          return { text: JSON.stringify(profile), sample: { ...profile, sampleRows: await csv.sample() } };
        } catch (error) {
          throw csvToolError(error);
        }
      },
    },
    {
      name: 'csv_dashboard',
      label: '生成 CSV 图表',
      description: '在本地按 dimension 分组聚合。metric 是需要汇总的数值列，省略时统计行数。aggregation 默认 sum 求和，问平均时用 avg。filterColumn 是可选筛选列，只在用户要求筛选时设置。sort 为 value 时按数值从高到低取前 limit 个（默认 20），默认按名称排序最多显示 100 个。granularity 把日期列按日、周、月、季度或年汇总。',
      parameters: Type.Object({
        title: Type.String(),
        dimension: Type.String(),
        metric: Type.Optional(Type.String()),
        filterColumn: Type.Optional(Type.String()),
        aggregation: Type.Optional(Type.Union([Type.Literal('sum'), Type.Literal('avg')])),
        granularity: Type.Optional(Type.Union(['day', 'week', 'month', 'quarter', 'year'].map(unit => Type.Literal(unit)))),
        sort: Type.Optional(Type.Union([Type.Literal('label'), Type.Literal('value')])),
        limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
      }),
      execute: async query => {
        try {
          const groups = await dashboard(query);
          dashboardShown = true;
          return { text: `已显示仪表盘，共 ${groups} 个分组。` };
        } catch (error) {
          throw csvToolError(error);
        }
      },
    },
  ];

  if (exportDashboard) {
    tools.push({
      name: 'export_dashboard_csv',
      label: '导出仪表盘',
      description: '将当前仪表盘的聚合结果导出为项目内的新 CSV 文件。',
      parameters: Type.Object({}),
      serial: true,
      execute: async () => ({ text: `已导出 ${await exportDashboard()}。` }),
    });
  }

  return { tools, endTurn: () => { dashboardShown = false; } };
}
