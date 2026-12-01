/**
 * @ktt/contracts / openapi —— 由 Zod 契约生成 OpenAPI 3.1 文档（ARCH_SPEC §3 选型）
 * 输出经稳定键排序，保证 git diff --exit-code docs/openapi.json 可复现。
 */
import { z } from 'zod';
import {
  ERROR_CODE_LIST,
  ERROR_MESSAGES,
  errorEnvelopeSchema,
  httpStatusForErrorCode,
  successEnvelopeSchema,
  type ErrorCode,
} from './common/index.ts';
import { API_BASE_PATH, ENDPOINTS, isUnprefixedPath, type EndpointContract } from './registry.ts';

export const OPENAPI_VERSION = '3.1.0';

export interface OpenApiDocument {
  openapi: string;
  info: { title: string; version: string; description: string };
  servers: Array<{ url: string }>;
  tags: Array<{ name: string; description: string }>;
  paths: Record<string, Record<string, unknown>>;
  components: Record<string, unknown>;
}

const TAG_DESCRIPTIONS: Record<string, string> = {
  public: 'C 端与公共接口（匿名/访客）',
  sessions: '会话与身份',
  profile: '画像与同意',
  merchants: '商家目录',
  hotels: '住宿检索',
  conversation: '对话编排',
  voice: '语音能力',
  'hotel-orders': '住宿订单',
  shopping: '购物代搜',
  leads: '餐饮休闲线索',
  analytics: '埋点',
  orders: '订单聚合',
  payment: '支付与分账',
  merchant: '商家后台',
  admin: '运营后台',
  auth: '认证与会话令牌',
  offerings: '服务项与菜品',
  inventory: '房态维护',
  dispatch: '派单',
  dashboard: '看板',
  catalog: '商品池与同步',
  audit: '审计',
  webhooks: '外部回调',
  internal: '健康检查与指标',
};

export function jsonSchemaOf(schema: z.ZodType): Record<string, unknown> {
  // zod 4 原生 JSON Schema 输出；target=openapi-3.0 与既有 3.1 文档结构兼容。
  const result = z.toJSONSchema(schema, {
    target: 'openapi-3.0',
    io: 'input',
    unrepresentable: 'any',
  });
  return result as Record<string, unknown>;
}

function propertiesOf(schema: z.ZodTypeAny): { properties: Record<string, Record<string, unknown>>; required: string[] } {
  const json = jsonSchemaOf(schema);
  return {
    properties: (json.properties ?? {}) as Record<string, Record<string, unknown>>,
    required: (json.required as string[] | undefined) ?? [],
  };
}

function parametersOf(endpoint: EndpointContract): Array<Record<string, unknown>> {
  const parameters: Array<Record<string, unknown>> = [];
  if (endpoint.params) {
    const { properties } = propertiesOf(endpoint.params);
    for (const name of Object.keys(properties).sort()) {
      parameters.push({ name, in: 'path', required: true, schema: properties[name] });
    }
  }
  if (endpoint.query) {
    const { properties, required } = propertiesOf(endpoint.query);
    const requiredSet = new Set(required);
    for (const name of Object.keys(properties).sort()) {
      parameters.push({ name, in: 'query', required: requiredSet.has(name), schema: properties[name] });
    }
  }
  return parameters;
}

function responsesOf(endpoint: EndpointContract): Record<string, unknown> {
  const responses: Record<string, unknown> = {};
  responses['200'] = {
    description: '成功：统一成功包 { data, meta: { requestId } }',
    content: {
      'application/json': { schema: jsonSchemaOf(successEnvelopeSchema(endpoint.response)) },
    },
  };
  const statuses = new Map<number, ErrorCode[]>();
  for (const code of endpoint.errorCodes) {
    const status = httpStatusForErrorCode(code);
    const list = statuses.get(status) ?? [];
    list.push(code);
    statuses.set(status, list);
  }
  for (const status of [...statuses.keys()].sort((a, b) => a - b)) {
    const codes = (statuses.get(status) ?? []).slice().sort();
    responses[String(status)] = {
      description: codes.map((code) => code + ' ' + ERROR_MESSAGES[code]).join('；'),
      content: { 'application/json': { schema: jsonSchemaOf(errorEnvelopeSchema) } },
      'x-error-codes': codes,
    };
  }
  responses['500'] = {
    description: 'KTT_9000 ' + ERROR_MESSAGES.KTT_9000,
    content: { 'application/json': { schema: jsonSchemaOf(errorEnvelopeSchema) } },
    'x-error-codes': ['KTT_9000'],
  };
  return responses;
}

function operationOf(endpoint: EndpointContract): Record<string, unknown> {
  const operation: Record<string, unknown> = {
    operationId: endpoint.operationId,
    summary: endpoint.summary,
    tags: endpoint.tags.slice().sort(),
    'x-auth': endpoint.auth,
    'x-idempotency': endpoint.idempotency,
    responses: responsesOf(endpoint),
  };
  const parameters = parametersOf(endpoint);
  if (parameters.length > 0) operation.parameters = parameters;
  if (endpoint.body) {
    const contentType = endpoint.bodyContentType ?? 'application/json';
    operation.requestBody = {
      required: true,
      content: { [contentType]: { schema: jsonSchemaOf(endpoint.body) } },
    };
  }
  if (endpoint.notes) operation.description = endpoint.notes;
  return operation;
}

export function buildOpenApiDocument(): OpenApiDocument {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const endpoint of ENDPOINTS) {
    const fullPath = (isUnprefixedPath(endpoint.path) ? '' : API_BASE_PATH) + endpoint.path;
    const bucket = paths[fullPath] ?? {};
    bucket[endpoint.method.toLowerCase()] = operationOf(endpoint);
    paths[fullPath] = bucket;
  }
  const tagNames = [...new Set(ENDPOINTS.flatMap((endpoint) => endpoint.tags))].sort();
  return {
    openapi: OPENAPI_VERSION,
    info: {
      title: '口岸通 (Kouantong) API',
      version: '1.0.0',
      description:
        '由 packages/contracts 的 Zod Schema 生成。统一成功包 { data, meta: { requestId } }；' +
        '统一错误包 { error: { code, message, details, requestId } }；错误码见 x-error-codes。',
    },
    servers: [{ url: 'http://127.0.0.1:3100' }],
    tags: tagNames.map((name) => ({ name, description: TAG_DESCRIPTIONS[name] ?? name })),
    paths,
    components: {
      securitySchemes: {
        staffBearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
        visitorCookie: { type: 'apiKey', in: 'cookie', name: 'kt_vid' },
      },
    },
  };
}

/** 递归按键名排序后序列化，确保同一契约总是生成完全相同的字节。 */
export function stableStringify(value: unknown): string {
  return JSON.stringify(sortValue(value), null, 2) + '\n';
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      result[key] = sortValue(source[key]);
    }
    return result;
  }
  return value;
}

export function serializeOpenApiDocument(): string {
  return stableStringify(buildOpenApiDocument());
}

/** 契约表默认覆盖的错误码集合（不含全局 9000）。 */
export const DECLARED_ERROR_CODES: readonly ErrorCode[] = ERROR_CODE_LIST.filter(
  (code) => code !== 'KTT_9000',
);
