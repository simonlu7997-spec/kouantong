-- 回填修正：STANDARD 方案默认沿用既有在线支付流程。
-- 首次迁移曾把回填方案写成 pay_at_hotel，与「行为与旧接口一致」的目标相反；
-- 本迁移只收敛回填出来的 STANDARD 行，不影响商家后续手工配置的方案。
UPDATE hotel_rate_plans
SET payment_mode = 'online_split',
    updated_at = now()
WHERE code = 'STANDARD'
  AND payment_mode = 'pay_at_hotel';
