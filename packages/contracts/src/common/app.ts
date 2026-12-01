/**
 * @ktt/contracts / common / app —— H5 重构 v2 共享常量（ARCH_SPEC_redesign_v2 §2 / §6.1）
 *
 * 五屏 Shell 与推广投放的状态/位置，作为「唯一事实来源」集中于此：
 * 前端路由、后端 DDL 枚举、推广 API 都从这里引用，禁止三处各写一套字面量。
 */
import { z } from 'zod';

/** 五屏（设计稿 screen 名，与路由一一对应）。 */
export const H5_SCREENS = ['home', 'chat', 'stay', 'shop', 'ride'] as const;
export const h5ScreenSchema = z.enum(H5_SCREENS);
export type H5Screen = z.infer<typeof h5ScreenSchema>;

/** 五屏路由（固定顺序 = 底部五宫格顺序）。 */
export const H5_ROUTES = {
  home: '/',
  chat: '/chat',
  stay: '/stay',
  shop: '/shop',
  ride: '/ride',
} as const;
export type H5Route = (typeof H5_ROUTES)[keyof typeof H5_ROUTES];

/** 底部五宫格（顺序即展示顺序，不得按屏幕变化）。 */
export const H5_TABS = [
  { key: 'home', label: '首页' },
  { key: 'stay', label: '吃住' },
  { key: 'chat', label: '小二哥' },
  { key: 'shop', label: '代搜' },
  { key: 'ride', label: '出行' },
] as const;

/** 推广投放位（§6.1 promotion_placement 枚举）。 */
export const PROMOTION_PLACEMENTS = [
  'HOME_BANNER',
  'HOME_NEARBY_SLOT_3',
  'CHAT_INLINE',
  'STAY_LIST_SLOT_3',
  'SHOP_RESULTS_FOOTER',
  'RIDE_FOOTER',
] as const;
export const promotionPlacementSchema = z.enum(PROMOTION_PLACEMENTS);
export type PromotionPlacement = z.infer<typeof promotionPlacementSchema>;

/** 推广状态（§6.1 promotion_status 枚举）。 */
export const PROMOTION_STATUSES = ['draft', 'scheduled', 'active', 'paused', 'archived'] as const;
export const promotionStatusSchema = z.enum(PROMOTION_STATUSES);
export type PromotionStatus = z.infer<typeof promotionStatusSchema>;

/** 站内跳转目标：五屏 + 可选 query（不承载任意 URL，落点可枚举）。 */
export const appTargetSchema = z.object({
  screen: h5ScreenSchema,
  query: z.record(z.string(), z.string()).optional(),
});
export type AppTarget = z.infer<typeof appTargetSchema>;

/** 推广落地目标类型（§6.1 promotion_target_type 枚举）。 */
export const PROMOTION_TARGET_TYPES = ['external_url', 'app_target'] as const;
export const promotionTargetTypeSchema = z.enum(PROMOTION_TARGET_TYPES);
export type PromotionTargetType = z.infer<typeof promotionTargetTypeSchema>;
