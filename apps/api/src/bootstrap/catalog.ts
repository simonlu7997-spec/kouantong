/**
 * @ktt/api / bootstrap/catalog —— 商品池用例装配（ARCH_SPEC Task 12-13 / §4.3 规则 3/5）
 *
 * 官方 API 协议只在 @ktt/adapters/src/marketplace；DeepSeek 只在 @ktt/adapters/src/deepseek。
 * 本文件按 MARKETPLACE_PROVIDER / DEEPSEEK_TRANSLATE_PROVIDER 选择 stub/real。
 */
import type { Env } from '@ktt/config';
import { KttError } from '@ktt/contracts';
import type { Repositories } from '@ktt/db';
import { JobWorker } from '@ktt/jobs';
import {
  CATALOG_REINDEX_JOB_TYPE,
  CATALOG_SYNC_JOB_TYPE,
  CATALOG_TRANSLATE_JOB_TYPE,
  CatalogEmbeddingService,
  CatalogSearchService,
  CatalogSyncService,
  CatalogTranslationService,
  createCatalogTranslationHandler,
  enqueueCatalogTranslation,
  systemClock,
  type MarketplacePort,
  type MarketplaceProduct,
  type SourcePlatform,
  type TranslationPort,
} from '@ktt/domain-catalog';
import {
  createDeepSeekTranslator,
  createEmbeddingProvider,
  createMarketplaceProvider,
  marketplaceCredentialEnvNames,
  MarketplaceProviderError,
  type DeepSeekTranslateMode,
  type EmbeddingProviderMode,
  type MarketplaceProviderMode,
} from '@ktt/adapters';
import {
  CATALOG_ADVICE_JOB_TYPE,
  createCatalogAdviceHandler,
  enqueueCatalogAdvice,
} from '../services/catalog-advice.ts';
import {
  CATALOG_BIGFIELD_JOB_TYPE,
  createCatalogBigfieldHandler,
  enqueueCatalogBigfield,
} from '../services/catalog-bigfield.ts';

/** 官方网关默认地址（待甲方 App Key 类目权限确认后可按需覆盖）。 */
export function defaultMarketplaceGateway(platform: SourcePlatform): string {
  if (platform === '1688') return 'https://gw.open.1688.com/openapi';
  // 京东联盟走 routerjson，拼多多走多多客网关；漏掉会让请求打到淘宝网关并返回无法解析的 error_response。
  if (platform === 'jd') return 'https://api.jd.com/routerjson';
  if (platform === 'pdd') return 'https://gw-api.pinduoduo.com/api/router';
  return 'https://eco.taobao.com/router/rest';
}

export interface CatalogUseCases {
  translationService: CatalogTranslationService;
  /** 通用文本翻译端口（后台一键翻译复用；与商品翻译同源，不新增依赖）。 */
  translator: TranslationPort;
  translationWorker: JobWorker;
  translatorMode: DeepSeekTranslateMode;
  translatorModel: string;
  marketplaceMode: MarketplaceProviderMode;
  /** 向量 Provider 模式：生产为 http（本地 BGE-M3 CPU 容器）。 */
  embeddingMode: EmbeddingProviderMode;
  embeddingModel: string;
  embeddingService: CatalogEmbeddingService;
  /** 为指定平台构造分层检索用例；测试可注入自定义官方 Provider（含失败注入）。 */
  createSearchService(input: {
    platform?: SourcePlatform;
    provider?: MarketplacePort;
    minLocalResults?: number;
    officialFallback?: boolean;
  }): CatalogSearchService;
  /** 为指定平台构造同步用例；测试可注入自定义 Provider（含失败注入）。 */
  createSyncService(input: {
    platform: SourcePlatform;
    provider?: MarketplacePort;
    seed?: MarketplaceProduct[];
  }): CatalogSyncService;
  /** 校验后台同步作业是否允许入队；失败时抛统一 KTT 错误。 */
  assertSyncJobAllowed(input: { source: SourcePlatform; mode: 'incremental' | 'full' }): Promise<void>;
}

export interface BuildCatalogInput {
  env: Env;
  repositories: Repositories;
}

/** 平台级 provider 模式：京东可用 MARKETPLACE_JD_PROVIDER 单独覆盖全局设置。 */
function marketplaceModeForPlatform(
  env: Env,
  platform: SourcePlatform,
): 'stub' | 'real' {
  if (platform === 'jd') return env.MARKETPLACE_JD_PROVIDER ?? env.MARKETPLACE_PROVIDER;
  return env.MARKETPLACE_PROVIDER;
}

function marketplaceCredentialsForPlatform(
  env: Env,
  platform: SourcePlatform,
): { appKey?: string | null; appSecret?: string | null; appKeyName: string; appSecretName: string } {
  const names = marketplaceCredentialEnvNames(platform);
  if (platform === '1688') {
    return {
      appKey: env.MARKETPLACE_1688_APP_KEY ?? null,
      appSecret: env.MARKETPLACE_1688_APP_SECRET ?? null,
      appKeyName: names.appKey,
      appSecretName: names.appSecret,
    };
  }
  if (platform === 'taobao') {
    return {
      appKey: env.MARKETPLACE_TAOBAO_APP_KEY ?? null,
      appSecret: env.MARKETPLACE_TAOBAO_APP_SECRET ?? null,
      appKeyName: names.appKey,
      appSecretName: names.appSecret,
    };
  }
  if (platform === 'jd') {
    return {
      appKey: env.MARKETPLACE_JD_APP_KEY ?? null,
      appSecret: env.MARKETPLACE_JD_APP_SECRET ?? null,
      appKeyName: names.appKey,
      appSecretName: names.appSecret,
    };
  }
  return { appKey: null, appSecret: null, appKeyName: names.appKey, appSecretName: names.appSecret };
}

export function buildCatalogUseCases(input: BuildCatalogInput): CatalogUseCases {
  const { env, repositories } = input;

  const translatorBundle = createDeepSeekTranslator({
    mode: env.DEEPSEEK_TRANSLATE_PROVIDER,
    baseUrl: env.DEEPSEEK_BASE_URL,
    apiKey: env.DEEPSEEK_API_KEY ?? null,
    model: env.DEEPSEEK_TRANSLATE_MODEL,
    timeoutMs: env.DEEPSEEK_TIMEOUT_MS,
  });

  const translationService = new CatalogTranslationService({
    products: repositories.products,
    translations: repositories.productTranslations,
    translator: translatorBundle.translator,
    clock: systemClock,
    translationModel: translatorBundle.model,
  });

  /** 按平台构造同步服务（供 createSyncService 与队列 handler 共用）。 */
  const buildSyncServiceFor = (platform: SourcePlatform): CatalogSyncService => {
    const credentials = marketplaceCredentialsForPlatform(env, platform);
    const provider = createMarketplaceProvider({
      mode: marketplaceModeForPlatform(env, platform),
      platform,
      gatewayUrl: defaultMarketplaceGateway(platform),
      ...(platform === 'jd' ? { eliteId: env.MARKETPLACE_JD_ELITE_ID } : {}),
      ...credentials,
    }).provider;
    return new CatalogSyncService({
      products: repositories.products,
      cursors: repositories.marketplaceSyncCursors,
      categories: repositories.productCategories,
      provider,
      platform,
      clock: systemClock,
    });
  };

  const translationWorker = new JobWorker({
    queue: repositories.jobs,
    workerId: 'ktt-catalog-worker',
    handlers: {
      [CATALOG_TRANSLATE_JOB_TYPE]: createCatalogTranslationHandler(translationService),
      // 离线建议：紧跟翻译链执行，按商品事实生成三语文案（agents/建议都走同一产物）。
      [CATALOG_ADVICE_JOB_TYPE]: createCatalogAdviceHandler({
        products: repositories.products,
        env,
      }),
      // 大字段（图文详情/参数）：需要 JD 商转 itemId，批量 ≤10。
      [CATALOG_BIGFIELD_JOB_TYPE]: createCatalogBigfieldHandler({
        products: repositories.products,
        credentials:
          env.MARKETPLACE_JD_PROVIDER === 'real' && env.MARKETPLACE_JD_APP_KEY && env.MARKETPLACE_JD_APP_SECRET
            ? {
                gatewayUrl: 'https://api.jd.com/routerjson',
                appKey: env.MARKETPLACE_JD_APP_KEY,
                appSecret: env.MARKETPLACE_JD_APP_SECRET,
              }
            : null,
      }),
      // 商品同步：后台「商品同步」按钮入队后由此执行（此前只入队无执行器，任务永远停在 queued）。
      [CATALOG_SYNC_JOB_TYPE]: async (payload: unknown): Promise<void> => {
        const data = (payload ?? {}) as { source?: SourcePlatform; scope?: string; mode?: 'incremental' | 'full'; limit?: number };
        if (!data.source) throw new KttError('KTT_1000', '同步任务缺少 source');
        const service = buildSyncServiceFor(data.source);
        const summary = await service.sync({
          scope: data.scope ?? 'default',
          mode: data.mode ?? 'incremental',
          ...(data.limit ? { limit: data.limit } : {}),
        });
        // 同步完成后只对本次变化的商品入队翻译：
        // 未变化的标题/描述会由 content_hash 去重跳过，不会重复调用模型。
        if (summary.changedProductIds.length > 0) {
          await enqueueCatalogTranslation(repositories.jobs, {
            productIds: summary.changedProductIds,
            locales: ['ru-RU', 'kk-KZ'],
          });
          // 翻译之后紧接着生成离线建议：按 20 个一批入队，避免单任务超时。
          const adviceChunkSize = 20;
          for (let offset = 0; offset < summary.changedProductIds.length; offset += adviceChunkSize) {
            const chunk = summary.changedProductIds.slice(offset, offset + adviceChunkSize);
            await enqueueCatalogAdvice(repositories.jobs, { productIds: chunk, limit: adviceChunkSize });
          }
          // 建议之后再拉大字段（图文详情 + 参数），单批 10 个。
          const bigfieldChunkSize = 10;
          for (let offset = 0; offset < summary.changedProductIds.length; offset += bigfieldChunkSize) {
            const chunk = summary.changedProductIds.slice(offset, offset + bigfieldChunkSize);
            await enqueueCatalogBigfield(repositories.jobs, { productIds: chunk, limit: bigfieldChunkSize });
          }
        }
      },
      // 向量重建：管理端 reindex 入队后由此执行。
      [CATALOG_REINDEX_JOB_TYPE]: async (payload: unknown): Promise<void> => {
        const data = (payload ?? {}) as { locale?: 'zh-CN' | 'ru-RU' | 'kk-KZ'; productIds?: string[]; changedOnly?: boolean };
        await embeddingService.index({
          ...(data.productIds && data.productIds.length > 0 ? { productIds: data.productIds } : {}),
          ...(data.locale ? { locales: [data.locale] } : {}),
          force: data.changedOnly === false,
        });
      },
    },
    clock: systemClock,
  });

  // 向量走本地 BGE-M3 CPU 容器（EMBEDDING_BASE_URL）；构造期不发起网络请求。
  const embeddingBundle = createEmbeddingProvider({
    mode: 'http',
    baseUrl: env.EMBEDDING_BASE_URL,
    model: env.EMBEDDING_MODEL,
    dimensions: env.EMBEDDING_DIM,
  });

  const embeddingService = new CatalogEmbeddingService({
    products: repositories.products,
    translations: repositories.productTranslations,
    embedder: embeddingBundle.provider,
    clock: systemClock,
    embeddingModel: embeddingBundle.model,
  });

  return {
    translationService,
    translator: translatorBundle.translator,
    translationWorker,
    translatorMode: translatorBundle.mode,
    translatorModel: translatorBundle.model,
    marketplaceMode: env.MARKETPLACE_PROVIDER,
    embeddingMode: embeddingBundle.mode,
    embeddingModel: embeddingBundle.model,
    embeddingService,
    createSyncService({ platform, provider, seed }) {
      const credentials = marketplaceCredentialsForPlatform(env, platform);
      const resolved =
        provider ??
        createMarketplaceProvider({
          mode: marketplaceModeForPlatform(env, platform),
          platform,
          gatewayUrl: defaultMarketplaceGateway(platform),
          ...(platform === 'jd' ? { eliteId: env.MARKETPLACE_JD_ELITE_ID } : {}),
          ...credentials,
          ...(seed ? { seed } : {}),
        }).provider;
      return new CatalogSyncService({
        products: repositories.products,
        cursors: repositories.marketplaceSyncCursors,
        categories: repositories.productCategories,
        provider: resolved,
        platform,
        clock: systemClock,
      });
    },
    createSearchService({ platform = '1688', provider, minLocalResults, officialFallback }) {
      const credentials = marketplaceCredentialsForPlatform(env, platform);
      const resolved =
        provider ??
        createMarketplaceProvider({
          mode: marketplaceModeForPlatform(env, platform),
          platform,
          gatewayUrl: defaultMarketplaceGateway(platform),
          ...(platform === 'jd' ? { eliteId: env.MARKETPLACE_JD_ELITE_ID } : {}),
          ...credentials,
        }).provider;
      return new CatalogSearchService({
        search: repositories.catalogSearch,
        products: repositories.products,
        translations: repositories.productTranslations,
        embeddings: embeddingService,
        clock: systemClock,
        ...(officialFallback === false ? {} : { marketplace: { platform, provider: resolved } }),
        minLocalResults: minLocalResults ?? 1,
      });
    },
    async assertSyncJobAllowed({ source, mode }) {
      const platform = await repositories.sourcePlatforms.findByCode(source);
      if (!platform || !platform.enabled) {
        throw new KttError('KTT_1000', '商品源平台未启用或不存在', { source });
      }
      if (mode === 'full') {
        throw new KttError('KTT_1000', '未取得平台书面授权前禁止 full 商品同步', { source, mode });
      }
      try {
        createMarketplaceProvider({
          mode: env.MARKETPLACE_PROVIDER,
          platform: source,
          gatewayUrl: defaultMarketplaceGateway(source),
          ...marketplaceCredentialsForPlatform(env, source),
        });
      } catch (error) {
        if (error instanceof MarketplaceProviderError && error.code === 'MARKETPLACE_CONFIG_INVALID') {
          throw new KttError('KTT_2301', '商品官方接口配置无效', {
            source,
            providerCode: error.code,
            ...error.details,
          });
        }
        throw error;
      }
    },
  };
}
