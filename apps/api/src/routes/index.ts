import { API_BASE_PATH } from '@ktt/contracts';
import type { AppFastify } from '../bootstrap/types.ts';
import type { HealthDeps } from './health.ts';
import { registerHealthRoutes } from './health.ts';
import type { AuthRouteDeps } from './auth.ts';
import { registerAuthRoutes } from './auth.ts';
import type { MerchantRouteDeps } from './merchant.ts';
import { registerMerchantRoutes } from './merchant.ts';
import type { AdminRouteDeps } from './admin.ts';
import { registerAdminRoutes } from './admin.ts';
import type { PublicCatalogRouteDeps } from './public-catalog.ts';
import { registerPublicCatalogRoutes } from './public-catalog.ts';
import type { MerchantHotelRouteDeps } from './merchant-hotel.ts';
import { registerMerchantHotelRoutes } from './merchant-hotel.ts';
import type { MerchantHotelOrderRouteDeps } from './merchant-hotel-orders.ts';
import { registerMerchantHotelOrderRoutes } from './merchant-hotel-orders.ts';
import type { HotelOrderRouteDeps } from './hotel-orders.ts';
import { registerHotelOrderRoutes } from './hotel-orders.ts';
import type { WebhookRouteDeps } from './webhooks.ts';
import { registerWebhookRoutes } from './webhooks.ts';
import type { ShoppingRouteDeps } from './shopping.ts';
import { registerShoppingRoutes } from './shopping.ts';
import type { MerchantShoppingRouteDeps } from './merchant-shopping.ts';
import { registerMerchantShoppingRoutes } from './merchant-shopping.ts';
import type { LeadRouteDeps } from './leads.ts';
import { registerLeadRoutes } from './leads.ts';
import type { AnalyticsRouteDeps } from './analytics.ts';
import { registerAnalyticsRoutes } from './analytics.ts';
import type { ConversationRouteDeps } from './conversations.ts';
import { registerConversationRoutes } from './conversations.ts';
import type { VoiceRouteDeps } from './voice.ts';
import type { SpeechGatewayRouteDeps } from './speech-gateway.ts';
import { registerSpeechGatewayRoutes } from './speech-gateway.ts';
import { registerVoiceRoutes } from './voice.ts';
import type { HotelAvailabilityRouteDeps } from './hotels.ts';
import { registerHotelAvailabilityRoutes } from './hotels.ts';
import type { MemoryRouteDeps } from './memories.ts';
import { registerMemoryRoutes } from './memories.ts';
import type { RideRouteDeps } from './ride.ts';
import { registerRideRoutes } from './ride.ts';
import type { HomeRouteDeps } from './home.ts';
import { registerHomeRoutes } from './home.ts';
import type { OrdersRouteDeps } from './orders.ts';
import { registerOrdersRoutes } from './orders.ts';
import type { MeRouteDeps } from './me.ts';
import { registerMeRoutes } from './me.ts';
import type { AdviceRouteDeps } from './advice.ts';
import { registerAdviceRoutes } from './advice.ts';

export interface RouteDeps {
  health: HealthDeps;
  auth: AuthRouteDeps;
  merchant: MerchantRouteDeps;
  admin: AdminRouteDeps;
  publicCatalog: PublicCatalogRouteDeps;
  hotels: HotelAvailabilityRouteDeps;
  merchantHotel: MerchantHotelRouteDeps;
  merchantHotelOrders: MerchantHotelOrderRouteDeps;
  hotelOrders: HotelOrderRouteDeps;
  shopping: ShoppingRouteDeps;
  merchantShopping: MerchantShoppingRouteDeps;
  leads: LeadRouteDeps;
  analytics: AnalyticsRouteDeps;
  conversation: ConversationRouteDeps;
  voice: VoiceRouteDeps;
  speechGateway: SpeechGatewayRouteDeps;
  webhooks: WebhookRouteDeps;
  memory: MemoryRouteDeps;
  ride: RideRouteDeps;
  home: HomeRouteDeps;
  orders: OrdersRouteDeps;
  me: MeRouteDeps;
  advice: AdviceRouteDeps;
}

export async function registerRoutes(app: AppFastify, deps: RouteDeps): Promise<void> {
  // 探针与 webhook 不挂 /api/v1（ARCH_SPEC §7.1 通用协议；见 packages/contracts isUnprefixedPath）。
  await registerHealthRoutes(app, deps.health);
  await registerWebhookRoutes(app, deps.webhooks);

  // 其余业务接口统一挂载在 Base URL /api/v1 下（ARCH_SPEC §7.1）。
  await app.register(
    async (instance) => {
      const scoped = instance as unknown as AppFastify;
      await registerAuthRoutes(scoped, deps.auth);
      await registerMerchantRoutes(scoped, deps.merchant);
      await registerAdminRoutes(scoped, deps.admin);
      await registerPublicCatalogRoutes(scoped, deps.publicCatalog);
      await registerHotelAvailabilityRoutes(scoped, deps.hotels);
      await registerMerchantHotelRoutes(scoped, deps.merchantHotel);
      await registerMerchantHotelOrderRoutes(scoped, deps.merchantHotelOrders);
      await registerHotelOrderRoutes(scoped, deps.hotelOrders);
      await registerShoppingRoutes(scoped, deps.shopping);
      await registerMerchantShoppingRoutes(scoped, deps.merchantShopping);
      await registerLeadRoutes(scoped, deps.leads);
      await registerAnalyticsRoutes(scoped, deps.analytics);
      await registerConversationRoutes(scoped, deps.conversation);
      await registerVoiceRoutes(scoped, deps.voice);
      await registerSpeechGatewayRoutes(scoped, deps.speechGateway);
      await registerMemoryRoutes(scoped, deps.memory);
      await registerRideRoutes(scoped, deps.ride);
      await registerHomeRoutes(scoped, deps.home);
      await registerOrdersRoutes(scoped, deps.orders);
      await registerMeRoutes(scoped, deps.me);
      await registerAdviceRoutes(scoped, deps.advice);
    },
    { prefix: API_BASE_PATH },
  );
}
