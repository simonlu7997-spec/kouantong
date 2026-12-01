/**
 * @ktt/adapters / deepseek / protocol —— DeepSeek Chat Completions 协议实现
 * （ARCH_SPEC §3 AI 编排：DeepSeek JSON 结构化输出；批量翻译使用 batch 调用）
 *
 * 只做纯函数式的请求组装与响应解析，便于契约测试逐条验证；
 * 真实网络调用在 real-translator 中经可注入 Transport 完成。
 */
import type { AppLocale } from '@ktt/domain-catalog';
import { DeepSeekProviderError } from './errors.ts';

export const LOCALE_NAMES: Record<AppLocale, string> = {
  'zh-CN': '简体中文',
  'ru-RU': '俄语（Russian）',
  'kk-KZ': '哈萨克语（Kazakh）',
};

export interface TranslationPromptItem {
  id: string;
  text: string;
  /** 与 text 同属一个商品的描述源文；有值时要求一并翻译。 */
  description?: string;
}

/**
 * 系统提示：要求严格 JSON、逐条对应、不得空值/合并/遗漏，
 * 并约束「按目标语言母语习惯成句、保留数字与规格、不得截断」。
 *
 * 背景：2026-10-31 那批演示商品是靠仓库外脚本直灌的，逐词直译
 * （如 kk «Керамика ыдыс жинағы» 缺形容词后缀、«Шина қысымын бақылау» 缺中心词），
 * 且描述整段被截断。这里的约束就是针对那两类缺陷。
 */
export function buildTranslationSystemPrompt(target: AppLocale): string {
  return [
    '你是跨境口岸（中国—哈萨克斯坦）商品目录的专业翻译，把简体中文商品标题与描述翻译为 ' + LOCALE_NAMES[target] + '。',
    '',
    '翻译准则：',
    '1. 以目标语言的母语表达成句，不得逐词直译。名词要补足中心词与词尾变化（例如哈萨克语形容词后缀 -лық/-лік、所属格与格助词），不要堆叠名词。',
    '2. 完整翻译，不得截断、省略或合并句子。源文有几句话，译文就要有几句话。',
    '3. 数字、型号、容量、尺寸、数量、单位（如 20000mAh、65W、Type-C、USB 3.0、10 只装）必须保留，并按目标语言惯用写法表达（如 мАч / Вт）。',
    '4. 专业词按行业惯用译法，不要生造：移动电源=внешний аккумулятор / қуат банкі；钢化玻璃膜=защитное стекло / экран қорғайтын шыны；雨刷=щётка стеклоочистителя / әйнек тазалағыш щетка；雨眉=жаңбыр қалқаны（不是遮阳 күнқағар）。',
    '5. 输入条目若带 description 字段，必须一并翻译并在输出中原样带回该字段；没有就不输出。',
    '',
    '输出格式（只输出 JSON，不要解释、不要 Markdown）：',
    '{"items":[{"id":"<原样返回的 id>","text":"<标题译文>","description":"<描述译文，仅当输入有 description>"}]}',
    '',
    '要求：items 必须与输入一一对应，id 原样返回，不得合并、拆分、遗漏或新增；text 必须非空；无法翻译时按发音音译，绝不返回空字符串。',
  ].join('\n');
}

export function buildTranslationUserPrompt(items: TranslationPromptItem[]): string {
  return '请翻译以下 ' + String(items.length) + ' 条商品标题与描述：\n' + JSON.stringify({ items });
}

export interface DeepSeekChatRequest {
  model: string;
  messages: Array<{ role: 'system' | 'user'; content: string }>;
  temperature: number;
  response_format: { type: 'json_object' };
  stream: false;
}

export function buildChatRequest(input: {
  model: string;
  target: AppLocale;
  items: TranslationPromptItem[];
}): DeepSeekChatRequest {
  return {
    model: input.model,
    messages: [
      { role: 'system', content: buildTranslationSystemPrompt(input.target) },
      { role: 'user', content: buildTranslationUserPrompt(input.items) },
    ],
    temperature: 0,
    response_format: { type: 'json_object' },
    stream: false,
  };
}

export function chatCompletionsUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '') + '/chat/completions';
}

export interface DeepSeekTranslationOutput {
  byId: Map<string, string>;
  /** 描述译文：仅包含输入带 description 且模型返回非空值的条目。 */
  descriptionById: Map<string, string>;
}

/**
 * 解析 Chat Completions 响应并校验批量完整性：
 * 任一条目缺失/空白即抛 DEEPSEEK_INVALID_OUTPUT（调用方须整批放弃，保留旧译文）。
 */
export function parseTranslationResponse(raw: string, expectedIds: string[]): DeepSeekTranslationOutput {
  let envelope: unknown;
  try {
    envelope = JSON.parse(raw);
  } catch (error) {
    throw new DeepSeekProviderError('DEEPSEEK_RESPONSE_ERROR', 'DeepSeek 响应不是合法 JSON', {
      reason: error instanceof Error ? error.message : String(error),
    });
  }
  const root = envelope as { choices?: Array<{ message?: { content?: unknown } }> };
  const content = root.choices?.[0]?.message?.content;
  if (typeof content !== 'string') {
    throw new DeepSeekProviderError('DEEPSEEK_RESPONSE_ERROR', 'DeepSeek 响应缺少 choices[0].message.content');
  }
  let payload: unknown;
  try {
    payload = JSON.parse(content);
  } catch (error) {
    throw new DeepSeekProviderError('DEEPSEEK_INVALID_OUTPUT', '结构化输出不是合法 JSON', {
      reason: error instanceof Error ? error.message : String(error),
    });
  }
  const itemsRaw = (payload as { items?: unknown }).items;
  if (!Array.isArray(itemsRaw)) {
    throw new DeepSeekProviderError('DEEPSEEK_INVALID_OUTPUT', '结构化输出缺少 items 数组');
  }
  const byId = new Map<string, string>();
  const descriptionById = new Map<string, string>();
  for (const entry of itemsRaw) {
    if (!entry || typeof entry !== 'object') continue;
    const node = entry as { id?: unknown; text?: unknown; description?: unknown };
    if (typeof node.id !== 'string') continue;
    if (typeof node.text === 'string' && node.text.trim() !== '') byId.set(node.id, node.text.trim());
    if (typeof node.description === 'string' && node.description.trim() !== '') {
      descriptionById.set(node.id, node.description.trim());
    }
  }
  const missing = expectedIds.filter((id) => !byId.has(id));
  if (missing.length > 0) {
    throw new DeepSeekProviderError('DEEPSEEK_INVALID_OUTPUT', '结构化输出不完整：缺少 ' + String(missing.length) + ' 项', {
      missing,
    });
  }
  return { byId, descriptionById };
}
