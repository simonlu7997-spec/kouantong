/**
 * @ktt/domain-conversation / application / confirmation-text —— 代搜确认文案的本地化渲染。
 *
 * 分层（P3-4）：领域层（domain/）只产出结构化数据与解析，不依赖 @ktt/i18n 的 ICU 渲染；
 * 需要三语文案的渲染放在应用层，避免领域包反向依赖表现层。
 */
import { translate, type Locale } from '@ktt/i18n';
import {
  SHOPPING_CONFIRMATION_KIND,
  type RenderedShoppingConfirmation,
  type ShoppingConfirmationInput,
} from '../domain/confirmation.ts';

function yuan(fen: number): string {
  return (fen / 100).toFixed(2);
}

/** 渲染多行结构化确认：需求摘要（品类/规格/预算/数量）+ 报价区间 + 预计联系时间。 */
export function renderShoppingConfirmation(
  locale: Locale,
  input: ShoppingConfirmationInput,
): RenderedShoppingConfirmation {
  const t = (
    key: string,
    values: Record<string, string | number | boolean | null | undefined> = {},
  ): string => translate(locale, key, values);
  const separator = t('confirm.fieldSeparator');
  const field = (label: string, value: string): string => label + separator + value;
  const unspecified = t('confirm.unspecified');

  const budgetText =
    input.budgetMaxFen === null
      ? unspecified
      : t('confirm.budgetWithin', { amount: yuan(input.budgetMaxFen) });
  const pricePending = input.priceMinFen === null || input.priceMaxFen === null;
  const priceText = pricePending
    ? t('confirm.priceRangePending')
    : t('confirm.priceRangeValue', {
        min: yuan(input.priceMinFen as number),
        max: yuan(input.priceMaxFen as number),
      });

  const contactHours = Math.max(1, Math.ceil(input.contactWindowMinutes / 60));

  const lines = [
    t('confirm.title'),
    t('confirm.summaryTitle'),
    field(t('confirm.item'), input.item ?? unspecified),
    field(t('confirm.spec'), input.specification ?? unspecified),
    field(t('confirm.budget'), budgetText),
    field(t('confirm.quantity'), input.quantity === null ? unspecified : String(input.quantity)),
    field(t('confirm.priceRangeTitle'), priceText),
    field(t('confirm.contactTitle'), t('confirm.contactWithin', { hours: contactHours })),
    field(t('confirm.requestNoLabel'), input.requestNo),
    field(t('confirm.statusLabel'), t('confirm.status.searching')),
  ];

  return {
    text: lines.join('\n'),
    structured: {
      kind: SHOPPING_CONFIRMATION_KIND,
      requestId: input.requestId,
      requestNo: input.requestNo,
      status: input.status,
      priceMinFen: input.priceMinFen,
      priceMaxFen: input.priceMaxFen,
      pricePending,
      contactWindowMinutes: input.contactWindowMinutes,
      reused: input.reused,
    },
  };
}
