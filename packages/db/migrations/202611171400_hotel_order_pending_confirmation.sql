-- P0-08：到店现付需要「未支付、待商家确认」的独立状态。
-- 现有枚举只有 paid（已支付），复用它会造成虚假支付事实。
-- PostgreSQL 允许事务内 ADD VALUE，但同事务不能使用新值；索引调整放在下一个迁移。
ALTER TYPE hotel_order_status ADD VALUE IF NOT EXISTS 'pending_merchant_confirmation';
