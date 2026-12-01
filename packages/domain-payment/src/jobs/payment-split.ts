/**
 * @ktt/domain-payment / jobs / payment-split —— 分账任务 handler（ARCH_SPEC Task 11 / §10.5）
 * handler 只调用领域服务；入队去重由 job_queue 的 uq_job_dedupe_active 保证。
 */
import type { ClaimedJob, JobHandler } from '@ktt/jobs';
import { PAYMENT_SPLIT_JOB_TYPE, type PaymentService } from '../application/payment-service.ts';

export { PAYMENT_SPLIT_JOB_TYPE };

export function createPaymentSplitHandler(service: PaymentService): JobHandler {
  return async (payload: unknown, _job: ClaimedJob): Promise<void> => {
    const paymentId = payload && typeof payload === 'object' ? (payload as { paymentId?: unknown }).paymentId : undefined;
    if (typeof paymentId !== 'string' || paymentId.length === 0) {
      throw new Error('payment_split: missing paymentId');
    }
    await service.executeSplit({ paymentId });
  };
}
