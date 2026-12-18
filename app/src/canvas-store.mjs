import { access } from 'node:fs/promises';
import { UpdateComponentsMessageSchema } from '@a2ui/web_core/v0_9';
import { z } from 'zod';
import { dashboardId, version } from './catalog.mjs';
import { readLocalJson, writeLocalJson } from './local-json.mjs';

export const canvasLayout = z.enum(['standard', 'wide']);
export const dashboardQuery = z.object({
  title: z.string().trim().min(1).max(140),
  dimension: z.string().min(1),
  metric: z.string().min(1).optional(),
  filterColumn: z.string().min(1).optional(),
  aggregation: z.enum(['sum', 'avg']).optional(),
  granularity: z.enum(['day', 'week', 'month', 'quarter', 'year']).optional(),
  sort: z.enum(['label', 'value']).optional(),
  limit: z.number().int().min(1).max(100).optional(),
}).refine(query => query.filterColumn !== query.dimension, {
  message: '筛选列不能和分组列相同，请换一列或不加筛选。',
  path: ['filterColumn'],
});
export const dashboardSnapshot = z.object({
  query: dashboardQuery,
  source: z.object({ name: z.string(), path: z.string(), rowCount: z.number().int().nonnegative(), stamp: z.string().regex(/^[a-f0-9]{64}$/).optional() }),
  tree: UpdateComponentsMessageSchema.refine(message => (
    message.version === version && message.updateComponents.surfaceId === dashboardId
  )),
  dataModel: z.object({
    rows: z.array(z.object({ label: z.string(), value: z.number().finite() })),
    selection: z.string().nullable(),
    note: z.string().optional(),
  }),
  options: z.array(z.string()),
});
const documentSchema = dashboardSnapshot.extend({ format: z.literal(1), layout: canvasLayout });

export function createCanvasStore(path) {
  return {
    async exists() {
      try {
        await access(path);
        return true;
      } catch (failure) {
        if (failure.code === 'ENOENT') return false;
        throw failure;
      }
    },
    load: () => readLocalJson(path, documentSchema),
    save: document => writeLocalJson(path, document),
  };
}
