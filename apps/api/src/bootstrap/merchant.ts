/**
 * @ktt/api / bootstrap/merchant —— 商家用例装配（ARCH_SPEC §4.3 规则 3/5）
 * 跨领域能力（联系方式加密、口令哈希、初始账号开通）在本层用 Port 适配器注入，
 * 领域包之间不互相导入。
 */
import type { Env } from '@ktt/config';
import type { Repositories } from '@ktt/db';
import {
  MenuCategoryService,
  MerchantQueryService,
  MerchantService,
  OfferingService,
  SubscriptionService,
  systemClock,
  type ContactProtectorPort,
  type StaffProvisionerPort,
} from '@ktt/domain-merchant';
import { encryptField, hashIdentity, hashPassword } from '@ktt/domain-identity';
import { resolveSecret } from './identity.ts';

export interface MerchantUseCases {
  merchantService: MerchantService;
  offeringService: OfferingService;
  /** C1：菜单/服务分类。 */
  menuCategoryService: MenuCategoryService;
  subscriptionService: SubscriptionService;
  queryService: MerchantQueryService;
}

export function buildMerchantUseCases(input: { env: Env; repositories: Repositories }): MerchantUseCases {
  const { env, repositories } = input;
  const pepper = resolveSecret(env, env.PHONE_HASH_PEPPER, 'PHONE_HASH_PEPPER');
  const fieldEncryptionKey = resolveSecret(env, env.FIELD_ENCRYPTION_KEY, 'FIELD_ENCRYPTION_KEY');

  const contacts: ContactProtectorPort = {
    protect(plaintext: string) {
      return { ciphertext: encryptField(plaintext, fieldEncryptionKey), hash: hashIdentity(plaintext, pepper) };
    },
  };

  const staffProvisioner: StaffProvisionerPort = {
    async existsByUsername(username) {
      const existing = await repositories.staffUsers.findByUsername(username);
      return existing !== null;
    },
    async createStaff(staffInput) {
      const created = await repositories.staffUsers.create({
        username: staffInput.username,
        passwordHash: hashPassword(staffInput.password),
        role: staffInput.role,
        displayName: staffInput.displayName,
        merchantId: staffInput.merchantId,
      });
      return { staffUserId: created.id, username: created.username, role: created.role };
    },
  };

  const merchantService = new MerchantService({
    merchants: repositories.merchants,
    offerings: repositories.offerings,
    subscriptions: repositories.subscriptions,
    audit: repositories.auditLogs,
    clock: systemClock,
    contacts,
    staffProvisioner,
  });
  const menuCategoryService = new MenuCategoryService({
    menuCategories: repositories.menuCategories,
    clock: systemClock,
  });
  const offeringService = new OfferingService({
    merchants: repositories.merchants,
    offerings: repositories.offerings,
    audit: repositories.auditLogs,
    clock: systemClock,
  });
  const subscriptionService = new SubscriptionService({
    subscriptions: repositories.subscriptions,
    clock: systemClock,
  });
  const queryService = new MerchantQueryService({
    merchants: repositories.merchants,
    offerings: repositories.offerings,
  });

  return { merchantService, offeringService, menuCategoryService, subscriptionService, queryService };
}
