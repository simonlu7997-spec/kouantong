/**
 * @ktt/domain-payment / domain / payment-no —— 商户支付单号生成（可读 + 唯一）。
 */
import type { PaymentPurpose } from '../ports/index.ts';

const PURPOSE_PREFIX: Record<PaymentPurpose, string> = {
  hotel_room: 'HT',
  shopping_goods_service: 'SP',
};

/** 例：HT202610081200-A1B2C3D4。 */
export function generatePaymentNo(purpose: PaymentPurpose, at: Date, randomHex: string): string {
  const stamp =
    String(at.getUTCFullYear()) +
    String(at.getUTCMonth() + 1).padStart(2, '0') +
    String(at.getUTCDate()).padStart(2, '0') +
    String(at.getUTCHours()).padStart(2, '0') +
    String(at.getUTCMinutes()).padStart(2, '0');
  return PURPOSE_PREFIX[purpose] + stamp + '-' + randomHex.toUpperCase().slice(0, 8);
}

export function refundRequestNo(paymentNo: string, sequence = 1): string {
  return 'RF' + paymentNo.replace(/-/g, '').slice(0, 24) + String(sequence);
}
