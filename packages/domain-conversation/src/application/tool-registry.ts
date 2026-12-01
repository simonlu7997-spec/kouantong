/**
 * @ktt/domain-conversation / application / tool-registry —— 工具白名单（§3 / §4.3 规则 6 / §8）。
 *
 * AI 只能返回结构化意图/槽位；交易与查询动作全部由确定性工具执行。本注册表是唯一入口：
 *  - 意图必须属于 §4.4 白名单，否则拒绝（KTT_2201）；
 *  - 工具必须显式注册；未注册的名字一律拒绝（KTT_1002）；
 *  - 只读链路 executeReadOnly 只会选中 kind='read' 且声明支持该意图的工具；
 *  - 写工具（kind='write'）只能经 executeWrite 在 awaiting_choice + 已选候选时调用，
 *    任何其它调用路径（含模型直接指定工具名）都会被拒绝（KTT_1002）。
 */
import { isWhitelistedIntent, type Intent, type WriteEligibleIntent } from '../domain/intents.ts';
import type { AppLocale, ChoiceCandidate } from '../ports/index.ts';

export type ToolKind = 'read' | 'write';

export interface ToolSelectedChoice {
  id: string;
  kind: string;
  title: string;
  payload: Record<string, unknown>;
}

export interface ToolInput {
  intent: Intent;
  slots: Record<string, string | number | boolean | null>;
  conversationId: string;
  visitorId: string;
  /** 会话 locale（工具据此输出本地化内容，如商家译名）。 */
  locale: AppLocale;
  /** 用户在 awaiting_choice 明确选中的候选；仅写工具读取（只读链路为空）。 */
  selectedChoice?: ToolSelectedChoice;
}

export interface ToolExecutionResult {
  toolName: string;
  candidates: ChoiceCandidate[];
}

interface ToolDefinitionBase {
  name: string;
  handler: (input: ToolInput) => Promise<ChoiceCandidate[]>;
}

/** 只读工具：可服务任意白名单意图。 */
export type ReadToolDefinition = ToolDefinitionBase & {
  kind: 'read';
  intents: readonly Intent[];
};

/** 写工具：意图集合在编译期被限制为 WRITE_CAPABLE_INTENTS（当前仅 book_hotel）。 */
export type WriteToolDefinition = ToolDefinitionBase & {
  kind: 'write';
  intents: readonly WriteEligibleIntent[];
};

export type ToolDefinition = ReadToolDefinition | WriteToolDefinition;

export class ToolWhitelistError extends Error {
  readonly code: string;
  readonly details: Record<string, unknown>;

  constructor(code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ToolWhitelistError';
    this.code = code;
    this.details = details;
  }
}

export class ConversationToolRegistry {
  private readonly tools = new Map<string, ToolDefinition>();

  register(definition: ToolDefinition): void {
    for (const intent of definition.intents) {
      if (!isWhitelistedIntent(intent)) {
        throw new ToolWhitelistError('KTT_2201', '工具声明了白名单外意图：' + intent);
      }
    }
    if (this.tools.has(definition.name)) {
      throw new ToolWhitelistError('KTT_9000', '工具重复注册：' + definition.name);
    }
    this.tools.set(definition.name, definition);
  }

  names(): string[] {
    return [...this.tools.keys()].sort();
  }

  /** 只读工具：kind='read' 且声明支持该意图。 */
  readToolsFor(intent: Intent): ToolDefinition[] {
    return [...this.tools.values()].filter(
      (tool) => tool.kind === 'read' && tool.intents.includes(intent),
    );
  }

  /** 写工具：kind='write' 且声明支持该意图。 */
  writeToolsFor(intent: Intent): ToolDefinition[] {
    return [...this.tools.values()].filter(
      (tool) => tool.kind === 'write' && (tool.intents as readonly Intent[]).includes(intent),
    );
  }

  /** 白名单校验：白名单外意图一律拒绝。 */
  assertIntentAllowed(intent: unknown): asserts intent is Intent {
    if (!isWhitelistedIntent(intent)) {
      throw new ToolWhitelistError('KTT_2201', '意图不在白名单内，已拒绝执行', {
        intent: String(intent),
      });
    }
  }

  /** 直接按名字执行：模型/上游无法借此越权（未注册、写工具 → 拒绝）。 */
  async executeByName(name: string, input: ToolInput): Promise<ToolExecutionResult> {
    this.assertIntentAllowed(input.intent);
    const tool = this.tools.get(name);
    if (!tool) {
      throw new ToolWhitelistError('KTT_1002', '工具不在白名单内', { tool: name });
    }
    if (tool.kind !== 'read') {
      throw new ToolWhitelistError('KTT_1002', '写工具不得经只读入口执行', { tool: name });
    }
    if (!tool.intents.includes(input.intent)) {
      throw new ToolWhitelistError('KTT_1002', '工具不支持当前意图', {
        tool: name,
        intent: input.intent,
      });
    }
    const candidates = await tool.handler(input);
    return { toolName: name, candidates };
  }

  /** 只读检索：由编排层按意图选择工具，不接收模型给出的工具名。 */
  async executeReadOnly(input: ToolInput): Promise<ToolExecutionResult> {
    this.assertIntentAllowed(input.intent);
    const tool = this.readToolsFor(input.intent)[0];
    if (!tool) return { toolName: '', candidates: [] };
    const candidates = await tool.handler(input);
    return { toolName: tool.name, candidates };
  }

  /** 写操作：仅当会话处于 awaiting_choice、用户已明确选择候选且意图匹配时才可执行。 */
  async executeWrite(input: {
    conversationState: string;
    selectedChoiceId: string | null;
    tool: ToolInput;
  }): Promise<ToolExecutionResult> {
    this.assertIntentAllowed(input.tool.intent);
    if (input.conversationState !== 'awaiting_choice' || !input.selectedChoiceId) {
      throw new ToolWhitelistError('KTT_1002', '写操作被拒绝：缺少用户明确选择', {
        state: input.conversationState,
        selectedChoiceId: input.selectedChoiceId,
      });
    }
    const tool = this.writeToolsFor(input.tool.intent)[0];
    if (!tool) {
      throw new ToolWhitelistError('KTT_1002', '该意图没有可用的白名单写工具', {
        intent: input.tool.intent,
      });
    }
    const candidates = await tool.handler(input.tool);
    return { toolName: tool.name, candidates };
  }
}
