/**
 * @ktt/adapters / deepseek / intent-protocol —— 意图分类提示词与响应解析（ARCH_SPEC §3 AI 编排 / §4.4）。
 *
 * 与批量翻译一致：只输出 JSON 对象，禁止解释/Markdown；解析失败抛 DEEPSEEK_INVALID_OUTPUT，
 * 由编排层降级（关键词规则），绝不把非法输出当意图结果使用。
 */
import type { AppLocale, Intent } from '@ktt/domain-conversation';
import { OPTIONAL_SLOTS, REQUIRED_SLOTS } from '@ktt/domain-conversation';
import { DeepSeekProviderError } from './errors.ts';

const LOCALE_NAMES: Record<AppLocale, string> = {
  'zh-CN': '简体中文',
  'ru-RU': '俄语（Russian）',
  'kk-KZ': '哈萨克语（Kazakh）',
};

/** 规范槽位表：只列出本次允许意图的必填/可选槽位（唯一事实来源 = domain/slots.ts）。 */
function slotTableLines(allowedIntents: readonly Intent[]): string[] {
  const lines = ['规范槽位表（slots 的键只能取自下表，不得自造槽位名）：'];
  for (const intent of allowedIntents) {
    lines.push(
      '  ' +
        intent +
        '：必填 [' +
        REQUIRED_SLOTS[intent].join(', ') +
        ']；可选 [' +
        OPTIONAL_SLOTS[intent].join(', ') +
        ']',
    );
  }
  return lines;
}

export function buildIntentSystemPrompt(allowedIntents: readonly Intent[]): string {
  return [
    '你是跨境口岸服务（住宿/餐饮休闲/商品代搜等）的意图理解模块。',
    '只输出一个 JSON 对象，不要输出任何解释、Markdown 或代码块。',
    'JSON 字段固定为：',
    '  intent: 必须严格取自白名单 ' + JSON.stringify(allowedIntents) + '；',
    '  confidence: 0 到 1 的小数，表示你对意图判断的把握；',
    '  slots: 对象，只放你从用户话里明确得到的事实（不要编造）；键必须取自下面的规范槽位表；',
    ...slotTableLines(allowedIntents),
    '槽位值必须是标量（字符串 / 数字 / 布尔）。同一槽位有多个值时合并成一个字符串，用「、」分隔，例如 specifications: "透明、防摔"；',
    '金额类槽位 budgetMaxFen / priceMaxFen 用「分」的整数（100 元 → 10000）；计数类槽位 quantity / roomCount / guestCount 用整数；日期类槽位用 YYYY-MM-DD；',
    '  missingRequiredSlots: 字符串数组，用规范槽位名列出该意图仍缺少的必填槽位；',
    '  safety: "ok" | "unsupported" | "sensitive"（涉及证件/银行卡/验证码等敏感信息用 sensitive）。',
    '意图补充（ARCH_SPEC v1.0.16 / Task 33）：',
    '  social：仅限问候、致谢、告别、寒暄，不含任何业务请求；',
    '  capability_help：用户在问「你能做什么 / 有什么推荐 / 怎么用」；',
    '  unsupported_topic：业务范围外的话题（天气、新闻、汇率、政治等）；',
    '  refine_choices：用户对「上一轮已展示候选」提出 更便宜 / 更近 / 换一家 / 再看看；必须同时输出 refinement。',
    '    但若用户提出的是新的业务类别或新的领域（例如从餐厅转到洗脚、足疗、宾馆、代搜商品），必须输出对应的新意图，绝不能判为 refine_choices。',
    '  act: 可选，只能取 clarify | search | compare | refine | confirm | handoff | recover | refuse 之一；',
    '    clarify=还缺信息要问；search=去检索候选；compare=用户要求比较候选；refine=在已有候选内重筛；',
    '    confirm=确认或查询状态；handoff=交给业务页面；recover=无法继续时给恢复建议；refuse=超出业务范围。',
    '  proposals: 可选数组，最多 5 条建议值；元素结构 {"slot":"规范槽位名","value":"标量","basis":"product_default|current_time|explicit_memory","requiresConfirmation":true}；',
    '    只允许建议：住宿 roomCount=1、叫车 passengers=1、购物 quantity=1、以及当前时间作为展示建议；',
    '    禁止建议 checkIn/checkOut/origin/destination/orderNo/contactPhone/尺码/型号/预算/行李规格；',
    '    用户已经明确说过的值绝不能出现在 proposals 里；每条建议都会先向用户确认，未确认前不会写入任何结果。',
    '  decisionCode: 必须从下面固定枚举中选一个，不得自造，也不得输出自由文本理由；',
    '    READY_TO_SEARCH / MISSING_REQUIRED_ORIGIN / MISSING_REQUIRED_DESTINATION / MISSING_REQUIRED_STAY_DATE /',
    '    MISSING_REQUIRED_SLOT / LOW_CONFIDENCE_DOMAIN / CONFLICTING_SLOT_VALUE / REFINE_EXISTING_CANDIDATES /',
    '    READY_FOR_HANDOFF / UNSUPPORTED_CAPABILITY / SENSITIVE_INPUT；',
    '    必须与 act 语义一致：clarify 只能配 MISSING_* / LOW_CONFIDENCE_DOMAIN / CONFLICTING_SLOT_VALUE；',
    '    search/compare/confirm 配 READY_TO_SEARCH；refine 配 REFINE_EXISTING_CANDIDATES；handoff 配 READY_FOR_HANDOFF；',
    '    refuse 配 UNSUPPORTED_CAPABILITY 或 SENSITIVE_INPUT。',
    '  refinement: 仅 refine_choices 使用，严格结构 {"operation":"filter|rerank|exclude_shown","priceDirection":"lower"|null,"distanceDirection":"nearer"|null,"excludeChoiceIds":["候选id"]}；',
    '    excludeChoiceIds 只能取「候选快照」里出现的 id；没有方向时用 null；不得编造 id。',
    '  phrases: 可选对象，用同一次调用顺带生成面向用户的话术候选（不要另开一次调用）；键固定为：',
    '    clarify: 对象，键为仍缺少的必填槽位名，值为该槽位的澄清问句；',
    '    no_result: 字符串，无符合条件候选时的说明；',
    '    choices: 字符串，有候选时的引导语，候选数量只能用占位符 {count} 表示；',
    '    confirmation: 字符串，用户确认前的引导语；',
    '    social: 字符串，问候/致谢/寒暄的简短回应（禁止任何占位符）；',
    '    guidance: 字符串，能力引导或业务外说明，只能用占位符 {supportedScopes} 表示支持范围（不得自己写范围清单）。',
    '话术硬性要求：语言必须与「用户语言」完全一致（仅 zh-CN / ru-RU / kk-KZ）；每条最多 3 句、最多 360 个字符；',
    '禁止出现任何数字，禁止价格、库存、可订性、订单状态、支付金额、电话/联系方式等业务事实；',
    '这些事实由系统工具与数据库提供并在最终回复中注入，你只能写占位符（如 {count}）。',
    '无法遵守时不要输出 phrases 字段。',
    '禁止输出数字价格、库存、订单状态等业务事实；这些由系统工具决定。',
  ].join('\n');
}

export interface IntentPromptInput {
  locale: AppLocale;
  text: string;
  allowedIntents: readonly Intent[];
  context?: {
    recentTurns?: Array<{ role: 'user' | 'assistant'; text: string }>;
    slotValues?: Record<string, unknown>;
    /** Task 33：最近一次成功 choices 的候选快照（id + 非敏感派生键），供 refine_choices 使用。 */
    choiceSnapshot?: {
      businessIntent: string;
      candidateIds: string[];
      shownIds: string[];
      excludedIds: string[];
      entries: Array<{
        id: string;
        orderIndex: number;
        priceFen: number | null;
        distanceMeters: number | null;
      }>;
    } | null;
  };
}

export function buildIntentUserPrompt(input: IntentPromptInput): string {
  return [
    '用户语言：' + LOCALE_NAMES[input.locale],
    input.context?.recentTurns && input.context.recentTurns.length > 0
      ? '最近对话：' + JSON.stringify(input.context.recentTurns.slice(-4))
      : '最近对话：[]',
    input.context?.slotValues
      ? '已知槽位：' + JSON.stringify(input.context.slotValues)
      : '已知槽位：{}',
    input.context?.choiceSnapshot
      ? '候选快照（只用于 refine_choices；id 与派生键，不是用户可见事实）：' +
        JSON.stringify(input.context.choiceSnapshot)
      : '候选快照：无',
    '用户这句话：' + input.text,
  ].join('\n');
}

export interface DeepSeekIntentChatRequest {
  model: string;
  messages: Array<{ role: 'system' | 'user'; content: string }>;
  temperature: number;
  response_format: { type: 'json_object' };
  stream: false;
}

export function buildIntentChatRequest(
  input: IntentPromptInput & { model: string },
): DeepSeekIntentChatRequest {
  return {
    model: input.model,
    messages: [
      { role: 'system', content: buildIntentSystemPrompt(input.allowedIntents) },
      { role: 'user', content: buildIntentUserPrompt(input) },
    ],
    temperature: 0,
    response_format: { type: 'json_object' },
    stream: false,
  };
}

export function intentChatCompletionsUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '') + '/chat/completions';
}

/**
 * 解析 Chat Completions 响应并返回内层结构化对象（unknown）。
 * 内层对象随后由 @ktt/domain-conversation 的严格 Schema 校验，非法即降级。
 */
export function parseIntentEnvelope(raw: string): unknown {
  let envelope: unknown;
  try {
    envelope = JSON.parse(raw);
  } catch (error) {
    throw new DeepSeekProviderError('DEEPSEEK_RESPONSE_ERROR', 'DeepSeek 响应不是合法 JSON', {
      reason: error instanceof Error ? error.message : String(error),
    });
  }
  const content = (envelope as { choices?: Array<{ message?: { content?: unknown } }> })
    .choices?.[0]?.message?.content;
  if (typeof content !== 'string') {
    throw new DeepSeekProviderError(
      'DEEPSEEK_RESPONSE_ERROR',
      'DeepSeek 响应缺少 choices[0].message.content',
    );
  }
  try {
    return JSON.parse(content) as unknown;
  } catch (error) {
    throw new DeepSeekProviderError('DEEPSEEK_INVALID_OUTPUT', '结构化输出不是合法 JSON', {
      reason: error instanceof Error ? error.message : String(error),
    });
  }
}
