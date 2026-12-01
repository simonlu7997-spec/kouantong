/**
 * pnpm contracts:check —— 契约自检：
 *  1) operationId / method+path 唯一，路径参数与 params Schema 一致；
 *  2) 错误码必须来自 §7.2 冻结表，且 §7.2 的每个码都被至少一条契约引用；
 *  3) 幂等策略与写方法匹配（除登录外写接口必须显式声明策略）；
 *  4) 成功包 / 错误包 Schema 可解析样例；
 *  5) OpenAPI 生成两次结果完全一致（确定性）。
 */
import {
  ERROR_CODE_LIST,
  errorEnvelopeSchema,
  KttError,
  successEnvelopeSchema,
  uuidSchema,
  type ErrorCode,
} from '../src/common/index.ts';
import { ENDPOINTS, type EndpointContract } from '../src/registry.ts';
import { z } from 'zod';
import { buildOpenApiDocument, serializeOpenApiDocument } from '../src/openapi.ts';

const failures: string[] = [];

function check(condition: boolean, message: string): void {
  if (!condition) failures.push(message);
}

function duplicateValues(values: string[]): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) duplicates.add(value);
    seen.add(value);
  }
  return [...duplicates];
}

const operationIds = ENDPOINTS.map((endpoint: EndpointContract) => endpoint.operationId);
const signatures = ENDPOINTS.map((endpoint) => endpoint.method + ' ' + endpoint.path);

check(ENDPOINTS.length >= 59, '契约数量应 >= 59，实际 ' + ENDPOINTS.length);
check(duplicateValues(operationIds).length === 0, 'operationId 重复：' + duplicateValues(operationIds).join(', '));
check(duplicateValues(signatures).length === 0, 'method+path 重复：' + duplicateValues(signatures).join(', '));

const usedCodes = new Set<ErrorCode>();
for (const endpoint of ENDPOINTS) {
  const templateParams = [...endpoint.path.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((match) => match[1] ?? '');
  const declared = endpoint.params
    ? Object.keys((endpoint.params as unknown as { shape: Record<string, unknown> }).shape)
    : [];
  for (const name of templateParams) {
    check(declared.includes(name), endpoint.operationId + ' 缺少路径参数 Schema：' + name);
  }
  for (const name of declared) {
    check(templateParams.includes(name), endpoint.operationId + ' 声明了未使用的路径参数：' + name);
  }
  for (const code of endpoint.errorCodes) {
    check(ERROR_CODE_LIST.includes(code), endpoint.operationId + ' 使用了未知错误码：' + code);
    usedCodes.add(code);
  }
  if (endpoint.method !== 'GET') {
    check(
      endpoint.idempotency !== 'none' || endpoint.operationId === 'staffLogin',
      endpoint.operationId + ' 写接口必须声明幂等策略',
    );
  }
}

for (const code of ERROR_CODE_LIST) {
  if (code === 'KTT_9000') continue;
  check(usedCodes.has(code), '错误码 ' + code + ' 未被任何契约引用');
}

const requestId = '00000000-0000-4000-8000-000000000000';
check(uuidSchema.safeParse(requestId).success, '样例 requestId 应为合法 UUID');
const successSample = { data: {}, meta: { requestId } };
check(successEnvelopeSchema(z.object({})).safeParse(successSample).success, '成功包样例解析失败');
const errorSample = { error: { code: 'KTT_1000', message: 'x', details: {}, requestId } };
check(errorEnvelopeSchema.safeParse(errorSample).success, '错误包样例解析失败');
check(new KttError('KTT_1003').httpStatus === 404, 'KttError 状态码映射错误');

const first = serializeOpenApiDocument();
const second = serializeOpenApiDocument();
check(first === second, 'OpenAPI 生成不确定（两次结果不同）');
const document = buildOpenApiDocument();
const pathCount = Object.keys(document.paths).length;
check(pathCount === new Set(ENDPOINTS.map((endpoint) => endpoint.path)).size, 'OpenAPI path 数量与契约不一致');
for (const [path, methods] of Object.entries(document.paths)) {
  for (const [method, operation] of Object.entries(methods)) {
    const op = operation as { responses?: Record<string, unknown> };
    check(Boolean(op.responses?.['200']), path + ' ' + method + ' 缺少 200 响应');
  }
}

if (failures.length > 0) {
  console.error('[contracts:check] 失败 ' + failures.length + ' 项：');
  for (const failure of failures) console.error('  - ' + failure);
  process.exitCode = 1;
} else {
  console.log(
    '[contracts:check] OK：契约 ' +
      ENDPOINTS.length +
      ' 条，OpenAPI path ' +
      pathCount +
      ' 个，错误码 ' +
      usedCodes.size +
      '/' +
      (ERROR_CODE_LIST.length - 1) +
      ' 覆盖',
  );
}
