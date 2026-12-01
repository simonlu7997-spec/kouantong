/**
 * 单元测试：一视口最多一条广告的仲裁（ARCH_SPEC_redesign_v2 §7.8）
 *
 * 覆盖：首条进入即显示；第二条进入保持隐藏；第一条离开并持续 300ms 后才轮到第二条；
 * 第一条在宽限期内回到视口则取消释放；卸载等价于离开视口。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerAdSlot, resetAdArbiter } from '../src/lib/ad-arbiter.ts';

beforeEach(() => {
  resetAdArbiter();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  resetAdArbiter();
});

describe('ad-arbiter', () => {
  it('首条进入视口立即显示，第二条保持隐藏', () => {
    const a = vi.fn();
    const b = vi.fn();
    const first = registerAdSlot('ad-1', a);
    const second = registerAdSlot('ad-2', b);

    first.setIntersecting(true);
    second.setIntersecting(true);

    expect(a).toHaveBeenLastCalledWith(true);
    expect(b).toHaveBeenLastCalledWith(false);
  });

  it('第一条离开 300ms 后第二条才显示', () => {
    const a = vi.fn();
    const b = vi.fn();
    const first = registerAdSlot('ad-1', a);
    const second = registerAdSlot('ad-2', b);

    first.setIntersecting(true);
    second.setIntersecting(true);

    first.setIntersecting(false);
    vi.advanceTimersByTime(299);
    expect(b).toHaveBeenLastCalledWith(false);

    vi.advanceTimersByTime(1);
    expect(b).toHaveBeenLastCalledWith(true);
  });

  it('宽限期内第一条回到视口则取消释放', () => {
    const a = vi.fn();
    const b = vi.fn();
    const first = registerAdSlot('ad-1', a);
    const second = registerAdSlot('ad-2', b);

    first.setIntersecting(true);
    second.setIntersecting(true);
    first.setIntersecting(false);
    vi.advanceTimersByTime(200);
    first.setIntersecting(true);
    vi.advanceTimersByTime(500);

    expect(b).toHaveBeenLastCalledWith(false);
    expect(a).toHaveBeenLastCalledWith(true);
  });

  it('第一条卸载后第二条接管', () => {
    const a = vi.fn();
    const b = vi.fn();
    const first = registerAdSlot('ad-1', a);
    const second = registerAdSlot('ad-2', b);

    first.setIntersecting(true);
    second.setIntersecting(true);
    first.dispose();

    expect(b).toHaveBeenLastCalledWith(true);
  });

  it('没有其它广告时首条离开不会误触发显示', () => {
    const a = vi.fn();
    const first = registerAdSlot('ad-1', a);
    first.setIntersecting(true);
    first.setIntersecting(false);
    vi.advanceTimersByTime(400);
    expect(a).toHaveBeenCalledTimes(1);
  });
});
