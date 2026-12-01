/**
 * @ktt/adapters / deepseek / summary-factory —— 摘要生成 Provider 选择（环境变量 DEEPSEEK_SUMMARY_PROVIDER）。
 *
 *   - 'stub'（默认）：本地确定性实现，无 API Key 也能跑通增量摘要全链路；
 *   - 'real'：真实 DeepSeek；若未配置 DEEPSEEK_API_KEY，则按任务要求**回退 stub 兜底**
 *     （不伪造「已接通」，由 bundle.mode 显式暴露实际生效模式）。
 */
import type { MemorySummaryGeneratorPort } from '@ktt/domain-conversation';
import type { DeepSeekHttpTransport } from './real-translator.ts';
import { RealDeepSeekSummaryGenerator } from './real-summary-generator.ts';
import { StubDeepSeekSummaryGenerator } from './stub-summary-generator.ts';

export type DeepSeekSummaryMode = 'stub' | 'real';

export interface DeepSeekSummaryConfigInput {
  mode: DeepSeekSummaryMode;
  baseUrl: string;
  apiKey?: string | null;
  model: string;
  timeoutMs: number;
}

export interface DeepSeekSummaryBundle {
  /** 实际生效模式（real 缺 Key 时回退为 stub）。 */
  mode: DeepSeekSummaryMode;
  /** 请求模式（配置值；与 mode 不同即表示发生了兜底）。 */
  requestedMode: DeepSeekSummaryMode;
  model: string;
  generator: MemorySummaryGeneratorPort;
}

export function createDeepSeekSummaryGenerator(
  config: DeepSeekSummaryConfigInput,
  deps: { transport?: DeepSeekHttpTransport } = {},
): DeepSeekSummaryBundle {
  if (config.mode === 'real' && config.apiKey) {
    const generator = new RealDeepSeekSummaryGenerator({
      baseUrl: config.baseUrl,
      credential: config.apiKey,
      model: config.model,
      timeoutMs: config.timeoutMs,
      ...(deps.transport ? { transport: deps.transport } : {}),
    });
    return { mode: 'real', requestedMode: 'real', model: config.model, generator };
  }
  const generator = new StubDeepSeekSummaryGenerator();
  return {
    mode: 'stub',
    requestedMode: config.mode,
    model: generator.model,
    generator,
  };
}
