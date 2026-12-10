import { z } from 'zod';

/**
 * 环境变量 Schema（ARCH_SPEC §2.1 / §2.4 / Task 2）。
 *
 * 约定：
 * - 空字符串等价于“未提供”，便于 `.env.example` 与本地 `.env` 复用同一套键。
 * - 仅当 `KTT_ENV=production` 时才强制校验密钥类变量，保证本地与 CI 可直接启动。
 * - 所有默认值均为本地开发安全值，绝不包含真实密钥。
 */

/** 把空字符串折叠为 undefined，让 `.optional()` 与 `.default()` 生效。 */
const emptyToUndefined = (value: unknown): unknown =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function isPostgresUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'postgres:' || url.protocol === 'postgresql:';
  } catch {
    return false;
  }
}

const httpUrlSchema = z.string().min(1).refine(isHttpUrl, '必须是 http:// 或 https:// URL');

function isWsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'ws:' || url.protocol === 'wss:';
  } catch {
    return false;
  }
}

/** WebSocket URL（ws:// 或 wss://）。 */
const wsUrlSchema = z.string().min(1).refine(isWsUrl, '必须是 ws:// 或 wss:// URL');
const postgresUrlSchema = z
  .string()
  .min(1)
  .refine(isPostgresUrl, '必须是 postgres:// 或 postgresql:// 连接串');

/** 有默认值的非空文本。 */
const textVar = (defaultValue: string) =>
  z.preprocess(emptyToUndefined, z.string().min(1).default(defaultValue));

/** 可选文本（未提供即 undefined）。 */
const optionalText = () => z.preprocess(emptyToUndefined, z.string().min(1).optional());

/** 有默认值的 http(s) URL。 */
const httpUrlVar = (defaultValue: string) =>
  z.preprocess(emptyToUndefined, httpUrlSchema.default(defaultValue));

/** 有默认值的 ws(s) URL。 */
const wsUrlVar = (defaultValue: string) =>
  z.preprocess(emptyToUndefined, wsUrlSchema.default(defaultValue));

/** 可选 http(s) URL。 */
const optionalHttpUrl = () => z.preprocess(emptyToUndefined, httpUrlSchema.optional());

/** 有默认值的 PostgreSQL 连接串。 */
const postgresUrlVar = (defaultValue: string) =>
  z.preprocess(emptyToUndefined, postgresUrlSchema.default(defaultValue));

/** 有默认值的整数。 */
const intVar = (defaultValue: number, min = 0, max = Number.MAX_SAFE_INTEGER) =>
  z.preprocess(emptyToUndefined, z.coerce.number().int().min(min).max(max).default(defaultValue));

const boolVar = (defaultValue: boolean) =>
  z.preprocess(
    emptyToUndefined,
    z
      .enum(['true', 'false', '1', '0'])
      .default(defaultValue ? 'true' : 'false')
      .transform((value) => value === 'true' || value === '1'),
  );

/**
 * Fastify trustProxy 白名单（ARCH_SPEC §7.6：反向代理下仍须可信客户端 IP）。
 *
 * 只信任显式声明的代理 hop，绝不默认 `true`——否则任何直连客户端都能伪造
 * `X-Forwarded-For` 伪造来源、绕过限流并污染审计 IP。
 * - `loopback`（默认）：只信任 127.0.0.1 / ::1 上的本机代理（cloudflared、H5 serve）。
 * - `false`（含 off/none/0）：完全不信任，request.ip 恒为直连对端地址。
 * - `true`（含 all/1）：信任所有 hop；仅限受控内网调试，公网部署禁用。
 * - 其它：逗号分隔的 IP/CIDR 白名单（如 `10.0.0.0/8,192.168.1.5`）。
 */
const trustProxyVar = () =>
  z.preprocess(
    emptyToUndefined,
    z
      .string()
      .default('loopback')
      .transform((value) => value.trim())
      .refine(isTrustProxySpec, '必须是 loopback/false/true 或逗号分隔的 IP/CIDR 列表')
      .transform((value): boolean | string | string[] => {
        const normalized = value.toLowerCase();
        if (['false', 'off', 'none', '0'].includes(normalized)) return false;
        if (['true', 'all', '1'].includes(normalized)) return true;
        if (normalized === 'loopback') return 'loopback';
        return value
          .split(',')
          .map((entry) => entry.trim())
          .filter((entry) => entry.length > 0);
      }),
  );

const TRUST_PROXY_KEYWORDS = ['loopback', 'false', 'off', 'none', '0', 'true', 'all', '1'];
const IPV4_OR_CIDR = /^(?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,3})?$/;
const IPV6_OR_CIDR = /^[0-9a-fA-F]*:[0-9a-fA-F:]*(?:\/\d{1,3})?$/;

function isTrustProxySpec(value: string): boolean {
  if (TRUST_PROXY_KEYWORDS.includes(value.toLowerCase())) return true;
  const entries = value.split(',').map((entry) => entry.trim());
  if (entries.length === 0 || entries.some((entry) => entry.length === 0)) return false;
  return entries.every(isIpOrCidr);
}

function isIpOrCidr(entry: string): boolean {
  if (IPV4_OR_CIDR.test(entry)) {
    const [address = '', prefix] = entry.split('/');
    if (address.split('.').some((octet) => Number(octet) > 255)) return false;
    return prefix === undefined || (Number(prefix) >= 0 && Number(prefix) <= 32);
  }
  if (IPV6_OR_CIDR.test(entry)) {
    const [, prefix] = entry.split('/');
    return prefix === undefined || (Number(prefix) >= 0 && Number(prefix) <= 128);
  }
  return false;
}

/** 枚举变量。 */
const enumVar = <T extends readonly [string, ...string[]]>(values: T, defaultValue: T[number]) =>
  z.preprocess(emptyToUndefined, z.enum(values).default(defaultValue));

export const envShape = {
  // ── 运行时 ──────────────────────────────────────────────────────────────
  NODE_ENV: enumVar(['development', 'test', 'production'] as const, 'development'),
  KTT_ENV: enumVar(['local', 'staging', 'production'] as const, 'local'),
  LOG_LEVEL: enumVar(['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const, 'info'),

  // ── API 基座（ARCH_SPEC §10.3：默认 3100）───────────────────────────────
  API_HOST: textVar('127.0.0.1'),
  API_PORT: intVar(3100, 1, 65535),
  API_PUBLIC_BASE_URL: httpUrlVar('http://127.0.0.1:3100'),
  RATE_LIMIT_MAX: intVar(100, 1, 100000),
  RATE_LIMIT_WINDOW_MS: intVar(60000, 1000, 3600000),
  REQUEST_TIMEOUT_MS: intVar(15000, 1000, 120000),
  /** 反向代理信任策略（Fastify trustProxy）：默认只信任本机回环代理，见 trustProxyVar 说明。 */
  TRUST_PROXY: trustProxyVar(),

  // ── 数据库（Docker PostgreSQL 16 + pgvector）────────────────────────────
  DATABASE_URL: postgresUrlVar('postgres://127.0.0.1:5432/kouantong'),
  DATABASE_POOL_MAX: intVar(10, 1, 100),
  DATABASE_STATEMENT_TIMEOUT_MS: intVar(5000, 100, 60000),
  DATABASE_IDLE_TIMEOUT_MS: intVar(30000, 1000, 600000),

  // ── 安全与隐私（ARCH_SPEC §2.4）─────────────────────────────────────────
  PHONE_HASH_PEPPER: optionalText(),
  FIELD_ENCRYPTION_KEY: optionalText(),
  ACCESS_TOKEN_SECRET: optionalText(),
  /** 匿名访客 Cookie（kt_vid）HMAC 签名密钥；与访问令牌密钥分离，便于独立轮换。 */
  VISITOR_COOKIE_SECRET: optionalText(),
  ACCESS_TOKEN_TTL_SECONDS: intVar(900, 60, 86400),
  REFRESH_TOKEN_TTL_SECONDS: intVar(604800, 3600, 2592000),
  LOGIN_MAX_FAILURES: intVar(5, 1, 100),
  LOGIN_LOCK_MINUTES: intVar(15, 1, 1440),

  // ── 支付宝开放平台（ARCH_SPEC §7.8）────────────────────────────────────
  ALIPAY_GATEWAY_URL: httpUrlVar('https://openapi.alipay.com/gateway.do'),
  ALIPAY_APP_ID: optionalText(),
  ALIPAY_MERCHANT_ID: optionalText(),
  ALIPAY_PRIVATE_KEY: optionalText(),
  ALIPAY_PUBLIC_KEY: optionalText(),
  ALIPAY_NOTIFY_URL: optionalHttpUrl(),
  /** H5 手机网站支付的同步回跳站点根地址（如 https://www.bianxiaoer.net）。 */
  ALIPAY_RETURN_URL_BASE: optionalHttpUrl(),
  ALIPAY_SANDBOX: boolVar(false),
  /** 支付宝 Provider 模式：stub（默认，无商户号的可插拔本地实现）/ real（真实开放平台）。 */
  ALIPAY_PROVIDER: enumVar(['stub', 'real'] as const, 'stub'),
  /**
   * P1-8：生产环境允许 stub 支付的显式豁免。
   * 默认 false —— 生产用 stub 会静默"收款不落地"，必须显式承认这是演练环境。
   */
  ALIPAY_ALLOW_STUB_IN_PRODUCTION: boolVar(false),

  // ── DeepSeek（对话编排 + 批量翻译）──────────────────────────────────────
  DEEPSEEK_BASE_URL: httpUrlVar('https://api.deepseek.com'),
  DEEPSEEK_API_KEY: optionalText(),
  DEEPSEEK_CHAT_MODEL: textVar('deepseek-chat'),
  DEEPSEEK_TRANSLATE_MODEL: textVar('deepseek-chat'),
  DEEPSEEK_TIMEOUT_MS: intVar(20000, 1000, 120000),
  /** 批量翻译 Provider 模式：stub（默认，本地确定性实现）/ real（真实 DeepSeek，需 API_KEY）。 */
  DEEPSEEK_TRANSLATE_PROVIDER: enumVar(['stub', 'real'] as const, 'stub'),
  /** 意图分类 Provider 模式：stub（默认，本地确定性实现）/ real（真实 DeepSeek，需 API_KEY）。 */
  DEEPSEEK_CHAT_PROVIDER: enumVar(['stub', 'real'] as const, 'stub'),
  /** 摘要生成 Provider：real 缺 DEEPSEEK_API_KEY 时按任务要求回退 stub 兜底（不伪造接通）。 */
  DEEPSEEK_SUMMARY_PROVIDER: enumVar(['stub', 'real'] as const, 'stub'),

  // ── 小二哥智能层 v1（默认全部 off；先 shadow 再按门槛切 on）──────────────
  /** 有限策略 TurnDecision（Phase 2）：off | shadow | on。 */
  CONVERSATION_POLICY_V2_MODE: enumVar(['off', 'shadow', 'on'] as const, 'off'),
  /**
   * 商户语义检索（Phase 1）：off | shadow | on。
   * off = 旧链路（query 仍当店名）；on = 结构化语义 + 名称优先；
   * shadow = 只解析记录差异、不影响用户结果（Phase 4 接入，当前等价 off）。
   */
  MERCHANT_SEMANTIC_SEARCH_MODE: enumVar(['off', 'shadow', 'on'] as const, 'off'),
  /**
   * 自动放量：off = 手动控制（on 即全量）；auto = 按 shadow 指标自动升档/回滚。
   * 升档顺序 5% → 20% → 50% → 100%，护栏恶化立即回滚并锁定，需人工解除。
   */
  MERCHANT_SEMANTIC_SEARCH_ROLLOUT: enumVar(['off', 'auto'] as const, 'off'),
  /** 放量状态文件（单实例部署足够；多实例需换成共享存储）。 */
  MERCHANT_SEARCH_ROLLOUT_STATE_FILE: textVar('/tmp/ktt-merchant-search-rollout.json'),
  /** 评估周期（分钟）。 */
  MERCHANT_SEARCH_ROLLOUT_INTERVAL_MINUTES: intVar(60, 5, 1440),
  /** 观察窗口（小时）：只看最近这段的 shadow 指标。 */
  MERCHANT_SEARCH_ROLLOUT_WINDOW_HOURS: intVar(24, 1, 168),
  /** 进入下一档所需的最小样本数。 */
  MERCHANT_SEARCH_ROLLOUT_MIN_SAMPLE: intVar(200, 20, 100000),
  /** 每档最短观察时长（小时）。 */
  MERCHANT_SEARCH_ROLLOUT_MIN_OBSERVATION_HOURS: intVar(24, 1, 336),
  /** 解析降级率上限（百分比）。 */
  MERCHANT_SEARCH_ROLLOUT_MAX_DEGRADED_PCT: intVar(2, 0, 100),
  /** new_no_match 占比上限（百分比）。 */
  MERCHANT_SEARCH_ROLLOUT_MAX_NEW_NO_MATCH_PCT: intVar(10, 0, 100),
  /** 硬条件保留率下限（百分比）。 */
  MERCHANT_SEARCH_ROLLOUT_MIN_HARD_FILTER_PCT: intVar(90, 0, 100),
  /** 修正率下限（百分比）：低于它只 hold，不回滚。 */
  MERCHANT_SEARCH_ROLLOUT_MIN_CORRECTED_PCT: intVar(5, 0, 100),
  /**
   * Grounded Composer 有据表达层（Phase 1）：off | shadow | on。
   * 2026-11-24 默认改为 on：模型只组织语言、事实仍来自工具，回复不再全是模板拼接。
   */
  GROUNDED_COMPOSER_MODE: enumVar(['off', 'shadow', 'on'] as const, 'on'),
  /** shadow 采样率（千分比，0..1000）：按 conversationId 稳定哈希，不得用每请求随机数。 */
  AI_SHADOW_SAMPLE_PERMILLE: intVar(0, 0, 1000),
  /** Composer 使用的模型（复用现有 DeepSeek 通道，不新增供应商）。 */
  DEEPSEEK_COMPOSE_MODEL: textVar('deepseek-chat'),
  /** Composer 超时上限：超时直接回退模板。 */
  DEEPSEEK_COMPOSE_TIMEOUT_MS: intVar(5000, 3000, 10000),
  /** 详情页建议个性化（B 阶段）：off | shadow | on；默认 off，关闭时只走规则模板。 */
  ADVICE_PERSONALIZE_MODE: enumVar(['off', 'shadow', 'on'] as const, 'on'),
  /** 建议模型调用硬超时（毫秒），超时立即降级规则模板。 */
  ADVICE_LLM_TIMEOUT_MS: intVar(1500, 300, 5000),
  /** 开发用：shadow 下把模型原文采样到 /tmp（默认关闭，生产不得开启）。 */
  ADVICE_SHADOW_CAPTURE: enumVar(['0', '1'] as const, '0'),
  /** 灰度放量（千分比，0–1000）：按访客稳定分桶，命中才返回模型文案。 */
  ADVICE_PERSONALIZE_ROLLOUT_PERMILLE: intVar(0, 0, 1000),

  // ── 向量检索（BGE-M3 本地 CPU 容器）─────────────────────────────────────
  EMBEDDING_BASE_URL: httpUrlVar('http://127.0.0.1:8081'),
  EMBEDDING_MODEL: textVar('BAAI/bge-m3'),
  EMBEDDING_DIM: intVar(1024, 1, 8192),
  EMBEDDING_TOP_K: intVar(20, 1, 100),

  // ── 官方商品 API（1688 / 淘宝开放平台）─────────────────────────────────
  /** 官方商品 API Provider 模式：stub（默认，本地实现）/ real（1688/淘宝开放平台，需平台独立 APP_KEY+APP_SECRET）。 */
  MARKETPLACE_PROVIDER: enumVar(['stub', 'real'] as const, 'stub'),
  /** 平台级覆盖：京东单独走 real（当前仅有京东凭据，避免 1688/淘宝 因缺凭据报错）。 */
  MARKETPLACE_JD_PROVIDER: z.preprocess(emptyToUndefined, z.enum(['stub', 'real']).optional()),
  /** 京东精选池频道 ID：4=日用百货/工具（最贴口岸场景），1=综合大盘，2=家居，3=卫浴洗护。 */
  MARKETPLACE_JD_ELITE_ID: intVar(4, 1, 1000),
  MARKETPLACE_JD_APP_KEY: optionalText(),
  MARKETPLACE_JD_APP_SECRET: optionalText(),
  /** 每天自动增量同步京东商品（默认关闭，避免未确认就产生调用量）。 */
  CATALOG_SYNC_AUTO_ENABLED: boolVar(false),
  /** 每天自动同步的触发小时（服务器本地时间 0–23）。 */
  CATALOG_SYNC_DAILY_HOUR: intVar(3, 0, 23),
  /** 单次增量同步拉取条数上限。 */
  CATALOG_SYNC_DAILY_LIMIT: intVar(50, 1, 5000),
  MARKETPLACE_1688_APP_KEY: optionalText(),
  MARKETPLACE_1688_APP_SECRET: optionalText(),
  MARKETPLACE_TAOBAO_APP_KEY: optionalText(),
  MARKETPLACE_TAOBAO_APP_SECRET: optionalText(),

  // ── 语音供应商（ARCH_SPEC §3 语音 / §7.9 / Task 25：DashScope Qwen3.5-LiveTranslate）──
  /**
   * none=未接入（走文本/快捷短语兜底）；stub=本地可插拔实现；
   * dashscope=真实 DashScope 实时 ASR + 云端三语 TTS（需 DASHSCOPE_API_KEY，缺失即报错，不静默降级）。
   */
  SPEECH_PROVIDER: enumVar(['none', 'stub', 'dashscope', 'real'] as const, 'none'),
  /** DashScope 实时 WebSocket 基址（wss）；会话/模型经查询参数拼接。 */
  DASHSCOPE_WS_URL: wsUrlVar('wss://dashscope.aliyuncs.com/api-ws/v1/realtime'),
  DASHSCOPE_API_KEY: optionalText(),
  /** 实时 ASR（LiveTranslate）模型名。 */
  DASHSCOPE_REALTIME_MODEL: textVar('qwen3.5-livetranslate-flash-realtime'),
  /** 实时 ASR 模型内部使用的语音识别模型名（input_audio_transcription.model）。 */
  DASHSCOPE_ASR_MODEL: textVar('qwen3-asr-flash-realtime'),
  /** 云端实时 TTS 模型名（实时 WS 端点仅接受 *-realtime 变体）。 */
  DASHSCOPE_TTS_MODEL: textVar('qwen3-tts-flash-realtime'),
  DASHSCOPE_TTS_VOICE_ZH: textVar('Cherry'),
  DASHSCOPE_TTS_VOICE_RU: textVar('Cherry'),
  DASHSCOPE_TTS_VOICE_KK: textVar('Cherry'),
  /** 单条实时会话最长存活秒数；超时由网关中止并释放上游会话（§7.9）。 */
  SPEECH_SESSION_TTL_SECONDS: intVar(300, 30, 3600),
  /** 传统「供应商待定」HTTP 适配（保留以兼容既有契约；Task 25 起真实通道改用 dashscope 模式）。 */
  SPEECH_BASE_URL: optionalHttpUrl(),
  SPEECH_ASR_APP_KEY: optionalText(),
  SPEECH_TTS_APP_KEY: optionalText(),

  // ── 部署与隧道 ──────────────────────────────────────────────────────────
  CLOUDFLARE_TUNNEL_TOKEN: optionalText(),
  BACKUP_DIR: textVar('./artifacts/backup'),

  // ── 后台任务消费者（ARCH_SPEC §4.1 #15 / §7.7）───────────────────────────
  /** 是否在 API 进程内启动常驻 job_queue 消费循环（false 时不领取，仅用于停用/排查）。 */
  WORKER_ENABLED: boolVar(true),
  /** 空闲轮询间隔（毫秒）；有任务时立即继续领取。 */
  WORKER_POLL_INTERVAL_MS: intVar(1000, 200, 60000),
  /** 每轮领取上限（批大小）。 */
  WORKER_BATCH_SIZE: intVar(10, 1, 200),
  /** 并发消费循环数；共享 SKIP LOCKED，不会重复消费。 */
  WORKER_CONCURRENCY: intVar(2, 1, 16),
  /** 消费异常时的退避上限（毫秒，指数退避 + 抖动）。 */
  WORKER_MAX_BACKOFF_MS: intVar(30000, 1000, 600000),
  /** 心跳新鲜窗口（毫秒）；超过即视为不可用，就绪探针返回 503。 */
  WORKER_HEARTBEAT_STALE_MS: intVar(30000, 1000, 600000),
  /**
   * 可选：跨进程心跳文件路径（审查 P2-10）。独立 worker 进程写入、API 就绪探针读取；
   * 为空时 API 使用进程内消费者心跳。
   */
  WORKER_HEARTBEAT_FILE: optionalText(),

  // ── 数据保留（ARCH_SPEC §2.4）──────────────────────────────────────────
  CONVERSATION_LOG_RETENTION_DAYS: intVar(180, 1, 3650),
  AUDIO_RETENTION_HOURS: intVar(24, 1, 168),
  /** 音频 24h 清理任务的周期入队间隔（分钟）。 */
  AUDIO_CLEANUP_INTERVAL_MINUTES: intVar(60, 1, 1440),
  ANALYTICS_RETENTION_DAYS: intVar(365, 1, 3650),
  AUDIT_RETENTION_YEARS: intVar(3, 1, 20),
  /**
   * 记忆阶段 3（Memory Gate 3）独立功能开关（§6.4）：默认关闭即保持阶段 1 行为（L2 恒空）。
   * 与阶段 1/2 开关彼此独立；回滚时先关闭读写与作业，再回滚应用。
   */
  MEMORY_SUMMARY_STAGE3_ENABLED: boolVar(false),
  /** 摘要增量作业的周期入队间隔（分钟），仅在阶段 3 开关打开时生效。 */
  MEMORY_SUMMARY_INTERVAL_MINUTES: intVar(15, 1, 1440),
  /** 固定 180 天过期清理作业的周期入队间隔（分钟）。 */
  MEMORY_RETENTION_INTERVAL_MINUTES: intVar(1440, 1, 10080),

  // ── 客户端地图（高德 JS API 2.0）────────────────────────────────────────
  /**
   * 高德 Web 端 JS Key：构建时注入 H5，运行期对客户端可见（非机密）。
   * 真实值只经环境注入，不得写入被 git 跟踪的文件；须配域名白名单与额度。
   */
  VITE_AMAP_JS_KEY: optionalText(),
  /** 高德安全密钥（securityJsCode），与 JS Key 配套使用，同样在客户端可见。 */
  VITE_AMAP_SECURITY_JS_CODE: optionalText(),

  // ── 可观测性 ────────────────────────────────────────────────────────────
  METRICS_ENABLED: boolVar(true),
  /**
   * /metrics 独立访问令牌（可选）。设置后仅接受 `Authorization: Bearer <token>`；
   * 未设置时仅允许 loopback 直连（P2-1）。反向代理场景必须配置，避免被公网读取。
   */
  METRICS_TOKEN: optionalText(),
} as const;

/** 生产环境必须显式提供、且不得留空的变量。 */
export const PRODUCTION_REQUIRED_KEYS = [
  'PHONE_HASH_PEPPER',
  'FIELD_ENCRYPTION_KEY',
  'ACCESS_TOKEN_SECRET',
  'VISITOR_COOKIE_SECRET',
  'DEEPSEEK_API_KEY',
  'ALIPAY_APP_ID',
  'ALIPAY_PRIVATE_KEY',
  'ALIPAY_PUBLIC_KEY',
  'ALIPAY_NOTIFY_URL',
] as const satisfies readonly (keyof typeof envShape)[];

/** 最短长度保护：pepper 用于 SHA-256 加盐，密钥用于 AES-256-GCM。 */
const MIN_LENGTHS = {
  PHONE_HASH_PEPPER: 16,
  FIELD_ENCRYPTION_KEY: 32,
  ACCESS_TOKEN_SECRET: 32,
  VISITOR_COOKIE_SECRET: 32,
} as const;

type EnvKey = keyof typeof envShape;

export const envSchema = z.object(envShape).superRefine((value, ctx) => {
  for (const key of Object.keys(MIN_LENGTHS) as (keyof typeof MIN_LENGTHS)[]) {
    const minLength = MIN_LENGTHS[key];
    const current = value[key];
    if (typeof current === 'string' && current.length < minLength) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [key],
        message: `长度不足：至少需要 ${minLength} 个字符`,
      });
    }
  }

  // P1-9：NODE_ENV 与 KTT_ENV 是两套环境轴，必须一致，否则安全开关会按不同来源取值。
  if ((value.NODE_ENV === 'production') !== (value.KTT_ENV === 'production')) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['KTT_ENV'],
      message: 'NODE_ENV 与 KTT_ENV 的生产语义必须一致（避免安全分支读取到互相矛盾的环境）',
    });
  }

  if (value.KTT_ENV === 'production') {
    // P1-8：支付通道不得在生产静默使用 stub（订单会显示已支付但渠道无流水）。
    // 未接真实凭据的演练环境必须显式设置 ALIPAY_ALLOW_STUB_IN_PRODUCTION=true。
    if (value.ALIPAY_PROVIDER !== 'real' && value.ALIPAY_ALLOW_STUB_IN_PRODUCTION !== true) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['ALIPAY_PROVIDER'],
        message:
          '生产环境必须使用 ALIPAY_PROVIDER=real；如确为演练环境，请显式设置 ALIPAY_ALLOW_STUB_IN_PRODUCTION=true',
      });
    }
    for (const key of PRODUCTION_REQUIRED_KEYS) {
      if (!value[key]) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: '生产环境必填（不得留空）',
        });
      }
    }
  }

  // ── 显式选择真实外部供应商的配置合法性（ARCH_SPEC §2.3「关键环境变量」）──
  // 注意：本段不受 KTT_ENV 限制 —— 只要显式选择真实通道，任何环境都必须在启动期拿到凭据。
  // 仅当显式选择真实通道时硬拒绝；默认 stub/none 的本地开发与测试路径不受影响（不静默降级）。
  const require = (ok: boolean, key: string, message: string): void => {
    if (!ok) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message });
  };

  // 语音：选择 dashscope 时必须提供 API Key，否则启动期即失败。
  if (value.SPEECH_PROVIDER === 'dashscope') {
    require(Boolean(value.DASHSCOPE_API_KEY), 'DASHSCOPE_API_KEY', 'SPEECH_PROVIDER=dashscope 时必填');
  }

  // P2-25：'real' 分支此前在适配器中已实现但 Schema 不允许选择，形成死代码。
  // 现在放通并强制要求渠道地址与至少一个 Key。
  if (value.SPEECH_PROVIDER === 'real') {
    require(Boolean(value.SPEECH_BASE_URL), 'SPEECH_BASE_URL', 'SPEECH_PROVIDER=real 时必填');
    require(
      Boolean(value.SPEECH_ASR_APP_KEY) || Boolean(value.SPEECH_TTS_APP_KEY),
      'SPEECH_ASR_APP_KEY',
      'SPEECH_PROVIDER=real 时 SPEECH_ASR_APP_KEY 与 SPEECH_TTS_APP_KEY 至少需要一个',
    );
  }

  // 支付：ALIPAY_PROVIDER=real 必须提供 AppID/应用私钥/支付宝公钥与回调地址（签名验签闭环）。
  if (value.ALIPAY_PROVIDER === 'real') {
    require(Boolean(value.ALIPAY_APP_ID), 'ALIPAY_APP_ID', 'ALIPAY_PROVIDER=real 时必填');
    require(Boolean(value.ALIPAY_PRIVATE_KEY), 'ALIPAY_PRIVATE_KEY', 'ALIPAY_PROVIDER=real 时必填');
    require(Boolean(value.ALIPAY_PUBLIC_KEY), 'ALIPAY_PUBLIC_KEY', 'ALIPAY_PROVIDER=real 时必填');
    require(Boolean(value.ALIPAY_NOTIFY_URL), 'ALIPAY_NOTIFY_URL', 'ALIPAY_PROVIDER=real 时必填');
  }

  // 对话编排 / 批量翻译：任一选择 real 时必须提供 DeepSeek Key。
  if (value.DEEPSEEK_CHAT_PROVIDER === 'real' || value.DEEPSEEK_TRANSLATE_PROVIDER === 'real') {
    require(Boolean(value.DEEPSEEK_API_KEY), 'DEEPSEEK_API_KEY', 'DEEPSEEK_*_PROVIDER=real 时必填');
  }

  // 官方商品 API：选择 real 时必须提供 1688/淘宝各自的独立 AppKey/AppSecret。
  if (value.MARKETPLACE_JD_PROVIDER === 'real') {
    require(Boolean(value.MARKETPLACE_JD_APP_KEY), 'MARKETPLACE_JD_APP_KEY', 'MARKETPLACE_JD_PROVIDER=real 时必填');
    require(Boolean(value.MARKETPLACE_JD_APP_SECRET), 'MARKETPLACE_JD_APP_SECRET', 'MARKETPLACE_JD_PROVIDER=real 时必填');
  }
  if (value.MARKETPLACE_PROVIDER === 'real') {
    require(Boolean(value.MARKETPLACE_1688_APP_KEY), 'MARKETPLACE_1688_APP_KEY', 'MARKETPLACE_PROVIDER=real 时必填');
    require(Boolean(value.MARKETPLACE_1688_APP_SECRET), 'MARKETPLACE_1688_APP_SECRET', 'MARKETPLACE_PROVIDER=real 时必填');
    require(Boolean(value.MARKETPLACE_TAOBAO_APP_KEY), 'MARKETPLACE_TAOBAO_APP_KEY', 'MARKETPLACE_PROVIDER=real 时必填');
    require(Boolean(value.MARKETPLACE_TAOBAO_APP_SECRET), 'MARKETPLACE_TAOBAO_APP_SECRET', 'MARKETPLACE_PROVIDER=real 时必填');
  }
});

export type Env = z.infer<typeof envSchema>;
export type { EnvKey };

/** 便于测试与文档比对的键名列表（保持声明顺序）。 */
export const ENV_KEYS = Object.keys(envShape) as EnvKey[];
