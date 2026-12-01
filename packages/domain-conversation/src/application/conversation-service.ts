/**
 * @ktt/domain-conversation / application / conversation-service —— AI 对话编排（ARCH_SPEC Task 18 / §4.4）。
 *
 * 职责边界（§4.3 规则 6）：AI 只产出结构化意图/槽位；订单、库存、支付等动作由白名单确定性工具执行。
 *
 * 状态机（§4.4）：
 *   listening → classifying → clarifying | selecting | human_fallback
 *   selecting → awaiting_choice → fulfilling → completed | recoverable_error
 *   clarifying 连续 2 次失败 → human_fallback
 *
 * 降级链路（§8 / §10.9）：模型不可用或输出非法 → 关键词规则 → 快捷短语，绝不整体报错。
 */
import { KttError, redactSensitiveText, type Handoff, type Need } from '@ktt/contracts';
import { mapIntentToNeed } from '../domain/need-mapping.ts';
import type { GroundedComposerPort } from '../ports/index.ts';
import { buildGroundedComparisons, buildGroundedFacts } from '../domain/grounded-facts.ts';
import { validateGroundedComposeResult } from '../domain/grounded-compose.ts';
import { shouldComposeForCandidates, stableShadowSample } from '../domain/composer-policy.ts';
import {
  deriveAct,
  deriveDecisionCode,
  detectSlotConflicts,
  isActAllowedForIntent,
  isDecisionCodeAllowedForAct,
  deriveDialogueState,
  resolvePendingConflict,
  resolvePendingProposal,
  type DecisionCode,
  type DialogueState,
  type ShadowDecisionRecord,
  type TurnAct,
} from '../domain/turn-decision.ts';
import { isNegative, pickClarificationPair, selectNextClarification } from '../domain/slot-policy.ts';
import { extractCountSlots } from '../domain/slot-extraction.ts';
import {
  CLASSIFY_CONFIDENCE_THRESHOLD,
  INTENT_WHITELIST,
  MAX_CHOICES as MAX_CHOICE_COUNT,
  MAX_CLARIFICATION_TURNS,
  NON_BUSINESS_INTENTS,
  SUPPORTED_SCOPES,
  isWriteEligibleIntent,
  isWhitelistedIntent,
  type Intent,
  type RefinementInstruction,
  type SlotProposal,
} from '../domain/intents.ts';
import { parseIntentResult } from '../domain/intent-schema.ts';
import { areaDisplayName, resolveAreaCode } from '../domain/areas.ts';
import type { SemanticClassification } from '../domain/semantic-router.ts';
import { isLeisureKindCode } from '../domain/leisure-kinds.ts';
import {
  buildMerchantSearchShadowRecord,
  shouldEmitMerchantSearchShadow,
} from '../domain/merchant-search-shadow.ts';
import type { MerchantSearchShadowRecord } from '../domain/merchant-search-shadow.ts';
import {
  clarificationOptions,
  clarifyingQuestion,
  combinedClarifyingQuestion,
  conflictConfirmationQuestion,
  knownSlots,
  mergeSlots,
  proposalSuffix,
  missingRequiredSlots,
  normalizeSlots,
} from '../domain/slots.ts';
import {
  emptyPhrases,
  renderPhrase,
  validatePhraseText,
  type PhraseCandidates,
} from '../domain/phrases.ts';
import {
  detectRefinementInstruction,
  extractRuleSlots,
  ruleClassify,
  shortcutsFor,
  type Shortcut,
} from '../domain/fallback.ts';
import {
  applyKeywordEligibility,
  applyPricePreference,
  applyRefinement,
  buildChoiceSnapshot,
  deterministicRank,
  isRefinementSubset,
  presentChoices,
  readChoiceSnapshot,
  type ChoiceSnapshot,
} from '../domain/present.ts';
import {
  DEFAULT_OPERATOR_CONTACT_WINDOW_MINUTES,
  shoppingConfirmationFromPayload,
} from '../domain/confirmation.ts';
import { renderShoppingConfirmation } from './confirmation-text.ts';
import type { ConversationToolRegistry } from './tool-registry.ts';
import type { ConversationMemoryService } from './memory-service.ts';
import { buildMemoryPromptSection } from './memory-injection.ts';
import type {
  AppLocale,
  ChoiceCandidate,
  ChoiceReason,
  ClassifierInput,
  ClockPort,
  ConversationMemoryPort,
  ConversationMessageRepositoryPort,
  ConversationProfilePort,
  ConversationRecord,
  ConversationRepositoryPort,
  ConversationState,
  FallbackMode,
  IdGeneratorPort,
  IntentClassifierPort,
  IntentEventRepositoryPort,
  IntentOutcome,
  MemoryContext,
} from '../ports/index.ts';

/** ASR 转写置信度低于该阈值时，先展示转写供确认（§8：<85% 隐藏自动提交）。 */
export const ASR_CONFIRM_THRESHOLD = 0.85;

export interface ConversationServiceDeps {
  classifier: IntentClassifierPort;
  tools: ConversationToolRegistry;
  conversations: ConversationRepositoryPort;
  messages: ConversationMessageRepositoryPort;
  intentEvents: IntentEventRepositoryPort;
  clock: ClockPort;
  ids: IdGeneratorPort;
  memory?: ConversationMemoryService;
  profile?: ConversationProfilePort;
  /**
   * 任务 28：同意门控的 L0/L1/L2 记忆 Port（装配后启用价格带软排序与白名单注入）。
   * 未装配时保持既有 ConversationProfilePort + deterministicRank 行为。
   */
  memoryPort?: ConversationMemoryPort;
  classifierModelName?: string;
  /** Task 35：语义检索路由（品类判定）。未装配时退化为纯店名路径。 */
  semanticClassifier?: (term: string, locale: AppLocale) => Promise<SemanticClassification>;
  /** 代搜确认文案的「预计联系时间」（分钟）；缺省 DEFAULT_OPERATOR_CONTACT_WINDOW_MINUTES。 */
  contactWindowMinutes?: number;
  /** 智能层 v1 §6：有据表达层；未装配或 off 时不产生任何调用。 */
  composer?: GroundedComposerPort | null;
  composerMode?: 'off' | 'shadow' | 'on';
  /** shadow 采样千分比（默认 0，按 conversationId 稳定哈希）。 */
  shadowSamplePermille?: number;
  /** 智能层 v1 §7：有限策略（TurnDecision）。off 时保持现网行为。 */
  policyMode?: 'off' | 'shadow' | 'on';
  /**
   * Phase 1：商户语义检索开关。on 时把 query 升级为受控语义（品类/项目/房型/属性），
   * off / shadow 时完全保持旧行为（shadow 的差异记录在 Phase 4 接入）。
   */
  semanticSearchMode?: 'off' | 'shadow' | 'on';
  /**
   * Phase 4 灰度：返回当前生效的千分比（0..1000，按会话稳定哈希分桶）。
   * 缺省 1000（全部走新链路）。仅在 semanticSearchMode='on' 时参与分桶。
   */
  semanticSearchPermille?: () => number;
  /**
   * Phase 4 shadow：只记录新旧路由的脱敏差异，不改变任何用户可见结果。
   * 记录失败不得影响主流程；未提供时不产生任何开销。
   */
  onShadowMerchantSearch?: (record: MerchantSearchShadowRecord) => void;
  /**
   * §7.6 shadow：只记录脱敏决策，不改变任何用户可见结果。
   * 未装配时不产生任何开销。
   */
  onShadowDecision?: (record: ShadowDecisionRecord) => void;
}

export interface StartConversationCommand {
  visitorId: string;
  channel: 'h5' | 'alipay_mini' | 'admin_assist';
  locale: AppLocale;
}

export interface ConversationTurnCommand {
  conversationId: string;
  visitorId: string;
  clientMessageId: string;
  locale: AppLocale;
  text?: string;
  audioAssetId?: string;
  asrConfidence?: number;
  selectedChoiceId?: string;
}

export interface AssistantChoiceView {
  id: string;
  kind: string;
  title: string;
  subtitle: string;
  payload: Record<string, unknown>;
}

export interface AssistantMessageView {
  role: 'assistant';
  locale: AppLocale;
  text: string;
  structured: Record<string, unknown>;
}

export interface ShortcutView {
  intent: Intent;
  label: string;
}

export interface ConversationTurnResult {
  conversationId: string;
  /**
   * AI-Native Need 草稿（intent + slots → Need）。
   * 只有业务意图才会生成；对话层到此为止，绝不建单/hold/广播。
   */
  need: Need | null;
  /** 非敏感预填交接（页面只预填，不自动提交）；澄清阶段为 null。 */
  handoff: Handoff | null;
  state: ConversationState;
  message: AssistantMessageView;
  intent: Intent | null;
  confidence: number;
  slots: Record<string, string | number | boolean | null>;
  missingSlots: string[];
  choices: AssistantChoiceView[];
  choiceReason: ChoiceReason;
  fallback: {
    mode: FallbackMode;
    code: string | null;
    reason: string | null;
    shortcuts: ShortcutView[];
  };
  degraded: boolean;
  toolName: string | null;
  requiresTranscriptConfirmation: boolean;
}

const TEXTS: Record<AppLocale, Record<string, (count: number) => string>> = {
  'zh-CN': {
    choices: (count) => '为您找到 ' + String(count) + ' 个符合条件的候选，请选择其中一个。',
    insufficient: (count) => '当前仅找到 ' + String(count) + ' 个符合条件的候选，请选择其中一个。',
    noResult: () => '暂时没有符合条件的候选，换个条件再试试。',
    shortcuts: () => '我还不太确定您的需求，请选择下面的快捷方式，或转人工客服。',
    human: () => '已为您转人工客服，请稍候。',
    sensitive: () => '请不要发送证件号、银行卡或验证码等敏感信息。为保护您的账户安全，已为您转接人工客服。',
    social: () => '您好，我在。您可以告诉我想找住宿、餐饮、休闲、代搜商品，或查询订单进度。',
    guidance: () =>
      '请告诉我您想办理的具体事项。我可以帮您：{supportedScopes}。您也可以直接点下面的快捷方式。',
    refineClarify: () => '请告诉我是想在刚才的候选里按价格更低、距离更近，还是换掉已看过的？',
    refineExhausted: () => '刚才的候选里没有更符合这个条件的结果了。要放宽条件重新查找吗？',
    confirmTranscript: () => '我听到的是：',
    rideRequested: () => '已发布叫车需求：{title}，12 分钟内有效，资质车辆会主动联系您。',
    rideConfirmOnMap: () => '已理解：从 {origin} 到 {destination}。请在地图上确认上下车点后再发布。',
    rideCancelled: () => '已取消叫车单：{title}。',
    rideStatus: () => '当前叫车单：{title}（状态：{status}）。',
    orderGuidance: () => '请打开「我的」→「我的订单」查看最新进度；需要人工协助也可以直接说「转人工」。',
    translateGuidance: () => '翻译请到「翻译」页输入原文；对话里不保存你发送的原文。',
    callGuidance: () => '请到商家详情页点击「打电话」。我不会替你拨号，也不会保存你的号码。',
    cancelRideGuidance: () => '请到「叫车」页取消当前叫车单。对话里不会替你执行取消这类写操作。',
  },
  'ru-RU': {
    choices: (count) => 'Найдено ' + String(count) + ' подходящих варианта, выберите один.',
    insufficient: (count) =>
      'Найдено всего ' + String(count) + ' подходящих варианта, выберите один.',
    noResult: () => 'Подходящих вариантов нет. Попробуйте изменить условия.',
    shortcuts: () => 'Не совсем понял запрос. Выберите подсказку ниже или обратитесь к оператору.',
    human: () => 'Передаю оператору, пожалуйста, подождите.',
    sensitive: () => 'Не отправляйте номер документа, банковской карты или код подтверждения. Для безопасности передаю вас оператору.',
    social: () => 'Здравствуйте, я на связи. Скажите, что нужно: жильё, рестораны и досуг, поиск товара или статус заказа.',
    guidance: () =>
      'Уточните, пожалуйста, что вы хотите сделать. Я могу помочь: {supportedScopes}. Можно также выбрать подсказку ниже.',
    refineClarify: () => 'Уточните: показать варианты дешевле, ближе или заменить уже показанные?',
    refineExhausted: () => 'Среди показанных вариантов больше нет подходящих. Расширить условия поиска?',
    confirmTranscript: () => 'Я услышал:',
    rideRequested: () => 'Заявка на поездку создана: {title}. Действует 12 минут, проверенные водители свяжутся с вами.',
    rideConfirmOnMap: () => 'Понял: из {origin} в {destination}. Подтвердите точки на карте и отправьте заявку.',
    rideCancelled: () => 'Заявка на поездку отменена: {title}.',
    rideStatus: () => 'Текущая заявка: {title} (статус: {status}).',
    orderGuidance: () => 'Откройте «Профиль» → «Мои заказы», чтобы увидеть статус. Если нужна помощь — напишите «оператор».',
    translateGuidance: () => 'Перевод доступен на странице «Перевод»: введите текст там. В чате исходный текст не сохраняется.',
    callGuidance: () => 'Позвонить можно со страницы продавца, нажав «Позвонить». Я не звоню за вас и не сохраняю номер.',
    cancelRideGuidance: () => 'Отменить заявку можно на странице «Такси». В чате такие операции не выполняются.',
  },
  'kk-KZ': {
    choices: (count) => String(count) + ' сәйкес нұсқа табылды, біреуін таңдаңыз.',
    insufficient: (count) => 'Тек ' + String(count) + ' сәйкес нұсқа табылды, біреуін таңдаңыз.',
    noResult: () => 'Сәйкес нұсқа жоқ. Шартты өзгертіп көріңіз.',
    shortcuts: () => 'Сұранысты түсінбедім. Төмендегі таңдауды таңдаңыз немесе операторға жазыңыз.',
    human: () => 'Операторға қосып жатырмыз, сәл күте тұрыңыз.',
    sensitive: () => 'Жеке куәлік нөмірін, банк картасын немесе растау кодын жібермеңіз. Қауіпсіздік үшін операторға қосамыз.',
    social: () => 'Сәлеметсіз бе, мен осындамын. Тұрғын үй, мейрамхана мен демалыс, тауар іздеу немесе тапсырыс күйін айтыңыз.',
    guidance: () =>
      'Нақты нені жасағыңыз келетінін айтыңыз. Мен мынаған көмектесемін: {supportedScopes}. Төмендегі таңдауды да қолдануға болады.',
    refineClarify: () => 'Анықтаңыз: алдыңғы нұсқалардан арзанырақ, жақынырақ көрсету керек пе, әлде көргендерді ауыстыру керек пе?',
    refineExhausted: () => 'Көрсетілген нұсқалар арасында бұл шартқа сай нәтиже қалмады. Іздеу шартын кеңейтейік пе?',
    confirmTranscript: () => 'Мен естігенім:',
    rideRequested: () => 'Сапар сұранысы жарияланды: {title}. 12 минут жарамды, тексерілген жүргізушілер хабарласады.',
    rideConfirmOnMap: () => 'Түсіндім: {origin} — {destination}. Нүктелерді картада растап, сұранысты жіберіңіз.',
    rideCancelled: () => 'Сапар сұранысы жойылды: {title}.',
    rideStatus: () => 'Ағымдағы сапар сұранысы: {title} (күйі: {status}).',
    orderGuidance: () => '«Менің» → «Тапсырыстарым» бөлімінен соңғы күйді қараңыз. Көмек керек болса «оператор» деп жазыңыз.',
    translateGuidance: () => 'Аударма «Аударма» бетінде орындалады: мәтінді сонда енгізіңіз. Чатта түпнұсқа мәтін сақталмайды.',
    callGuidance: () => 'Сатушы бетінен «Қоңырау шалу» түймесін басыңыз. Мен сіздің орныңызға қоңырау шалмаймын және нөмірді сақтамаймын.',
    cancelRideGuidance: () => 'Ағымдағы сапар сұранысын «Такси» бетінен жоюға болады. Чатта мұндай жазу әрекеттері орындалмайды.',
  },
};

/** 叫车单状态的三语展示名：绝不把 open/contacted 这类内部枚举直接抛给用户。 */
const RIDE_STATUS_LABELS: Record<AppLocale, Record<string, string>> = {
  'zh-CN': {
    open: '待司机联系',
    contacted: '司机已联系',
    closed: '已完成',
    cancelled: '已取消',
    expired: '已过期',
  },
  'ru-RU': {
    open: 'ожидает водителя',
    contacted: 'водитель связался',
    closed: 'завершено',
    cancelled: 'отменено',
    expired: 'истекло',
  },
  'kk-KZ': {
    open: 'жүргізуші күтілуде',
    contacted: 'жүргізуші хабарласты',
    closed: 'аяқталды',
    cancelled: 'бас тартылды',
    expired: 'мерзімі бітті',
  },
};

/**
 * 非检索类意图：查订单 / 翻译 / 打电话 / 取消叫车。
 * 它们不该去搜候选，也绝不执行写操作，只给确定性的下一步指引。
 */
const NON_SEARCH_GUIDANCE: Partial<Record<Intent, string>> = {
  track_order: 'orderGuidance',
  translate_short_text: 'translateGuidance',
  call_merchant: 'callGuidance',
  cancel_ride: 'cancelRideGuidance',
};

/** 模型话术的语言脚本必须与 locale 一致（实测俄语会话出现过中文兜底句）。 */
function matchesLocaleScript(value: string, locale: AppLocale): boolean {
  if (locale === 'zh-CN') return /[\u4e00-\u9fff]/.test(value);
  return /[\u0400-\u04ff]/.test(value);
}

function text(kind: string, locale: AppLocale, count = 0): string {
  const group = TEXTS[locale] ?? TEXTS['zh-CN'];
  const fn = group[kind];
  return fn ? fn(count) : kind;
}

/** 短期方案：把「已理解的条件」确定性回显，帮助用户定位是哪个条件没命中。
 *  条件全部来自用户输入/既有槽位，不由 LLM 生成，符合 §4.4 事实边界。 */
const CRITERIA_LABELS: Record<AppLocale, Record<string, string>> = {
  'zh-CN': { checkIn: '入住', checkOut: '离店', area: '区域', query: '关键词', cuisine: '菜系', kind: '类型', priceMaxFen: '预算上限', halal: '清真', parkingTag: '停车' },
  'ru-RU': { checkIn: 'заезд', checkOut: 'выезд', area: 'район', query: 'ключевое слово', cuisine: 'кухня', kind: 'тип', priceMaxFen: 'бюджет', halal: 'халяль', parkingTag: 'парковка' },
  'kk-KZ': { checkIn: 'кіру', checkOut: 'шығу', area: 'аудан', query: 'кілт сөз', cuisine: 'ас үйі', kind: 'түрі', priceMaxFen: 'бюджет', halal: 'халал', parkingTag: 'тұрақ' },
};

const CRITERIA_TEMPLATE: Record<AppLocale, string> = {
  'zh-CN': '暂时没有符合这些条件的候选：{criteria}。您可以调整其中一项再试试。',
  'ru-RU': 'Нет вариантов по этим условиям: {criteria}. Попробуйте изменить одно из них.',
  'kk-KZ': 'Бұл шарттарға сәйкес нұсқа жоқ: {criteria}. Біреуін өзгертіп көріңіз.',
};

const CRITERIA_ORDER = ['checkIn', 'checkOut', 'area', 'query', 'cuisine', 'kind', 'priceMaxFen', 'halal', 'parkingTag'] as const;

function describeUnderstoodCriteria(
  slots: Record<string, string | number | boolean | null>,
  locale: AppLocale,
): string | null {
  const labels = CRITERIA_LABELS[locale] ?? CRITERIA_LABELS['zh-CN'];
  const parts: string[] = [];
  for (const key of CRITERIA_ORDER) {
    const raw = slots[key];
    if (raw === undefined || raw === null || raw === false) continue;
    if (typeof raw === 'string' && raw.trim() === '') continue;
    const label = labels[key];
    if (!label) continue;
    if (typeof raw === 'number' && key === 'priceMaxFen') {
      parts.push(label + ' ' + String(Math.round(raw / 100)) + ' 元');
      continue;
    }
    if (key === 'area') {
      // 只回显受控枚举的规范名，不回显原始自由文本。
      const name = areaDisplayName(typeof raw === 'string' ? raw : null, locale);
      if (name) parts.push(label + ' ' + name);
      continue;
    }
    if (typeof raw === 'boolean') {
      parts.push(label + (locale === 'zh-CN' ? ' 是' : ' да'));
      continue;
    }
    parts.push(label + ' ' + String(raw));
  }
  return parts.length > 0 ? parts.join(locale === 'zh-CN' ? '、' : '; ') : null;
}



/** Task 33：social/guidance/敏感等确定性兜底文案（三语；guidance 的 {supportedScopes} 由领域注入）。 */
const SCOPED_TEXTS: Record<AppLocale, Record<string, string>> = {
  'zh-CN': {
    social: '您好，我是口岸通助手，很高兴为您服务。',
    guidance: '请问您想找住宿、餐饮、休闲、代搜商品，还是查询订单？我可以帮您：{supportedScopes}。',
    unsupported: '这个话题暂时不在我的服务范围内。我可以帮您：{supportedScopes}。',
    refineExhausted: '在当前候选里没有更符合这个条件的结果了。您可以放宽条件，或从刚才的候选里选择。',
    refineInvalid: '请告诉我要更便宜、更近，还是换一家？',
    sensitive: '涉及证件、银行卡或验证码等敏感信息，我无法处理，请不要在对话中发送。已为您转接人工客服。',
  },
  'ru-RU': {
    social: 'Здравствуйте! Я помощник Kouantong, рад помочь вам.',
    guidance:
      'Уточните, пожалуйста: жилье, еда и досуг, поиск товаров или статус заказа? Я могу помочь: {supportedScopes}.',
    unsupported: 'Эта тема пока вне моей области. Я могу помочь: {supportedScopes}.',
    refineExhausted:
      'Среди текущих вариантов больше нет подходящих результатов. Можно расширить условия или выбрать из предложенных.',
    refineInvalid: 'Уточните: дешевле, ближе или другой вариант?',
    sensitive:
      'Я не могу обрабатывать документы, банковские карты или коды подтверждения. Не отправляйте их в чат. Передаю оператору.',
  },
  'kk-KZ': {
    social: 'Сәлеметсіз бе! Мен Kouantong көмекшісімін, сізге көмектесуге қуаныштымын.',
    guidance:
      'Нақтылаңыз: тұрғын үй, тамақ пен демалыс, тауар іздеу немесе тапсырыс күйі керек пе? Мен мыналарға көмектесе аламын: {supportedScopes}.',
    unsupported: 'Бұл тақырып әзірге қызмет аясынан тыс. Мен мыналарға көмектесе аламын: {supportedScopes}.',
    refineExhausted:
      'Ағымдағы нұсқалар арасында бұл шартқа сай нәтиже қалмады. Шартты кеңейтіңіз немесе ұсынылған нұсқаны таңдаңыз.',
    refineInvalid: 'Нақтылаңыз: арзанырақ, жақынырақ немесе басқа нұсқа ма?',
    sensitive:
      'Жеке куәлік, банк картасы немесе растау кодтарын өңдей алмаймын. Оларды чатқа жібермеңіз. Операторға қосамын.',
  },
};

function scopedText(kind: string, locale: AppLocale): string {
  const group = SCOPED_TEXTS[locale] ?? SCOPED_TEXTS['zh-CN'];
  return group[kind] ?? SCOPED_TEXTS['zh-CN'][kind] ?? kind;
}

/** v1.0.19：名称零命中回退时的显式说明（不得静默假装按店名检索过）。 */
const NAME_MISS_TEXTS: Record<AppLocale, string> = {
  'zh-CN': '没有叫「{term}」的商户，下面是为您找到的其它选择。',
  'ru-RU': 'Заведения с названием «{term}» не найдено. Ниже другие подходящие варианты.',
  'kk-KZ': '«{term}» деген мекеме табылмады. Төменде басқа сәйкес нұсқалар.',
};

function withScopes(kind: string, locale: AppLocale): string {
  return scopedText(kind, locale).split('{supportedScopes}').join(SUPPORTED_SCOPES[locale]);
}

function toChoiceViews(candidates: readonly ChoiceCandidate[]): AssistantChoiceView[] {
  return candidates.map((candidate) => ({
    id: candidate.id,
    kind: candidate.kind,
    title: candidate.title,
    subtitle: candidate.subtitle,
    payload: candidate.payload,
  }));
}

export class ConversationService {
  readonly deps: ConversationServiceDeps;

  constructor(deps: ConversationServiceDeps) {
    this.deps = deps;
  }

  async startConversation(command: StartConversationCommand): Promise<ConversationRecord> {
    return this.deps.conversations.create({
      visitorId: command.visitorId,
      channel: command.channel,
      locale: command.locale,
    });
  }

  getConversation(conversationId: string): Promise<ConversationRecord | null> {
    return this.deps.conversations.findById(conversationId);
  }

  async handleTurn(command: ConversationTurnCommand): Promise<ConversationTurnResult> {
    const conversation = await this.deps.conversations.findById(command.conversationId);
    if (!conversation) {
      throw new KttError('KTT_1003', '会话不存在', { conversationId: command.conversationId });
    }
    const locale = command.locale;
    const rawText = (command.text ?? '').trim();
    const safeText = rawText.length > 0 ? redactSensitiveText(rawText) : '';

    // P2-4：同一 clientMessageId 重复提交直接拒绝，避免重复写用户消息、
    // 重复调用模型与重复执行写工具（唯一索引是最终防线，这里是提前拦截）。
    const duplicated = await this.deps.messages.findByClientMessageId({
      conversationId: conversation.id,
      clientMessageId: command.clientMessageId,
    });
    if (duplicated) {
      throw new KttError('KTT_1004', '该消息已受理，请勿重复提交', {
        clientMessageId: command.clientMessageId,
      });
    }

    await this.deps.messages.create({
      conversationId: conversation.id,
      role: 'user',
      locale,
      contentText: safeText,
      structuredContent: {
        clientMessageId: command.clientMessageId,
        ...(command.audioAssetId ? { audioAssetId: command.audioAssetId } : {}),
        ...(command.asrConfidence !== undefined ? { asrConfidence: command.asrConfidence } : {}),
      },
    });

    if (command.selectedChoiceId && conversation.state === 'awaiting_choice') {
      return this.resolveChoice(conversation, locale, command.selectedChoiceId);
    }

    return this.classifyAndRespond(conversation, locale, safeText, command);
  }

  /** 用户点选候选：只读意图直接完成；写意图经白名单写工具执行（需 awaiting_choice + 选择）。 */
  private async resolveChoice(
    conversation: ConversationRecord,
    locale: AppLocale,
    selectedChoiceId: string,
  ): Promise<ConversationTurnResult> {
    const recent = await this.deps.messages.listByConversation({
      conversationId: conversation.id,
      limit: 5,
    });
    const lastAssistant = [...recent]
      .reverse()
      .find(
        (message) =>
          message.role === 'assistant' && Array.isArray(message.structuredContent.choices),
      );
    const rawChoices = (lastAssistant?.structuredContent.choices ?? []) as AssistantChoiceView[];
    // 上一轮联合输出并持久化的确认话术候选：再次校验（防篡改/陈旧），非法即回退既有确定性确认模板。
    const storedConfirmation = lastAssistant?.structuredContent.confirmationPhrase;
    const confirmationValidation = validatePhraseText('confirmation', locale, storedConfirmation);
    const confirmationPhrase = confirmationValidation.ok ? confirmationValidation.text : null;
    const chosen = rawChoices.find((choice) => choice.id === selectedChoiceId);
    if (!chosen) {
      throw new KttError('KTT_1000', '候选不存在或已过期', { selectedChoiceId });
    }
    const intent = (conversation.currentIntent ?? 'human_help') as Intent;
    let toolName: string | null = null;
    let contentText = chosen.title;
    let structuredContent: Record<string, unknown> = {
      kind: 'selection_confirmed',
      selectedChoiceId,
      payload: chosen.payload,
    };
    // 对话层无写能力（WRITE_CAPABLE_INTENTS 为空集）：选择候选只做确认，不创建业务资源。
    if (isWriteEligibleIntent(intent)) {
      const executed = await this.deps.tools.executeWrite({
        conversationState: conversation.state,
        selectedChoiceId,
        tool: {
          intent,
          slots: { ...conversation.slotValues, selectedChoiceId },
          conversationId: conversation.id,
          visitorId: conversation.visitorId,
          locale,
          selectedChoice: {
            id: chosen.id,
            kind: chosen.kind,
            title: chosen.title,
            payload: chosen.payload,
          },
        },
      });
      toolName = executed.toolName;
      const payload = executed.candidates[0]?.payload;
      const confirmation = payload ? shoppingConfirmationFromPayload(payload) : null;
      if (confirmation) {
        const rendered = renderShoppingConfirmation(locale, {
          ...confirmation,
          contactWindowMinutes:
            this.deps.contactWindowMinutes ?? DEFAULT_OPERATOR_CONTACT_WINDOW_MINUTES,
        });
        // 确认话术（LLM 生成的自然语言引导）在前，确定性事实块在后：事实仍全部来自工具/数据库（§3.2）。
        contentText = confirmationPhrase
          ? confirmationPhrase + '\n' + rendered.text
          : rendered.text;
        structuredContent = rendered.structured;
      }
    }
    const updated = await this.deps.conversations.update(conversation.id, {
      state: 'completed',
      status: 'completed',
      endedAt: this.deps.clock.now(),
    });
    const assistant = await this.deps.messages.create({
      conversationId: conversation.id,
      role: 'assistant',
      locale,
      contentText,
      structuredContent,
    });
    await this.deps.intentEvents.create({
      conversationId: conversation.id,
      messageId: assistant.id,
      intent,
      confidence: 1,
      slots: { selectedChoiceId },
      outcome: 'fulfilled',
    });
    return {
      conversationId: conversation.id,
      // 选择确认路径同样不产生 Need handoff（对话层不建单）。
      need: null,
      handoff: null,
      state: updated.state,
      message: {
        role: 'assistant',
        locale,
        text: contentText,
        structured: assistant.structuredContent,
      },
      intent,
      confidence: 1,
      slots: conversation.slotValues,
      missingSlots: [],
      choices: [],
      choiceReason: 'normal',
      fallback: { mode: 'none', code: null, reason: null, shortcuts: [] },
      degraded: false,
      toolName,
      requiresTranscriptConfirmation: false,
    };
  }

  private async classifyAndRespond(
    conversation: ConversationRecord,
    locale: AppLocale,
    safeText: string,
    command: ConversationTurnCommand,
  ): Promise<ConversationTurnResult> {
    // ── Phase 4 灰度分桶 ─────────────────────────────────────────────
    // 按 conversationId 稳定哈希决定本轮走新链路还是旧链路；同一会话在整个生命周期内
    // 不会被反复切换（避免同一用户忽好忽坏）。permille=1000 即全量。
    const baseSemanticMode = this.deps.semanticSearchMode ?? 'off';
    const rolloutPermille = Math.min(Math.max(this.deps.semanticSearchPermille?.() ?? 1000, 0), 1000);
    const effectiveSemanticMode: 'off' | 'shadow' | 'on' =
      baseSemanticMode === 'on' && rolloutPermille < 1000
        ? stableShadowSample(conversation.id, rolloutPermille)
          ? 'on'
          : 'off'
        : baseSemanticMode;

    // L1/L2 读取（同意门控 + 150ms 降级）先于分类；L0（当前会话）始终可用。
    const memoryContext = await this.loadMemoryContext(conversation, locale);
    const memorySection = buildMemoryPromptSection(memoryContext, this.deps.clock.now());
    const baseContext = this.deps.memory
      ? await this.deps.memory.snapshot(conversation)
      : { recentTurns: [], slotValues: { ...conversation.slotValues } };
    // 最近一次成功 choices 响应快照：refine_choices 只允许在它的 candidateIds 内重筛。
    const choiceSnapshot = await this.loadChoiceSnapshot(conversation.id);

    const input: ClassifierInput = {
      locale,
      text: safeText,
      allowedIntents: INTENT_WHITELIST,
      // 注入优先级：当前表达（text）> L0（baseContext）> L1/L2（memory section）。
      context: {
        ...baseContext,
        ...(memorySection ? { memory: memorySection } : {}),
        ...(choiceSnapshot ? { choiceSnapshot } : {}),
      },
    };

    let intent: Intent | null = null;
    let confidence = 0;
    let rawSlots: Record<string, string | number | boolean | null> = {};
    let safety: 'ok' | 'unsupported' | 'sensitive' = 'ok';
    let degraded = false;
    let degradeReason: string | null = null;
    let degradeCode: string | null = null;
    // 同一轮联合输出的话术候选（§3.2 / Task 26）：模型不可用/输出非法时保持空 → 全部回退 i18n 模板。
    let phrases: PhraseCandidates = emptyPhrases();
    let refinement: RefinementInstruction | null = null;
    let classified = false;
    let modelAct: TurnAct | undefined;
    let modelProposals: SlotProposal[] = [];
    let modelDecisionCode: DecisionCode | undefined;

    // ── 第 2 步（唯一一次意图分类 LLM 调用）────────────────────────────────
    try {
      const raw = await this.deps.classifier.classify(input);
      const parsed = parseIntentResult(raw, { locale });
      if (parsed.ok) {
        classified = true;
        intent = parsed.value.intent;
        confidence = parsed.value.confidence;
        rawSlots = parsed.value.slots;
        safety = parsed.value.safety;
        refinement = parsed.value.refinement ?? null;
        modelAct = parsed.value.act;
        modelProposals = parsed.value.proposals ?? [];
        modelDecisionCode = parsed.value.decisionCode;
        phrases = parsed.phrases;
      } else {
        degraded = true;
        degradeReason = parsed.reason;
        degradeCode = 'KTT_2401';
      }
    } catch {
      degraded = true;
      degradeReason = 'model_unavailable';
      degradeCode = 'KTT_2401';
    }

    // 模型不可用/输出非法才走确定性规则（不新增 LLM 调用），绝不覆盖模型的低置信度判断。
    if (!classified) {
      const rules = ruleClassify({
        text: safeText,
        locale,
        safety: safety === 'ok' ? undefined : safety,
      });
      if (rules.safety === 'sensitive') {
        safety = 'sensitive';
      } else if (rules.intent) {
        intent = rules.intent;
        confidence = rules.confidence;
        rawSlots = extractRuleSlots(rules.intent, safeText);
        degraded = true;
        degradeCode = degradeCode ?? 'KTT_2401';
        degradeReason = degradeReason ?? 'rule_fallback';
      } else if (choiceSnapshot) {
        // 候选后的「便宜点/近一点/换一家」：无模型时也用确定性规则识别（仍只在快照内重筛）。
        const detected = detectRefinementInstruction(safeText);
        if (detected) {
          intent = 'refine_choices';
          confidence = 0.9;
          refinement = detected;
          degraded = true;
          degradeCode = degradeCode ?? 'KTT_2401';
          degradeReason = degradeReason ?? 'rule_fallback';
        }
      }
    }

    // §7.6 shadow：必须放在**所有早退分支之前**（敏感 / 低置信 / 非业务），
    // 否则 refuse 与 low-confidence 永远采不到样本，指标会结构性为 0。
    if (
      intent !== null &&
      (this.deps.policyMode ?? 'off') === 'shadow' &&
      stableShadowSample(conversation.id, this.deps.shadowSamplePermille ?? 0)
    ) {
      try {
        const missingForShadow = missingRequiredSlots(intent, rawSlots);
        // §7.2 冲突检测：隐式改值（没有「改成/不对」这类纠正词）需要确认用哪个值。
        const normalizedForShadow = normalizeSlots(intent, rawSlots, {
          now: this.deps.clock.now(),
          text: safeText,
          semanticSearch: effectiveSemanticMode === 'on',
        });
        const conflicts = detectSlotConflicts({
          previous: conversation.slotValues,
          incoming: normalizedForShadow,
          text: safeText,
        });
        // 模型自带的 act 必须先过「意图白名单」校验：实测出现过 social 被判 clarify 的情况。
        const usableModelAct = modelAct && isActAllowedForIntent(intent, modelAct) ? modelAct : undefined;
        const act: TurnAct =
          safety === 'sensitive'
            ? 'refuse'
            : conflicts.length > 0
              ? 'clarify'
              : usableModelAct ?? deriveAct(intent, { hasChoices: Boolean(choiceSnapshot), missing: missingForShadow });
        const derivedCode =
          safety === 'sensitive'
            ? 'SENSITIVE_INPUT'
            : conflicts.length > 0
              ? 'CONFLICTING_SLOT_VALUE'
              : deriveDecisionCode({ intent, act, missing: missingForShadow, confidence });
        const acceptedCode =
          modelDecisionCode && isDecisionCodeAllowedForAct(act, modelDecisionCode) ? modelDecisionCode : undefined;
        // 任务达成口径：有候选可看 / 可交接，都算到达决策点。
        const mappedForShadow = mapIntentToNeed({ intent, slots: normalizedForShadow, locale });
        const handoffIssued =
          mappedForShadow.ok && missingForShadow.length === 0 && mappedForShadow.handoff !== null;
        const taskCompleted =
          missingForShadow.length === 0 && ['search', 'compare', 'confirm', 'handoff'].includes(act);
        // 轮次与被追问历史：算 successful-turns-to-task 与重复澄清率。
        const recentForShadow = await this.deps.messages.listByConversation({
          conversationId: conversation.id,
          limit: 50,
        });
        const historyForShadow = recentForShadow.map((message) => ({
          role: message.role,
          text: message.contentText,
          structured: message.structuredContent as Record<string, unknown>,
        }));
        const turnIndex = historyForShadow.filter((message) => message.role === 'user').length;
        const shadowState = deriveDialogueState({ messages: historyForShadow, slots: conversation.slotValues });
        const repeatedClarification =
          act === 'clarify' &&
          missingForShadow.length > 0 &&
          missingForShadow.every((slot) => (shadowState.askedCounts[slot] ?? 0) > 0);
        const slotCorrected = Object.entries(normalizedForShadow).some(([slot, next]) => {
          const previous = conversation.slotValues[slot];
          return previous !== undefined && previous !== null && String(previous).length > 0 && String(previous) !== String(next);
        });
        this.deps.onShadowDecision?.({
          conversationId: conversation.id,
          locale,
          intent,
          act,
          decisionCode: acceptedCode ?? derivedCode,
          confidence,
          missingCount: missingForShadow.length,
          turnIndex: Math.max(1, turnIndex),
          taskCompleted,
          slotCorrected,
          repeatedClarification,
          handoffIssued,
          actSource: usableModelAct ? 'model' : 'derived',
          codeSource: acceptedCode ? 'model' : 'derived',
          ...(acceptedCode ? { codeMatchedDerived: acceptedCode === derivedCode } : {}),
        });
      } catch {
        // 影子记录失败绝不能影响主流程。
      }
    }

    // ── 3) 敏感信息：安全说明 + 人工兜底，绝不调用写工具 ─────────────────────
    if (safety === 'sensitive') {
      return this.sensitiveResponse(conversation, locale, intent, confidence, degraded, degradeCode);
    }

    // 0.72 的语义（Task 33）：允许执行业务工具或确认一个专用非业务意图，而非首轮转人工。
    const effective =
      intent !== null &&
      isWhitelistedIntent(intent) &&
      safety === 'ok' &&
      confidence >= CLASSIFY_CONFIDENCE_THRESHOLD;

    // ── 4) 用户显式要人工（仅高置信度）─────────────────────────────────────
    if (effective && intent === 'human_help') {
      return this.humanFallback(
        conversation,
        locale,
        { mode: 'human', code: 'KTT_2201', reason: 'user_requested_human', degraded },
        { intent, confidence, slots: { ...conversation.slotValues } },
      );
    }

    // ── 5) 候选重筛（仅高置信度 + 快照内 + 同一业务域）──────────────────────
    // Task 36：跨业务域的「新区请求」不是追加筛选。实测：先找清真餐厅再问「洗脚」，
    // 模型有时判成 refine_choices，于是拿餐饮快照去筛 → 必然耗尽 → 吐出无用的能力清单。
    // 这里用语义路由做确定性守卫：若本句明确指向另一业务域的品类，则改走该品类的新检索。
    let crossDomainKind: string | null = null;
    if (effective && intent === 'refine_choices' && choiceSnapshot) {
      const crossTerm = typeof safeText === 'string' ? safeText.trim() : '';
      try {
        const crossClass = crossTerm.length > 0 ? await this.deps.semanticClassifier?.(crossTerm, locale) : null;
        if (
          crossClass &&
          crossClass.route === 'category_term' &&
          crossClass.kindCode &&
          choiceSnapshot.businessIntent !== 'find_leisure'
        ) {
          intent = 'find_leisure';
          crossDomainKind = crossClass.kindCode;
        }
      } catch {
        // 语义路由失败时保持原判定，不阻断。
      }
    }

    if (effective && intent === 'refine_choices') {
      return this.refineChoices(
        conversation,
        locale,
        refinement,
        choiceSnapshot,
        phrases,
        confidence,
        degraded,
        degradeCode,
      );
    }

    // ── 6) social / capability_help / unsupported_topic（仅高置信度）────────
    if (effective && intent !== null && NON_BUSINESS_INTENTS.includes(intent)) {
      return this.nonBusinessResponse(
        conversation,
        locale,
        intent,
        phrases,
        confidence,
        degraded,
        degradeCode,
      );
    }

    // ── 8) 未达阈值 / 白名单外 / safety=unsupported：guidance 或达上限转人工 ──
    if (!effective) {
      return this.guidanceResponse(
        conversation,
        locale,
        phrases,
        confidence,
        degraded,
        degradeCode,
        safety,
        intent,
      );
    }

    // ── 7) 白名单业务意图：先查必填槽位，完整才允许调工具 ────────────────────
    // effective 已保证 intent 非空且在白名单内；此守卫仅用于 TS 类型收窄。
    if (intent === null) {
      return this.guidanceResponse(conversation, locale, phrases, confidence, degraded, degradeCode, safety, null);
    }
    // 任务 C：模型常漏抽「2 个人」「3 间房」这类计数；先归一化，再用确定性规则补齐空白槽位。
    const normalizedSlots = extractCountSlots(
      intent,
      safeText,
      normalizeSlots(intent, rawSlots, {
        now: this.deps.clock.now(),
        text: safeText,
        semanticSearch: effectiveSemanticMode === 'on',
      }),
    );
    // ── Phase 4 shadow：新旧路由差异（脱敏）────────────────────────────
    // 只在 shadow 模式下运行；解析与记录都不参与后续决策，失败静默。
    if (
      shouldEmitMerchantSearchShadow(baseSemanticMode, rolloutPermille) &&
      this.deps.onShadowMerchantSearch !== undefined &&
      (intent === 'find_hotel' || intent === 'find_food' || intent === 'find_leisure')
    ) {
      try {
        const shadowDomain = intent === 'find_hotel' ? 'hotel' : intent === 'find_food' ? 'restaurant' : 'leisure';
        this.deps.onShadowMerchantSearch(
          buildMerchantSearchShadowRecord({
            conversationId: conversation.id,
            intent,
            locale,
            domain: shadowDomain,
            query: typeof rawSlots.query === 'string' ? rawSlots.query : null,
            text: safeText,
          }),
        );
      } catch {
        // 影子记录是增强，不是必需路径：任何异常都不能影响主流程。
      }
    }
    const merged = mergeSlots(intent, conversation.slotValues, normalizedSlots);
    // §7.4：只有上一轮**展示过**建议值、且用户明确同意时，才把建议值写入槽位。
    // 含糊回复一律不写入；被拒绝的建议值由 deriveDialogueState 记录，不会重复建议。
    if ((this.deps.policyMode ?? 'off') === 'on') {
      const recentForProposal = await this.deps.messages.listByConversation({
        conversationId: conversation.id,
        limit: 8,
      });
      const pendingProposal = resolvePendingProposal(
        recentForProposal.map((message) => ({
          role: message.role,
          text: message.contentText,
          structured: message.structuredContent as Record<string, unknown>,
        })),
      );
      if (pendingProposal?.accepted) {
        const current = merged[pendingProposal.slot];
        const empty = current === undefined || current === null || String(current).length === 0;
        if (empty && knownSlots(intent).includes(pendingProposal.slot)) {
          merged[pendingProposal.slot] = pendingProposal.value as string | number | boolean;
        }
      }
    }
    // Task 34：area 必须是受控枚举 code；自由文本解析失败一律置 null，绝不把未识别文本当区域。
    if (Object.prototype.hasOwnProperty.call(merged, 'area')) {
      merged.area = resolveAreaCode(merged.area);
    }
    // Task 36：跨域守卫判定为新区请求时，按品类直接检索，不再沿用上一轮快照。
    if (crossDomainKind !== null) {
      merged.kind = crossDomainKind;
      delete merged.query;
    }
    // Task 35：休闲品类语义路由。品类词（洗脚/足道/修脚…）不得当作店名硬匹配，
    // 命中品类则改写为 kind 过滤；语义路由失败不影响主流程，保持既有店名路径。
    if (intent === 'find_leisure' && typeof merged.query === 'string' && merged.query.trim().length > 0) {
      try {
        const classification = await this.deps.semanticClassifier?.(merged.query, locale);
        if (classification && classification.route === 'category_term' && classification.kindCode) {
          merged.kind = classification.kindCode;
          delete merged.query;
        }
      } catch {
        // 忽略：语义路由是增强，不是必需路径。
      }
    }
    // Task 35：kind 必须是受控品类 code。模型可能直接塞原始文本（实测「足部护理」），
    // 未规范化就用于 feature_tags 过滤必然零命中，因此解析不出 code 时一律丢弃。
    if (intent === 'find_leisure' && typeof merged.kind === 'string' && merged.kind.trim().length > 0) {
      if (!isLeisureKindCode(merged.kind)) {
        try {
          const classification = await this.deps.semanticClassifier?.(merged.kind, locale);
          if (classification && classification.route === 'category_term' && classification.kindCode) {
            merged.kind = classification.kindCode;
          } else {
            delete merged.kind;
          }
        } catch {
          delete merged.kind;
        }
      }
    }
    // §7.2：on 模式下隐式改值必须先确认，不能静默覆盖用户上一轮给的值。
    if ((this.deps.policyMode ?? 'off') === 'on') {
      const slotConflicts = detectSlotConflicts({
        previous: conversation.slotValues,
        incoming: normalizedSlots,
        text: safeText,
      });
      const recentMessages = await this.deps.messages.listByConversation({
        conversationId: conversation.id,
        limit: 6,
      });
      const pendingConflict = resolvePendingConflict(
        recentMessages.map((message) => ({
          role: message.role,
          text: message.contentText,
          structured: message.structuredContent as Record<string, unknown>,
        })),
      );
      if (pendingConflict && isNegative(safeText)) {
        // 用户选择保留原值：回滚，避免静默覆盖。
        merged[pendingConflict.slot] = pendingConflict.previousValue as string | number | boolean;
      } else if (!pendingConflict && slotConflicts.length > 0 && slotConflicts[0]) {
        const slot = slotConflicts[0];
        const conflictCount = conversation.clarificationCount + 1;
        if (conflictCount <= MAX_CLARIFICATION_TURNS) {
          const question = conflictConfirmationQuestion(
            locale,
            slot,
            conversation.slotValues[slot],
            merged[slot],
          );
          const assistant = await this.deps.messages.create({
            conversationId: conversation.id,
            role: 'assistant',
            locale,
            contentText: question,
            structuredContent: {
              kind: 'conflict_confirm',
              act: 'clarify',
              askedSlot: slot,
              intent,
              previousValue: conversation.slotValues[slot] ?? null,
              newValue: merged[slot] ?? null,
            },
            confidence,
          });
          await this.deps.intentEvents.create({
            conversationId: conversation.id,
            messageId: assistant.id,
            intent,
            confidence,
            slots: merged,
            outcome: 'clarify',
          });
          const updated = await this.deps.conversations.update(conversation.id, {
            currentIntent: intent,
            state: 'clarifying',
            slotValues: merged,
            clarificationCount: conflictCount,
          });
          return this.result(updated, locale, question, {
            intent,
            confidence,
            slots: merged,
            missingSlots: missingRequiredSlots(intent, merged),
            choices: [],
            choiceReason: 'no_result',
            fallback: {
              mode: degraded ? 'rules' : 'none',
              code: degradeCode,
              reason: degradeReason,
              shortcuts: [],
            },
            degraded,
            toolName: null,
            structured: {},
          });
        }
      }
    }

    const missing = missingRequiredSlots(intent, merged);

    if (command.asrConfidence !== undefined && command.asrConfidence < ASR_CONFIRM_THRESHOLD) {
      return this.transcriptConfirmation(
        conversation,
        locale,
        intent,
        confidence,
        merged,
        safeText,
      );
    }

    if (missing.length > 0) {
      const clarificationCount = conversation.clarificationCount + 1;
      if (clarificationCount > MAX_CLARIFICATION_TURNS) {
        return this.humanFallback(
          conversation,
          locale,
          { mode: 'human', code: 'KTT_2201', reason: 'clarification_exhausted', degraded },
          { intent, confidence, slots: merged, clarificationCount },
        );
      }
      // 智能层 v1 §7.5：有限策略开启时，只问「没问过的、必填优先级最高的」槽位。
      let slot = missing[0];
      let dialogueState: DialogueState | null = null;
      let pairedSlots: readonly [string, string] | null = null;
      if ((this.deps.policyMode ?? 'off') === 'on') {
        const recent = await this.deps.messages.listByConversation({ conversationId: conversation.id, limit: 8 });
        const state = deriveDialogueState({
          messages: recent.map((message) => ({
            role: message.role,
            text: message.contentText,
            structured: message.structuredContent as Record<string, unknown>,
          })),
          slots: merged,
        });
        dialogueState = state;
        // §7.5：一次只问一个核心问题；问过仍缺或用户说过「不知道」则转页面 handoff，不死循环。
        const outcome = selectNextClarification(intent, missing, state);
        if (outcome.kind === 'handoff') {
          // §7.5：先给「两个明确选项」，同一槽位只给一次；仍无法推进才转人工。
          const optionsSlot = outcome.slots[0] ?? missing[0];
          const alreadyOffered = recent.some((message) => {
            const structured = message.structuredContent as Record<string, unknown>;
            return structured.kind === 'clarify_options' && structured.askedSlot === optionsSlot;
          });
          if (optionsSlot && !alreadyOffered) {
            const question = clarificationOptions(locale, optionsSlot);
            const assistant = await this.deps.messages.create({
              conversationId: conversation.id,
              role: 'assistant',
              locale,
              contentText: question,
              structuredContent: { kind: 'clarify_options', askedSlot: optionsSlot, intent, missingSlots: missing },
              confidence,
            });
            await this.deps.intentEvents.create({
              conversationId: conversation.id,
              messageId: assistant.id,
              intent,
              confidence,
              slots: merged,
              outcome: 'clarify',
            });
            const updated = await this.deps.conversations.update(conversation.id, {
              currentIntent: intent,
              state: 'clarifying',
              slotValues: merged,
              clarificationCount: conversation.clarificationCount + 1,
            });
            return this.result(updated, locale, question, {
              intent,
              confidence,
              slots: merged,
              missingSlots: missing,
              choices: [],
              choiceReason: 'no_result',
              fallback: { mode: 'none', code: null, reason: null, shortcuts: [] },
              degraded,
              toolName: null,
              structured: { kind: 'clarify_options', askedSlot: optionsSlot },
            });
          }
          return this.humanFallback(
            conversation,
            locale,
            { mode: 'human', code: 'KTT_2201', reason: 'clarification_exhausted', degraded },
            { intent, confidence, slots: merged, clarificationCount },
          );
        }
        slot = outcome.slot;
        // §7.5：强相关字段（入住/退房、上车/下车）合并成一句问。
        pairedSlots = pickClarificationPair(intent, missing, state);
      }
      // §7.4：把建议值展示给用户并等待明确确认；被拒绝过的建议值不再出现。
      const rejected = dialogueState?.rejectedProposals ?? {};
      const proposal =
        (this.deps.policyMode ?? 'off') === 'on'
          ? modelProposals.find(
              (item) =>
                item.slot === slot &&
                !Object.prototype.hasOwnProperty.call(rejected, item.slot) &&
                (merged[item.slot] === undefined || merged[item.slot] === null || String(merged[item.slot]).length === 0),
            )
          : undefined;
      // 澄清问句：合并对优先；否则采用通过校验的话术候选，再回退 i18n 模板。
      const baseQuestion = pairedSlots
        ? combinedClarifyingQuestion(locale, pairedSlots[0], pairedSlots[1])
        : (renderPhrase('clarify', phrases.clarify[String(slot ?? '')] ?? null) ??
          clarifyingQuestion(locale, String(slot ?? '')));
      // 合并提问时不追加建议值，避免一句话里塞两个意图。
      const effectiveProposal = pairedSlots ? undefined : proposal;
      const question =
        effectiveProposal ? baseQuestion + proposalSuffix(locale, effectiveProposal.value) : baseQuestion;
      // 2026-11-24：边问边给部分结果。浏览类意图先用已有槽位检索一次（只读、不写业务状态），
      // 最多带 MAX_CHOICE_COUNT 个候选随问题一起返回；检索失败不影响澄清本身。
      let partialChoices: ChoiceCandidate[] = [];
      let partialToolName: string | null = null;
      if (intent === 'find_hotel' || intent === 'find_food' || intent === 'find_leisure') {
        try {
          const partial = await this.deps.tools.executeReadOnly({
            intent,
            slots: merged,
            conversationId: conversation.id,
            visitorId: conversation.visitorId,
            locale,
          });
          partialChoices = partial.candidates.slice(0, MAX_CHOICE_COUNT);
          partialToolName = partialChoices.length > 0 ? partial.toolName : null;
        } catch {
          partialChoices = [];
        }
      }
      const PARTIAL_LEAD: Record<AppLocale, string> = {
        'zh-CN': '条件还没齐，先给你看几个：',
        'ru-RU': 'Условия ещё не все — вот несколько вариантов:',
        'kk-KZ': 'Шарттар толық емес — мына нұсқаларды қараңыз:',
      };
      const finalQuestion =
        partialChoices.length > 0 ? question + ' ' + PARTIAL_LEAD[locale] : question;
      const assistant = await this.deps.messages.create({
        conversationId: conversation.id,
        role: 'assistant',
        locale,
        contentText: finalQuestion,
        structuredContent: {
          kind: 'clarify',
          act: 'clarify',
          askedSlot: slot,
          ...(pairedSlots ? { askedSlots: [...pairedSlots] } : {}),
          intent,
          missingSlots: missing,
          ...(effectiveProposal
            ? { proposalValue: effectiveProposal.value, proposalBasis: effectiveProposal.basis }
            : {}),
        },
        confidence,
      });
      await this.deps.intentEvents.create({
        conversationId: conversation.id,
        messageId: assistant.id,
        intent,
        confidence,
        slots: merged,
        outcome: 'clarify',
      });
      const updated = await this.deps.conversations.update(conversation.id, {
        currentIntent: intent,
        state: 'clarifying',
        slotValues: merged,
        clarificationCount,
      });
      return this.result(updated, locale, finalQuestion, {
        intent,
        confidence,
        slots: merged,
        missingSlots: missing,
        choices: partialChoices,
        choiceReason: partialChoices.length > 0 ? 'normal' : 'no_result',
        fallback: {
          mode: degraded ? 'rules' : 'none',
          code: degradeCode,
          reason: degradeReason,
          shortcuts: [],
        },
        degraded,
        toolName: partialToolName,
        structured: {
          kind: 'clarify',
          intent,
          missingSlots: missing,
          ...(partialChoices.length > 0 ? { partialResults: partialChoices.length } : {}),
        },
      });
    }

    // 阶段一：叫车不在对话里直接建单。两个槽位齐了先交给地图确认，
    // 避免「语音说两句就发布」与实际上下车点不一致。
    if (intent === 'request_ride') {
      const originText = typeof merged.origin === 'string' ? merged.origin.trim() : '';
      const destinationText = typeof merged.destination === 'string' ? merged.destination.trim() : '';
      if (originText.length > 0 && destinationText.length > 0) {
        const body = text('rideConfirmOnMap', locale)
          .split('{origin}')
          .join(originText)
          .split('{destination}')
          .join(destinationText);
        const assistant = await this.deps.messages.create({
          conversationId: conversation.id,
          role: 'assistant',
          locale,
          contentText: body,
          structuredContent: { kind: 'ride_confirm', intent, originText, destinationText },
          confidence,
        });
        await this.deps.intentEvents.create({
          conversationId: conversation.id,
          messageId: assistant.id,
          intent,
          confidence,
          slots: merged,
          outcome: 'clarify',
        });
        const updated = await this.deps.conversations.update(conversation.id, {
          currentIntent: intent,
          state: 'clarifying',
          slotValues: merged,
          clarificationCount: 0,
        });
        return this.result(updated, locale, body, {
          intent,
          confidence,
          slots: merged,
          missingSlots: [],
          choices: [],
          choiceReason: 'no_result',
          fallback: {
            mode: degraded ? 'rules' : 'none',
            code: degradeCode,
            reason: degradeReason,
            shortcuts: [],
          },
          degraded,
          toolName: null,
          structured: { kind: 'ride_confirm', intent, originText, destinationText },
        });
      }
    }

    const guidanceKey = NON_SEARCH_GUIDANCE[intent];
    if (guidanceKey) {
      return this.nonSearchGuidance(conversation, locale, intent, merged, confidence, degraded, guidanceKey);
    }

    const executed = await this.deps.tools.executeReadOnly({
      intent,
      slots: merged,
      conversationId: conversation.id,
      visitorId: conversation.visitorId,
      locale,
    });
    // §4.4 名称/关键词契约：非空 query 是候选资格硬条件——未命中商户直接剔除，不补足、不参与排序比较；
    // 命中集合为空时 presentChoices 返回 no_result，走下方既有无结果兜底，绝不静默降级为全品类推荐。
    // v1.0.19 / A2：工具已就店名零命中回退为同品类浏览时，关键词资格门必须放行，
    // 否则回退得到的候选会被再次剔除，等于没回退。
    const nameMissFallback = executed.candidates.some(
      (candidate) => (candidate.payload ?? {}).nameMiss === true,
    );
    const eligible = applyKeywordEligibility(
      executed.candidates,
      intent,
      nameMissFallback ? null : merged.query,
    );
    const ranked = await this.rankCandidates(
      conversation,
      eligible,
      memoryContext,
      locale,
      intent,
      merged,
      safeText,
    );
    const presented = presentChoices(ranked);

    if (presented.choices.length === 0) {
      // 无结果说明：
      //  - 有「已理解的条件」时，用确定性模板回显条件，让用户知道是哪个条件没命中（短期方案）；
      //  - 没有可回显条件时，优先采用通过校验的话术候选，否则回退既有 i18n 模板。
      const understood = describeUnderstoodCriteria(merged, locale);
      const noResultPhrase = renderPhrase('no_result', phrases.no_result);
      const body = understood
        ? CRITERIA_TEMPLATE[locale].replace('{criteria}', understood)
        : noResultPhrase && matchesLocaleScript(noResultPhrase, locale)
          ? noResultPhrase
          : text('noResult', locale);
      const assistant = await this.deps.messages.create({
        conversationId: conversation.id,
        role: 'assistant',
        locale,
        contentText: body,
        structuredContent: { kind: 'no_result', intent },
        confidence,
      });
      await this.deps.intentEvents.create({
        conversationId: conversation.id,
        messageId: assistant.id,
        intent,
        confidence,
        slots: merged,
        outcome: 'no_result',
      });
      const updated = await this.deps.conversations.update(conversation.id, {
        currentIntent: intent,
        state: 'selecting',
        slotValues: merged,
        clarificationCount: 0,
      });
      return this.result(updated, locale, body, {
        intent,
        confidence,
        slots: merged,
        missingSlots: [],
        choices: [],
        choiceReason: 'no_result',
        fallback: { mode: 'no_result', code: null, reason: 'no_candidates', shortcuts: [] },
        degraded,
        toolName: executed.toolName,
        structured: { kind: 'no_result', intent },
      });
    }

    // 候选引导语：优先采用通过校验的话术候选（{count} 由领域注入，模型不得写死数字），否则回退 i18n 模板。
    // 诚实性守卫：area 未解析成受控枚举时不加区域过滤，因此话术也不得声称「附近/周边」。
    // 命中即丢弃模型话术，回退中性模板（§4.4：解析不出区域时不得对外声称已按区域筛选）。
    const LOCATION_CLAIM_MARKERS = ['附近', '周边', '周围', '旁边', '一带'];
    const hasAreaFilter = typeof merged.area === 'string' && merged.area.length > 0;
    const rawChoicePhrase = renderPhrase('choices', phrases.choices, { count: presented.choices.length });
    const choicePhrase =
      !hasAreaFilter && rawChoicePhrase !== null && LOCATION_CLAIM_MARKERS.some((marker) => rawChoicePhrase.includes(marker))
        ? null
        : rawChoicePhrase;
    // v1.0.20：叫车类意图是「动作结果」而非「3 选 1」，用确定性文案描述，避免出现「请选择其中一个」。
    const rideBody = ((): string | null => {
      if (intent !== 'request_ride' && intent !== 'ride_status' && intent !== 'cancel_ride') return null;
      const first = presented.choices[0];
      if (!first) return null;
      const title = first.title;
      if (intent === 'request_ride') {
        return text('rideRequested', locale).split('{title}').join(title);
      }
      if (intent === 'cancel_ride') {
        return text('rideCancelled', locale).split('{title}').join(title);
      }
      const rawStatus = typeof first.payload.status === 'string' ? first.payload.status : '';
      const label = rawStatus.length > 0 ? (RIDE_STATUS_LABELS[locale][rawStatus] ?? rawStatus) : '';
      return text('rideStatus', locale).split('{title}').join(title).split('{status}').join(label);
    })();
    const baseBody =
      rideBody ??
      choicePhrase ??
      (presented.choiceReason === 'insufficient_supply'
        ? text('insufficient', locale, presented.choices.length)
        : text('choices', locale, presented.choices.length));
    // v1.0.19 / A2：店名零命中已回退为同品类浏览，这里必须显式说明，不得静默换个结果。
    const nameMissTerm = presented.choices
      .map((choice) => choice.payload?.nameMissTerm)
      .find((value) => typeof value === 'string' && value.length > 0);
    const body =
      typeof nameMissTerm === 'string'
        ? NAME_MISS_TEXTS[locale].split('{term}').join(nameMissTerm) + ' ' + baseBody
        : baseBody;
    const choiceViews = toChoiceViews(presented.choices);
    // 智能层 v1 §6.5：只在「值得解释」的候选轮调用 Composer；
    // 失败、未采样或未装配时完全回退既有模板，不改变候选与业务状态。
    const composed = await this.composeChoiceText({
      conversation,
      locale,
      userText: safeText,
      intent,
      candidates: presented.choices,
      baseBody: body,
      // 模型明确要求比较时，即使候选差异大也允许 Composer 生成一句客观比较。
      forceCompare: (this.deps.policyMode ?? 'off') === 'on' && modelAct === 'compare',
    });
    const finalBody = composed.body;
    // Task 33：快照持久化在既有 structured_content（不新增 DB 字段），供下一轮 refinement 使用。
    const snapshot = buildChoiceSnapshot(intent, ranked, presented.choices);
    snapshot.views = toChoiceViews(ranked);
    const assistant = await this.deps.messages.create({
      conversationId: conversation.id,
      role: 'assistant',
      locale,
      contentText: finalBody,
      structuredContent: {
        kind: 'choices',
        intent,
        choiceReason: presented.choiceReason,
        choices: choiceViews,
        choiceSnapshot: snapshot,
        ...(composed.meta ? { compose: composed.meta } : {}),
        // 确认话术候选随本轮持久化：下一轮用户点选时无需第二次 LLM 调用即可注入（Task 26 / §3.2 调用预算）。
        ...(phrases.confirmation ? { confirmationPhrase: phrases.confirmation } : {}),
      },
      confidence,
    });
    await this.deps.intentEvents.create({
      conversationId: conversation.id,
      messageId: assistant.id,
      intent,
      confidence,
      slots: merged,
      outcome: 'choices',
    });
    const updated = await this.deps.conversations.update(conversation.id, {
      currentIntent: intent,
      state: 'awaiting_choice',
      slotValues: merged,
      clarificationCount: 0,
    });
    return this.result(updated, locale, finalBody, {
      intent,
      confidence,
      slots: merged,
      missingSlots: [],
      choices: choiceViews,
      choiceReason: presented.choiceReason,
      fallback: {
        mode: degraded ? 'rules' : 'none',
        code: degradeCode,
        reason: degradeReason,
        shortcuts: [],
      },
      degraded,
      toolName: executed.toolName,
      structured: {
        kind: 'choices',
        intent,
        choiceReason: presented.choiceReason,
        choices: choiceViews,
        choiceSnapshot: snapshot,
        // 智能层 v1：仅在真正调用 Composer 时附带元数据（失败也会记录 validationOutcome）。
        ...(composed.meta ? { compose: composed.meta } : {}),
      },
    });
  }

  /**
   * Task 33 步骤 8：低置信度/白名单外/safety=unsupported 的 guidance。
   * 只有「连续澄清达上限 2」才 human_fallback；首轮绝不出现转人工。
   */
  private async guidanceResponse(
    conversation: ConversationRecord,
    locale: AppLocale,
    phrases: PhraseCandidates,
    confidence: number,
    degraded: boolean,
    code: string | null,
    safety: 'ok' | 'unsupported' | 'sensitive',
    intent: Intent | null,
  ): Promise<ConversationTurnResult> {
    if (conversation.clarificationCount >= MAX_CLARIFICATION_TURNS) {
      return this.humanFallback(
        conversation,
        locale,
        { mode: 'human', code: 'KTT_2201', reason: 'clarification_exhausted', degraded },
        {
          ...(intent ? { intent } : {}),
          confidence,
          slots: { ...conversation.slotValues },
          clarificationCount: conversation.clarificationCount,
        },
      );
    }
    const scopes = SUPPORTED_SCOPES[locale];
    const body =
      renderPhrase('guidance', phrases.guidance, { supportedScopes: scopes }) ??
      withScopes(safety === 'unsupported' ? 'unsupported' : 'guidance', locale);
    const shortcuts = shortcutsFor(locale);
    const clarificationCount = conversation.clarificationCount + 1;
    const assistant = await this.deps.messages.create({
      conversationId: conversation.id,
      role: 'assistant',
      locale,
      contentText: body,
      structuredContent: { kind: 'guidance', supportedScopes: scopes, shortcuts },
      confidence,
    });
    await this.deps.intentEvents.create({
      conversationId: conversation.id,
      messageId: assistant.id,
      intent: intent ?? 'human_help',
      confidence,
      slots: {},
      outcome: 'clarify',
    });
    const updated = await this.deps.conversations.update(conversation.id, {
      currentIntent: null,
      state: 'listening',
      clarificationCount,
    });
    return this.result(updated, locale, body, {
      intent: null,
      confidence,
      slots: { ...conversation.slotValues },
      missingSlots: [],
      choices: [],
      choiceReason: 'no_result',
      fallback: {
        mode: degraded ? 'rules' : 'shortcuts',
        code: code ?? 'KTT_2201',
        reason: safety === 'unsupported' ? 'unsupported_safety' : 'low_confidence',
        shortcuts,
      },
      degraded,
      toolName: null,
      structured: { kind: 'guidance', supportedScopes: scopes, shortcuts },
    });
  }

  /** Task 33 步骤 3：敏感信息 → 安全说明 + human_fallback；不调用任何写工具。 */
  private async sensitiveResponse(
    conversation: ConversationRecord,
    locale: AppLocale,
    intent: Intent | null,
    confidence: number,
    degraded: boolean,
    code: string | null,
  ): Promise<ConversationTurnResult> {
    const body = scopedText('sensitive', locale);
    const assistant = await this.deps.messages.create({
      conversationId: conversation.id,
      role: 'assistant',
      locale,
      contentText: body,
      structuredContent: { kind: 'fallback', reason: 'sensitive' },
      confidence,
    });
    if (intent) {
      await this.deps.intentEvents.create({
        conversationId: conversation.id,
        messageId: assistant.id,
        intent,
        confidence,
        slots: {},
        outcome: 'fallback',
      });
    }
    const updated = await this.deps.conversations.update(conversation.id, {
      currentIntent: intent,
      state: 'human_fallback',
      status: 'human_fallback',
    });
    return this.result(updated, locale, body, {
      intent,
      confidence,
      slots: { ...conversation.slotValues },
      missingSlots: [],
      choices: [],
      choiceReason: 'no_result',
      fallback: { mode: 'human', code: code ?? 'KTT_2201', reason: 'sensitive', shortcuts: [] },
      degraded,
      toolName: null,
      structured: { kind: 'fallback', reason: 'sensitive' },
    });
  }

  /** Task 33 步骤 6：social / capability_help / unsupported_topic 的安全话术。 */
  private async nonBusinessResponse(
    conversation: ConversationRecord,
    locale: AppLocale,
    intent: Intent,
    phrases: PhraseCandidates,
    confidence: number,
    degraded: boolean,
    code: string | null,
  ): Promise<ConversationTurnResult> {
    const scopes = SUPPORTED_SCOPES[locale];
    let body: string;
    if (intent === 'social') {
      body = renderPhrase('social', phrases.social) ?? scopedText('social', locale);
    } else {
      body =
        renderPhrase('guidance', phrases.guidance, { supportedScopes: scopes }) ??
        withScopes(intent === 'unsupported_topic' ? 'unsupported' : 'guidance', locale);
    }
    const shortcuts = intent === 'social' ? [] : shortcutsFor(locale);
    const assistant = await this.deps.messages.create({
      conversationId: conversation.id,
      role: 'assistant',
      locale,
      contentText: body,
      structuredContent: {
        kind: intent === 'social' ? 'social' : 'guidance',
        intent,
        supportedScopes: scopes,
        ...(shortcuts.length > 0 ? { shortcuts } : {}),
      },
      confidence,
    });
    await this.deps.intentEvents.create({
      conversationId: conversation.id,
      messageId: assistant.id,
      intent,
      confidence,
      slots: {},
      outcome: 'clarify',
    });
    // social / capability_help / unsupported_topic 都清零连续澄清计数。
    const updated = await this.deps.conversations.update(conversation.id, {
      currentIntent: intent,
      state: 'listening',
      clarificationCount: 0,
    });
    return this.result(updated, locale, body, {
      intent,
      confidence,
      slots: { ...conversation.slotValues },
      missingSlots: [],
      choices: [],
      choiceReason: 'no_result',
      fallback: {
        mode: degraded ? 'rules' : 'none',
        code,
        reason: null,
        shortcuts,
      },
      degraded,
      toolName: null,
      structured: { kind: intent === 'social' ? 'social' : 'guidance', intent, supportedScopes: scopes },
    });
  }

  /**
   * Task 33 步骤 5：refine_choices。
   *  - 指令缺失/候选快照缺失/excludeChoiceIds 不是 candidateIds 子集 → 一次具体澄清，**不新检索**；
   *  - 合法 → 只在快照内确定性重筛，结果 ⊆ candidateIds；
   *  - 耗尽 → choices=[], choiceReason='refinement_exhausted', state=listening，用 guidance 询问放宽条件。
   */
  private async refineChoices(
    conversation: ConversationRecord,
    locale: AppLocale,
    refinement: RefinementInstruction | null,
    snapshot: ChoiceSnapshot | null,
    phrases: PhraseCandidates,
    confidence: number,
    degraded: boolean,
    code: string | null,
  ): Promise<ConversationTurnResult> {
    const invalid =
      snapshot === null ||
      refinement === null ||
      !isRefinementSubset(snapshot, refinement.excludeChoiceIds);

    if (invalid) {
      const clarificationCount = conversation.clarificationCount + 1;
      if (clarificationCount > MAX_CLARIFICATION_TURNS) {
        return this.humanFallback(
          conversation,
          locale,
          { mode: 'human', code: 'KTT_2201', reason: 'clarification_exhausted', degraded },
          { intent: 'refine_choices', confidence, slots: { ...conversation.slotValues }, clarificationCount },
        );
      }
      const question = scopedText('refineInvalid', locale);
      const assistant = await this.deps.messages.create({
        conversationId: conversation.id,
        role: 'assistant',
        locale,
        contentText: question,
        structuredContent: { kind: 'clarify', intent: 'refine_choices', reason: 'invalid_refinement' },
        confidence,
      });
      await this.deps.intentEvents.create({
        conversationId: conversation.id,
        messageId: assistant.id,
        intent: 'refine_choices',
        confidence,
        slots: {},
        outcome: 'clarify',
      });
      const updated = await this.deps.conversations.update(conversation.id, {
        currentIntent: 'refine_choices',
        state: 'clarifying',
        clarificationCount,
      });
      return this.result(updated, locale, question, {
        intent: 'refine_choices',
        confidence,
        slots: { ...conversation.slotValues },
        missingSlots: [],
        choices: [],
        choiceReason: 'refinement_invalid',
        fallback: { mode: degraded ? 'rules' : 'none', code, reason: 'invalid_refinement', shortcuts: [] },
        degraded,
        toolName: null,
        structured: { kind: 'clarify', intent: 'refine_choices', reason: 'invalid_refinement' },
      });
    }

    const applied = applyRefinement(snapshot, refinement);
    const views = snapshot.views ?? [];
    const viewsById = new Map(views.map((view) => [view.id, view]));
    const choiceViews = applied.ids.flatMap((id) => {
      const view = viewsById.get(id);
      return view ? [view] : [];
    });

    if (applied.reason === 'refinement_exhausted' || choiceViews.length === 0) {
      // 耗尽时给出可执行的下一步，而不是倾倒能力清单。
      const body = scopedText('refineExhausted', locale);
      const assistant = await this.deps.messages.create({
        conversationId: conversation.id,
        role: 'assistant',
        locale,
        contentText: body,
        structuredContent: {
          kind: 'guidance',
          intent: 'refine_choices',
          choiceReason: 'refinement_exhausted',
          choiceSnapshot: snapshot,
          supportedScopes: SUPPORTED_SCOPES[locale],
        },
        confidence,
      });
      await this.deps.intentEvents.create({
        conversationId: conversation.id,
        messageId: assistant.id,
        intent: 'refine_choices',
        confidence,
        slots: {},
        outcome: 'no_result',
      });
      const updated = await this.deps.conversations.update(conversation.id, {
        currentIntent: 'refine_choices',
        state: 'listening',
        clarificationCount: 0,
      });
      return this.result(updated, locale, body, {
        intent: 'refine_choices',
        confidence,
        slots: { ...conversation.slotValues },
        missingSlots: [],
        choices: [],
        choiceReason: 'refinement_exhausted',
        fallback: { mode: 'no_result', code: null, reason: 'refinement_exhausted', shortcuts: [] },
        degraded,
        toolName: null,
        structured: {
          kind: 'guidance',
          intent: 'refine_choices',
          choiceReason: 'refinement_exhausted',
          supportedScopes: SUPPORTED_SCOPES[locale],
        },
      });
    }

    const shownIds = new Set(snapshot.shownIds);
    for (const id of applied.ids) shownIds.add(id);
    const excludedIds = new Set(snapshot.excludedIds);
    for (const id of refinement.excludeChoiceIds) excludedIds.add(id);
    const nextSnapshot: ChoiceSnapshot = {
      ...snapshot,
      shownIds: [...shownIds],
      excludedIds: [...excludedIds].filter((id) => snapshot.candidateIds.includes(id)),
      views: snapshot.views,
    };

    const choiceReason: ChoiceReason = 'refinement';
    const body =
      renderPhrase('choices', phrases.choices, { count: choiceViews.length }) ??
      (choiceViews.length < MAX_CHOICE_COUNT
        ? text('insufficient', locale, choiceViews.length)
        : text('choices', locale, choiceViews.length));
    const assistant = await this.deps.messages.create({
      conversationId: conversation.id,
      role: 'assistant',
      locale,
      contentText: body,
      structuredContent: {
        kind: 'choices',
        intent: 'refine_choices',
        choiceReason,
        choices: choiceViews,
        choiceSnapshot: nextSnapshot,
      },
      confidence,
    });
    await this.deps.intentEvents.create({
      conversationId: conversation.id,
      messageId: assistant.id,
      intent: 'refine_choices',
      confidence,
      slots: {},
      outcome: 'choices',
    });
    const updated = await this.deps.conversations.update(conversation.id, {
      currentIntent: 'refine_choices',
      state: 'awaiting_choice',
      clarificationCount: 0,
    });
    return this.result(updated, locale, body, {
      intent: 'refine_choices',
      confidence,
      slots: { ...conversation.slotValues },
      missingSlots: [],
      choices: choiceViews,
      choiceReason,
      fallback: { mode: degraded ? 'rules' : 'none', code, reason: null, shortcuts: [] },
      degraded,
      toolName: null,
      structured: {
        kind: 'choices',
        intent: 'refine_choices',
        choiceReason,
        choices: choiceViews,
        choiceSnapshot: nextSnapshot,
      },
    });
  }

  /** 读取最近一次成功 choices 响应的候选快照；结构非法即视为无快照（安全回落）。 */
  private async loadChoiceSnapshot(conversationId: string): Promise<ChoiceSnapshot | null> {
    const recent = await this.deps.messages.listByConversation({ conversationId, limit: 8 });
    for (let index = recent.length - 1; index >= 0; index -= 1) {
      const message = recent[index];
      if (!message || message.role !== 'assistant') continue;
      const snapshot = readChoiceSnapshot(message.structuredContent.choiceSnapshot);
      if (snapshot) return snapshot;
    }
    return null;
  }

  /** 读取同意门控的记忆上下文；任何异常/超时都等价无记忆，绝不阻断对话（§8）。 */
  private async loadMemoryContext(
    conversation: ConversationRecord,
    locale: AppLocale,
  ): Promise<MemoryContext> {
    if (!this.deps.memoryPort) return { consentActive: false, profile: null, summaries: [] };
    try {
      return await this.deps.memoryPort.loadContext({
        visitorId: conversation.visitorId,
        conversationId: conversation.id,
        ...(conversation.currentIntent ? { intent: conversation.currentIntent } : {}),
        locale,
        summaryLimit: 2,
      });
    } catch {
      return { consentActive: false, profile: null, summaries: [] };
    }
  }

  /**
   * 记忆感知排序：装配 ConversationMemoryPort 时走 Port（同意门控的 L1 价格带软排序，
   * 排序前后候选 id 多重集合由 Port 断言）；Port 失败即回退工具原始候选，绝不阻断对话。
   * 未装配 Port 时保持既有 ConversationProfilePort + deterministicRank 行为。
   */
  private async rankCandidates(
    conversation: ConversationRecord,
    candidates: ChoiceCandidate[],
    memoryContext: MemoryContext,
    locale: AppLocale,
    intent: Intent,
    slots: Record<string, string | number | boolean | null>,
    text: string,
  ): Promise<ChoiceCandidate[]> {
    // v1.0.21：口头偏好（性价比高 / 高档）落到真实字段 price_band 做稳定分区排序；
    // 只影响顺序，不做过滤，也不会因此减少候选。
    const rawPreference = slots.pricePreference;
    const pricePreference =
      rawPreference === 'budget' || rawPreference === 'premium' ? rawPreference : null;
    const withPreference = (list: ChoiceCandidate[]): ChoiceCandidate[] =>
      pricePreference ? applyPricePreference(list, pricePreference) : list;

    if (this.deps.memoryPort) {
      try {
        return withPreference(
          await this.deps.memoryPort.rankCandidates({
            candidates,
            profile: memoryContext.consentActive ? memoryContext.profile : null,
            currentRequest: { locale, intent, text, slots },
          }),
        );
      } catch {
        return withPreference(candidates);
      }
    }
    const legacyProfile = this.deps.profile
      ? await this.deps.profile.load(conversation.visitorId)
      : null;
    return withPreference(deterministicRank(candidates, legacyProfile));
  }

  private async transcriptConfirmation(
    conversation: ConversationRecord,
    locale: AppLocale,
    intent: Intent,
    confidence: number,
    slots: Record<string, string | number | boolean | null>,
    transcript: string,
  ): Promise<ConversationTurnResult> {
    const body = text('confirmTranscript', locale) + ' ' + transcript;
    const assistant = await this.deps.messages.create({
      conversationId: conversation.id,
      role: 'assistant',
      locale,
      contentText: body,
      structuredContent: { kind: 'transcript_confirmation', transcript, intent },
      confidence,
    });
    await this.deps.intentEvents.create({
      conversationId: conversation.id,
      messageId: assistant.id,
      intent,
      confidence,
      slots,
      outcome: 'clarify',
    });
    const updated = await this.deps.conversations.update(conversation.id, {
      currentIntent: intent,
      state: 'clarifying',
      slotValues: slots,
    });
    return this.result(updated, locale, body, {
      intent,
      confidence,
      slots,
      missingSlots: [],
      choices: [],
      choiceReason: 'no_result',
      fallback: { mode: 'none', code: null, reason: 'asr_confirm', shortcuts: [] },
      degraded: false,
      toolName: null,
      structured: { kind: 'transcript_confirmation', transcript, intent },
    });
  }

  private async humanFallback(
    conversation: ConversationRecord,
    locale: AppLocale,
    fallback: { mode: FallbackMode; code: string | null; reason: string | null; degraded: boolean },
    override: {
      intent?: Intent;
      confidence?: number;
      slots?: Record<string, string | number | boolean | null>;
      clarificationCount?: number;
    } = {},
  ): Promise<ConversationTurnResult> {
    const shortcuts = shortcutsFor(locale);
    const body = fallback.mode === 'human' ? text('human', locale) : text('shortcuts', locale);
    const intent = override.intent ?? null;
    const confidence = override.confidence ?? 0;
    const slots = override.slots ?? { ...conversation.slotValues };
    const assistant = await this.deps.messages.create({
      conversationId: conversation.id,
      role: 'assistant',
      locale,
      contentText: body,
      structuredContent: {
        kind: 'fallback',
        shortcuts,
        reason: fallback.reason,
        code: fallback.code,
      },
      confidence,
    });
    if (intent) {
      await this.deps.intentEvents.create({
        conversationId: conversation.id,
        messageId: assistant.id,
        intent,
        confidence,
        slots,
        outcome: 'fallback' satisfies IntentOutcome,
      });
    }
    const updated = await this.deps.conversations.update(conversation.id, {
      currentIntent: intent,
      state: 'human_fallback',
      status: 'human_fallback',
      slotValues: slots,
      ...(override.clarificationCount !== undefined
        ? { clarificationCount: override.clarificationCount }
        : {}),
    });
    return this.result(updated, locale, body, {
      intent,
      confidence,
      slots,
      missingSlots: [],
      choices: [],
      choiceReason: 'no_result',
      fallback: { mode: fallback.mode, code: fallback.code, reason: fallback.reason, shortcuts },
      degraded: fallback.degraded,
      toolName: null,
      structured: { kind: 'fallback', shortcuts, reason: fallback.reason, code: fallback.code },
    });
  }

  /**
   * 智能层 v1 §6.5：只在对「值得解释」的候选轮调用 Grounded Composer。
   * shadow 模式只记录元数据、不改变用户可见文本；任何失败都回退模板。
   */
  private async composeChoiceText(input: {
    conversation: ConversationRecord;
    locale: AppLocale;
    userText: string;
    intent: Intent;
    candidates: ChoiceCandidate[];
    baseBody: string;
    forceCompare?: boolean;
  }): Promise<{ body: string; meta: Record<string, unknown> | null }> {
    const composer = this.deps.composer ?? null;
    const mode = this.deps.composerMode ?? 'off';
    if (!composer || mode === 'off') return { body: input.baseBody, meta: null };
    if (
      input.forceCompare !== true &&
      !shouldComposeForCandidates({ intent: input.intent, text: input.userText, candidates: input.candidates })
    ) {
      return { body: input.baseBody, meta: null };
    }
    if (mode === 'shadow' && !stableShadowSample(input.conversation.id, this.deps.shadowSamplePermille ?? 0)) {
      return { body: input.baseBody, meta: null };
    }

    const facts = buildGroundedFacts(input.candidates);
    const comparisons = buildGroundedComparisons(input.candidates);
    const outcome = await composer.compose({
      locale: input.locale,
      userRequest: input.userText,
      candidates: input.candidates,
      facts,
      comparisons,
    });
    if (!outcome.result) {
      return {
        body: input.baseBody,
        meta: {
          composeMode: mode,
          modelName: outcome.meta.modelName,
          latencyMs: outcome.meta.latencyMs,
          validationOutcome: outcome.meta.failureClass ?? 'no_result',
        },
      };
    }
    const validation = validateGroundedComposeResult({
      result: outcome.result,
      facts,
      comparisons,
      candidates: input.candidates,
      locale: input.locale,
    });
    if (!validation.ok) {
      return {
        body: input.baseBody,
        meta: {
          composeMode: mode,
          modelName: outcome.meta.modelName,
          latencyMs: outcome.meta.latencyMs,
          validationOutcome: validation.code,
        },
      };
    }
    const composedText = outcome.result.sentences.join(' ').trim();
    if (composedText.length === 0) {
      return {
        body: input.baseBody,
        meta: { composeMode: mode, modelName: outcome.meta.modelName, latencyMs: outcome.meta.latencyMs, validationOutcome: 'empty' },
      };
    }
    return {
      body: mode === 'on' ? composedText : input.baseBody,
      meta: {
        composeMode: mode,
        promptVersion: outcome.meta.promptVersion,
        modelName: outcome.meta.modelName,
        latencyMs: outcome.meta.latencyMs,
        validationOutcome: 'ok',
        evidenceFactIds: facts.slice(0, 8).map((fact) => fact.factId),
        comparisonIds: comparisons.map((comparison) => comparison.comparisonId),
      },
    };
  }

  /**
   * 非检索类意图的确定性指引：不调工具、不建单、不改业务状态，只告诉用户下一步去哪。
   * 这类意图（查订单/翻译/打电话/取消叫车）原来会走进候选检索，必然 no_result。
   */
  private async nonSearchGuidance(
    conversation: ConversationRecord,
    locale: AppLocale,
    intent: Intent,
    slots: Record<string, string | number | boolean | null>,
    confidence: number,
    degraded: boolean,
    key: string,
  ): Promise<ConversationTurnResult> {
    const body = text(key, locale);
    const assistant = await this.deps.messages.create({
      conversationId: conversation.id,
      role: 'assistant',
      locale,
      contentText: body,
      structuredContent: { kind: 'guidance_action', intent },
      confidence,
    });
    await this.deps.intentEvents.create({
      conversationId: conversation.id,
      messageId: assistant.id,
      intent,
      confidence,
      slots,
      outcome: 'fulfilled',
    });
    const updated = await this.deps.conversations.update(conversation.id, {
      currentIntent: intent,
      state: 'completed',
      status: 'completed',
      endedAt: this.deps.clock.now(),
      slotValues: slots,
    });
    return this.result(updated, locale, body, {
      intent,
      confidence,
      slots,
      missingSlots: [],
      choices: [],
      choiceReason: 'no_result',
      fallback: { mode: 'none', code: null, reason: null, shortcuts: [] },
      degraded,
      toolName: null,
      structured: { kind: 'guidance_action', intent },
    });
  }

  private result(
    conversation: ConversationRecord,
    locale: AppLocale,
    body: string,
    view: {
      intent: Intent | null;
      confidence: number;
      slots: Record<string, string | number | boolean | null>;
      missingSlots: string[];
      choices: AssistantChoiceView[];
      choiceReason: ChoiceReason;
      fallback: {
        mode: FallbackMode;
        code: string | null;
        reason: string | null;
        shortcuts: Shortcut[];
      };
      degraded: boolean;
      toolName: string | null;
      structured: Record<string, unknown>;
    },
  ): ConversationTurnResult {
    // Need 是编排层快照：此处仅生成草稿与安全 handoff，不触碰任何领域写接口。
    const mapped = view.intent === null ? null : mapIntentToNeed({ intent: view.intent, slots: view.slots, locale });
    const need = mapped !== null && mapped.ok ? mapped.need : null;
    const handoff =
      mapped !== null && mapped.ok && view.missingSlots.length === 0 ? mapped.handoff : null;

    return {
      conversationId: conversation.id,
      need,
      handoff,
      state: conversation.state,
      message: { role: 'assistant', locale, text: body, structured: view.structured },
      intent: view.intent,
      confidence: view.confidence,
      slots: view.slots,
      missingSlots: view.missingSlots,
      choices: view.choices,
      choiceReason: view.choiceReason,
      fallback: view.fallback,
      degraded: view.degraded,
      toolName: view.toolName,
      requiresTranscriptConfirmation: view.structured.kind === 'transcript_confirmation',
    };
  }
}
