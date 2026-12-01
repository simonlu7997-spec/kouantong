/**
 * @ktt/domain-conversation / domain / merchant-search-shadow —— 新旧路由差异影子记录。
 *
 * 依据：docs/OPENCLAW_AI_NATIVE_MERCHANT_SEARCH_IMPLEMENTATION_TASK.md §11（shadow）
 *      与 §10（指标脱敏要求）。
 *
 * shadow 模式的产品语义：**执行新解析，但不改变任何用户可见结果**，只把
 * 「旧链路会怎么理解」与「新链路解析成什么」的差异落成脱敏记录，作为灰度依据。
 *
 * 脱敏硬约束：
 *  - 不写用户原话、不写完整/部分商户名、不写手机号、地址、经纬度；
 *  - 只写受控枚举、受控代码、布尔值与计数（长度/数量）；
 *  - conversationId 为内部 UUID，与既有 xiaoerShadow 记录口径一致。
 */
import { routeMerchantSearchSemantics } from './merchant-search-semantics.ts';
import type { MatchSource, MerchantDomain } from './merchant-search-semantics.ts';

export type ShadowSearchIntent = 'find_hotel' | 'find_food' | 'find_leisure';
export type ShadowLocale = 'zh-CN' | 'ru-RU' | 'kk-KZ';

/** 新旧差异分类：直接用于聚合「query 被误当店名」的比例。 */
export type MerchantSearchDiffKind =
  | 'unchanged_name' // 旧当店名，新也判定为店名
  | 'name_to_category' // 旧当店名，新判定为品类/菜系
  | 'name_to_offering' // 旧当店名，新判定为房型/菜品/服务项目
  | 'name_to_attribute' // 旧当店名，新判定为纯属性条件（清真/人数/包间…）
  | 'mixed' // 新链路同时产出多类实体
  | 'new_no_match'; // 旧无 query、新也无实体（纯浏览）

export interface MerchantSearchShadowRecord {
  conversationId: string;
  intent: ShadowSearchIntent;
  locale: ShadowLocale;
  domain: MerchantDomain;
  /** 旧链路解释（query 非空即按店名 ILIKE）。 */
  legacy: {
    treatedAsMerchantName: boolean;
    queryLength: number;
  };
  /** 新链路解析结果：全部受控枚举/代码/计数。 */
  semantic: {
    entityTypes: MatchSource[];
    categoryCodes: string[];
    offeringTermCount: number;
    hardFilterKeys: string[];
    consumedQuery: boolean;
    degraded: boolean;
  };
  diffKind: MerchantSearchDiffKind;
}

/**
 * 何时产出影子记录：
 *  - shadow 模式：纯观测；
 *  - on 模式但未全量：灰度期间仍需要指标来驱动升档/回滚。
 * 若灰度时不采样，自动放量将永远拿不到指标、卡在 0%。
 */
export function shouldEmitMerchantSearchShadow(
  mode: 'off' | 'shadow' | 'on',
  permille: number,
): boolean {
  if (mode === 'shadow') return true;
  return mode === 'on' && permille < 1000;
}

export interface MerchantSearchShadowInput {
  conversationId: string;
  intent: ShadowSearchIntent;
  locale: ShadowLocale;
  domain: MerchantDomain;
  /** 模型给出的 query（未被修改的原文只用于解析，不落记录）。 */
  query: string | null;
  /** 用户原话（同样只用于解析，不落记录）。 */
  text: string | null;
}

function entityTypesOf(slots: Record<string, string | number | boolean>): MatchSource[] {
  const types: MatchSource[] = [];
  if (slots.merchantName !== undefined) types.push('merchant_name');
  if (slots.categoryCodes !== undefined || slots.featureTagsAny !== undefined) types.push('category');
  if (slots.offeringTerms !== undefined) types.push('offering');
  for (const key of ['halal', 'partySize', 'privateRoom', 'parkingTag', 'openNow', 'language', 'area']) {
    if (slots[key] !== undefined) {
      types.push('attribute');
      break;
    }
  }
  return types;
}

const HARD_FILTER_KEYS = ['halal', 'partySize', 'privateRoom', 'parkingTag', 'openNow', 'language', 'area', 'priceMaxFen'];

function diffKindOf(
  legacyTreatedAsName: boolean,
  entityTypes: MatchSource[],
): MerchantSearchDiffKind {
  const hasName = entityTypes.includes('merchant_name');
  const hasCategory = entityTypes.includes('category');
  const hasOffering = entityTypes.includes('offering');
  const hasAttribute = entityTypes.includes('attribute');
  const semanticTypes = entityTypes.filter((type) => type !== 'merchant_name');

  if (!legacyTreatedAsName && semanticTypes.length === 0) return 'new_no_match';
  if (legacyTreatedAsName && hasName) return 'unchanged_name';
  if (semanticTypes.length > 1) return 'mixed';
  if (hasOffering) return 'name_to_offering';
  if (hasCategory) return 'name_to_category';
  if (hasAttribute) return 'name_to_attribute';
  return 'new_no_match';
}

/**
 * 生成一条脱敏影子记录。纯函数：不做 IO、不改任何状态。
 * 解析失败时 degraded=true，其余字段保持保守值，绝不影响主流程。
 */
export function buildMerchantSearchShadowRecord(
  input: MerchantSearchShadowInput,
): MerchantSearchShadowRecord {
  const query = (input.query ?? '').trim();
  const legacyTreatedAsName = query.length > 0;

  let entityTypes: MatchSource[] = [];
  let categoryCodes: string[] = [];
  let offeringTermCount = 0;
  let hardFilterKeys: string[] = [];
  let consumedQuery = false;
  let degraded = false;

  try {
    const routed = routeMerchantSearchSemantics({
      domain: input.domain,
      term: query.length > 0 ? query : (input.text ?? ''),
      text: input.text ?? query,
    });
    entityTypes = entityTypesOf(routed.slots);
    const codes = String(routed.slots.categoryCodes ?? routed.slots.featureTagsAny ?? '');
    categoryCodes = codes.length > 0 ? codes.split('、').filter((code) => code.length > 0) : [];
    offeringTermCount = String(routed.slots.offeringTerms ?? '')
      .split('、')
      .filter((term) => term.length > 0).length;
    hardFilterKeys = HARD_FILTER_KEYS.filter((key) => routed.slots[key] !== undefined);
    consumedQuery = routed.consumedTerm;
  } catch {
    degraded = true;
  }

  return {
    conversationId: input.conversationId,
    intent: input.intent,
    locale: input.locale,
    domain: input.domain,
    legacy: {
      treatedAsMerchantName: legacyTreatedAsName,
      queryLength: query.length,
    },
    semantic: {
      entityTypes,
      categoryCodes,
      offeringTermCount,
      hardFilterKeys,
      consumedQuery,
      degraded,
    },
    diffKind: diffKindOf(legacyTreatedAsName, entityTypes),
  };
}
