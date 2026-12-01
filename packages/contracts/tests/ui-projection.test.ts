/**
 * UI 阶段投影测试（Phase 3）。
 * 重点：expired 必须是一等状态，绝不归入 failed；四域分别映射。
 */
import { describe, expect, it } from 'vitest';
import {
  expiredCopyZh,
  projectHotelOrderPhase,
  projectRidePhase,
  projectShoppingOrderPhase,
  projectTaskPhase,
} from '../src/need/ui-projection.ts';

describe('UiTaskPhase 投影', () => {
  it('住宿：待支付需要用户动作，已完成/已退款归 completed', () => {
    expect(projectHotelOrderPhase('pending_payment')).toBe('needs_user_action');
    expect(projectHotelOrderPhase('merchant_confirmed')).toBe('in_progress');
    expect(projectHotelOrderPhase('completed')).toBe('completed');
    expect(projectHotelOrderPhase('refunded')).toBe('completed');
    expect(projectHotelOrderPhase('cancelled')).toBe('cancelled');
  });

  it('代搜：待取货需要用户动作，已送达 completed', () => {
    expect(projectShoppingOrderPhase('pending_quote')).toBe('needs_user_action');
    expect(projectShoppingOrderPhase('ready_for_pickup')).toBe('needs_user_action');
    expect(projectShoppingOrderPhase('shipped_to_merchant')).toBe('in_progress');
    expect(projectShoppingOrderPhase('delivered')).toBe('completed');
  });

  it('叫车：contacted 需要用户动作，closed 完成', () => {
    expect(projectRidePhase('open')).toBe('in_progress');
    expect(projectRidePhase('contacted')).toBe('needs_user_action');
    expect(projectRidePhase('closed')).toBe('completed');
    expect(projectRidePhase('cancelled')).toBe('cancelled');
  });

  it('expired 是一等状态，不等于 failed', () => {
    expect(projectHotelOrderPhase('expired')).toBe('expired');
    expect(projectShoppingOrderPhase('expired')).toBe('expired');
    expect(projectRidePhase('expired')).toBe('expired');
    for (const phase of [
      projectHotelOrderPhase('expired'),
      projectShoppingOrderPhase('expired'),
      projectRidePhase('expired'),
    ]) {
      expect(phase).not.toBe('failed');
    }
  });

  it('未知状态收敛为 in_progress（纯函数必须是全函数）', () => {
    expect(projectHotelOrderPhase('some_new_status')).toBe('in_progress');
    expect(projectRidePhase('')).toBe('in_progress');
  });

  it('统一入口按领域分派', () => {
    expect(projectTaskPhase('hotel', 'expired')).toBe('expired');
    expect(projectTaskPhase('shopping', 'ready_for_pickup')).toBe('needs_user_action');
    expect(projectTaskPhase('ride', 'closed')).toBe('completed');
  });

  it('超时文案按领域定制，不共用', () => {
    const hotel = expiredCopyZh('hotel');
    const shopping = expiredCopyZh('shopping');
    const ride = expiredCopyZh('ride');
    expect(new Set([hotel, shopping, ride]).size).toBe(3);
    expect(ride).toContain('司机');
  });
});
