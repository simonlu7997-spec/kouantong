/**
 * @ktt/h5 —— 面向访客的三语 H5 客户端（ARCH_SPEC §4.1 #1 / Task 20）。
 */
export const H5_APP_NAME = 'kouantong-h5';
export const SUPPORTED_LOCALES = ['zh-CN', 'ru-RU', 'kk-KZ'] as const;
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

export const H5_BUSINESS_CARDS = ['hotel', 'shopping', 'food', 'leisure'] as const;
export type H5BusinessCard = (typeof H5_BUSINESS_CARDS)[number];

/** H5 依赖的 §7.3 接口路径（供联调/E2E 断言） */
export const H5_API_PATHS = {
  anonymousSession: '/api/v1/sessions/anonymous',
  conversations: '/api/v1/conversations',
  conversationMessages: (id: string) => '/api/v1/conversations/' + id + '/messages',
  voiceTranscriptions: '/api/v1/voice/transcriptions',
  hotelAvailability: '/api/v1/hotels/availability',
  hotelOrders: '/api/v1/hotel-orders',
  hotelOrder: (id: string) => '/api/v1/hotel-orders/' + id,
  shoppingRequests: '/api/v1/shopping/requests',
  shoppingSearch: (id: string) => '/api/v1/shopping/requests/' + id + '/search',
  shoppingSelect: (id: string) => '/api/v1/shopping/requests/' + id + '/select',
  shoppingOrder: (id: string) => '/api/v1/shopping-orders/' + id,
  leads: '/api/v1/leads',
} as const;
