import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';

const column = z.string().regex(/^[\p{L}_][\p{L}\p{N}_ .-]{0,95}$/u);
const completed = z.enum(['updated-canvas', 'no-verified-result']);
export const canvasClarification = '已保存的 Canvas 与当前数据不兼容，未更改 Canvas。请确认要使用的列和汇总方式。';
export const summaryFields = {
  goal: ['continue-analysis'],
  completed: completed.options,
  todo: ['answer-request', 'clarify-request'],
};
export const summarySchema = z.strictObject({
  goal: z.literal('continue-analysis'), completed, todo: z.enum(summaryFields.todo),
});
const analysisKeySchema = z.string().regex(/^[a-f0-9]{64}$/);
const provenance = { workspaceId: z.string(), analysisKey: analysisKeySchema.optional() };
export const summaryDocument = summarySchema.extend(provenance);
export const turnFact = z.strictObject({ ...provenance, completed: z.literal('updated-canvas') });

// This key is local metadata only. A different dataset revision or query means
// previous facts are not proven relevant, even in the same workspace.
const queryKeys = ['dimension', 'metric', 'aggregation', 'granularity', 'sort', 'limit', 'filterColumn'];
export function canvasAnalysisKey(source, query) {
  if (!source?.stamp || !query) return undefined;
  return createHash('sha256').update(JSON.stringify([source.stamp, queryKeys.map(key => query[key])])).digest('hex');
}

// Match the CSV engine's numeric and date bucket requirements. Dimension and
// filter values must have a known scalar type that can be grouped/cast to text.
const numeric = /^(?:U?(?:TINYINT|SMALLINT|INTEGER|BIGINT|HUGEINT)|FLOAT|DOUBLE|DECIMAL\(\d+,\s*\d+\))$/;
const temporal = /^(?:DATE|TIMESTAMP(?:_S|_MS|_NS| WITH TIME ZONE)?)$/;
const otherScalar = /^(?:VARCHAR|BOOLEAN|UUID|TIME(?:_NS| WITH TIME ZONE)?|INTERVAL)$/;
const scalar = type => numeric.test(type) || temporal.test(type) || otherScalar.test(type);

function compatibleQuery(query, columns) {
  const types = new Map(columns.map(({ name, type }) => [name, type]));
  const kind = name => types.get(name) ?? '';
  return scalar(kind(query.dimension)) && (!query.granularity || temporal.test(kind(query.dimension))) &&
    (!query.metric || numeric.test(kind(query.metric))) && (!query.filterColumn || scalar(kind(query.filterColumn)));
}
const envelope = z.strictObject({
  version: z.literal(1),
  summary: summarySchema.optional(),
  turns: z.array(z.strictObject({ completed: z.literal('updated-canvas') })).min(1).max(2).optional(),
  canvas: z.strictObject({
    dimension: column, metric: column.optional(), filterColumn: column.optional(),
    aggregation: z.enum(['sum', 'avg']).optional(), granularity: z.enum(['day', 'week', 'month', 'quarter', 'year']).optional(),
    sort: z.enum(['label', 'value']).optional(), limit: z.number().int().min(1).max(100).optional(),
  }).refine(query => (!query.aggregation || query.metric) && query.filterColumn !== query.dimension).optional(),
});
const bytes = value => Buffer.byteLength(JSON.stringify(value), 'utf8');
const fits = value => bytes(value) <= 2048;

export function validateHandoff(input) {
  const parsed = envelope.parse(input);
  if (bytes(parsed) > 8192 || [parsed.summary, parsed.canvas, ...(parsed.turns ?? [])].some(item => item && !fits(item))) {
    throw new Error('交接材料超过限制。');
  }
  return parsed;
}

// The caller supplies only the active workspace's successful tool facts and current
// dataset schema. We never inspect arbitrary chat text or attach old data values.
export function buildHandoff({ workspaceId, analysisKey, columns = [], panel, turns = [], summary }) {
  const material = { version: 1 };
  if (panel?.query) {
    const query = Object.fromEntries(queryKeys.filter(key => panel.query[key] !== undefined).map(key => [key, panel.query[key]]));
    const parsed = envelope.shape.canvas.unwrap().safeParse(query);
    // Canvas is all-or-nothing: omitting a metric changes SUM/AVG to COUNT.
    if (parsed.success && compatibleQuery(parsed.data, columns) && fits(parsed.data)) material.canvas = parsed.data;
  }
  if (material.canvas && analysisKey) {
    const related = fact => fact?.workspaceId === workspaceId && fact.analysisKey === analysisKey;
    const facts = turns.filter(turn => related(turn) && turnFact.safeParse(turn).success)
      .slice(-2).map(({ completed }) => ({ completed }));
    if (facts.length) material.turns = facts;
    if (related(summary) && summaryDocument.safeParse(summary).success) {
      const { goal, completed, todo } = summary;
      const fields = { goal, completed, todo };
      if (fits(fields)) material.summary = fields;
    }
  }
  while (bytes(material) > 8192 && material.turns?.length) {
    material.turns.shift();
    if (!material.turns.length) delete material.turns;
  }
  return validateHandoff(material);
}

const hiddenKey = /(?:authorization|headers|api.?key|token|secret|password|credential|session.?id|thread.?id|request.?id|file.?path|^path$)/i;
function publicPayload(value, depth = 0) {
  if (depth > 20) return '[未显示]';
  if (Array.isArray(value)) return value.map(item => publicPayload(item, depth + 1));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !hiddenKey.test(key)).map(([key, entry]) => [key, publicPayload(entry, depth + 1)]));
  if (typeof value !== 'string') return value;
  if (/^\s*[{[]/.test(value)) {
    try { return JSON.stringify(publicPayload(JSON.parse(value), depth + 1)); } catch { /* Not a JSON value. */ }
  }
  return value.replace(/\bBearer\s+[^\s"']+|\b(?:sk-|ghp_|github_pat_)[\w-]+/gi, '[已遮盖]');
}

export function createEvidence(publish) {
  let observed;
  return {
    snapshot: () => observed,
    record(lease, kind, payload) {
      const requestId = randomUUID();
      const body = JSON.stringify(publicPayload(payload), null, 2);
      const request = { requestId, kind, body, status: null };
      const requests = observed?.turnId === lease.turnId ? observed.requests : [];
      observed = { ...lease, requests: [...requests, request] };
      publish(observed);
      return requestId;
    },
    response(lease, requestId, status) {
      if (observed?.turnId !== lease.turnId || observed.bindingEpoch !== lease.bindingEpoch ||
          !Number.isInteger(status) || status < 100 || status > 599) return;
      observed = { ...observed, requests: observed.requests.map(item => item.requestId === requestId && item.kind === 'provider'
        ? { ...item, status } : item) };
      publish(observed);
    },
  };
}
