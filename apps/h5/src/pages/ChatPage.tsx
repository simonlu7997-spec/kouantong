/**
 * @ktt/h5 / pages / ChatPage —— 对话首页：对话即服务，语音优先 + 三业务卡片（Task 20 / §10.6）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Button, LocaleSwitcher, VoiceButton } from '@ktt/ui';
import { useLocale } from '../lib/i18n.ts';
import { SUPPORTED_LOCALES } from '../index.ts';
import { ResultMap } from '../components/ResultMap.tsx';
import { Icon } from '../components/Icon.tsx';
import { TabBar } from '../components/TabBar.tsx';
import { PromotionCard, type PromotionCardData } from '../components/PromotionCard.tsx';
import { collectMapItems } from '../lib/map-results.ts';
import { openNavigationForItem } from '../lib/navigation.ts';
import { detailPathForChoice } from '../lib/choice-detail-path.ts';
import { clearChatSession, loadChatSession, saveChatSession } from '../lib/chat-session.ts';
import {
  apiFetch,
  ensureAnonymousSession,
  newClientMessageId,
  type Choice,
  type ConversationCreateData,
  type ConversationMessageData,
  type NeedHandoff,
  type VoiceTranscriptionData,
} from '../lib/api.ts';
import {
  H5_ANALYTICS_EVENT,
  configureAnalyticsLocale,
  setAnalyticsSession,
  track,
} from '../lib/analytics.ts';
import { isRecordingSupported, VoiceRecorder } from '../lib/voice.ts';
import {
  isVoiceSecureContext,
  primeRealtimeAudio,
  probeRealtimeVoiceSupport,
  realtimeUnsupportedDiag,
  REALTIME_ERROR_CODES,
  RealtimeVoiceSession,
  type RealtimeStructuredResult,
} from '../lib/voice-realtime.ts';

interface ChatMessage {
  id: string;
  role: 'assistant' | 'user' | 'system';
  text: string;
}

/** GET /conversations/:id 的返回：用于切换页面回来时回放历史。 */
interface ConversationHistory {
  conversation: { conversationId: string; locale: string; state: string; status: string };
  messages: Array<{ messageId: string; role: string; text: string; createdAt: string }>;
}

interface PendingTranscript {
  text: string;
  audioAssetId: string;
  confidence: number;
}

function idOf(prefix: string): string {
  return prefix + '-' + String(Date.now()) + '-' + Math.random().toString(16).slice(2, 10);
}

/**
 * 会话 id 的 URL 兜底：App 的 WebView 重建时可能连 localStorage 都被清空，
 * 这时只要返回的地址仍带着 ?c=<id>，就能从服务端回放历史与推荐卡。
 */
function readConversationIdFromUrl(): string | null {
  try {
    const value = new URLSearchParams(window.location.search).get('c');
    return value !== null && value.trim().length > 0 ? value.trim() : null;
  } catch {
    return null;
  }
}

/**
 * 把会话 id 与推荐候选同时写进当前历史条目（history.state）。
 * 相比 localStorage，history.state 跟着浏览器历史走：从商品详情返回时即使存储被清，
 * 仍能拿到会话 id 与那几张推荐卡。
 */
function syncChatHistoryState(conversationId: string, choices: Choice[]): void {
  try {
    const url = new URL(window.location.href);
    url.searchParams.set('c', conversationId);
    const previous = (window.history.state ?? {}) as Record<string, unknown>;
    window.history.replaceState(
      { ...previous, kttChat: { conversationId, choices: choices.slice(0, 3) } },
      '',
      url.toString(),
    );
  } catch {
    // 兜底失败不影响主流程。
  }
}

function readChatHistoryState(): { conversationId: string | null; choices: Choice[] } {
  try {
    const state = (window.history.state ?? {}) as {
      kttChat?: { conversationId?: unknown; choices?: unknown };
    };
    const conversationId =
      typeof state.kttChat?.conversationId === 'string' && state.kttChat.conversationId.trim().length > 0
        ? state.kttChat.conversationId.trim()
        : null;
    const choices = Array.isArray(state.kttChat?.choices)
      ? (state.kttChat?.choices as Choice[]).slice(0, 3)
      : [];
    return { conversationId, choices };
  } catch {
    return { conversationId: null, choices: [] };
  }
}

function removeConversationFromUrl(): void {
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('c')) return;
    url.searchParams.delete('c');
    window.history.replaceState(window.history.state, '', url.toString());
  } catch {
    // 同上。
  }
}

export function ChatPage() {
  const { locale, t, change } = useLocale();
  const navigate = useNavigate();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  /** 页面顶部广告位（AD-03 CHAT_INLINE 投放位；无投放时不占位）。 */
  const [ad, setAd] = useState<PromotionCardData | null>(null);
  const [choices, setChoices] = useState<Choice[]>([]);
  const [selectedChoiceId, setSelectedChoiceId] = useState<string | null>(null);
  const [conversationId, setConversationId] = useState<string | null>(null);
  // §7.3：只有酒店 / 餐饮 / 休闲候选且坐标有效时才上图；传**全量**候选给 ResultMap，
  // 由它自己按 merchantId 去重 marker，保证同一商家第二个候选被选中时 marker 也能联动。
  const mapItems = useMemo(
    () =>
      collectMapItems(
        choices.map((choice) => ({
          id: choice.choiceId,
          kind: choice.kind,
          name: choice.title,
          merchantId: choice.merchantId ?? null,
          location: choice.location,
        })),
      ),
    [choices],
  );
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [recording, setRecording] = useState(false);
  const [pending, setPending] = useState<PendingTranscript | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** 实时语音失败的可诊断信息（开发/线上均可一眼定位失败步骤）。 */
  const [voiceDiag, setVoiceDiag] = useState<string | null>(null);
  /** 代搜交接：识别到商品需求时不再建单，改为带描述跳代搜页由用户显式提交。 */
  const [shopHandoff, setShopHandoff] = useState<string | null>(null);
  /** 后端给出的 Need 交接（非敏感预填）；页面只预填，不自动提交。 */
  const [handoff, setHandoff] = useState<NeedHandoff | null>(null);
  const lastUserTextRef = useRef('');
  /** 本轮用户输入的起始时间，用于 need_created 的 latencyMs（性能预算观测）。 */
  const turnStartedAtRef = useRef<number | null>(null);
  const lastIntentRef = useRef<string | null>(null);
  /** 对话识别出叫车意图时，给出「在地图上确认上下车点」的入口。 */
  const [rideHandoff, setRideHandoff] = useState(false);
  const recorderRef = useRef<VoiceRecorder | null>(null);
  const realtimeRef = useRef<RealtimeVoiceSession | null>(null);
  const recordingSupported = useMemo(() => isRecordingSupported(), []);

  const append = useCallback((message: ChatMessage) => {
    setMessages((previous) => [...previous, message]);
  }, []);

  // 进入页面时恢复上次会话：切换 Tab 后回来不丢对话记录。
  useEffect(() => {
    let cancelled = false;
    const welcome = (): ChatMessage[] => [
      { id: idOf('welcome'), role: 'assistant', text: t('app.tagline') },
    ];
    configureAnalyticsLocale(locale);

    const stored = loadChatSession(locale);
    const historyState = readChatHistoryState();
    const candidateId =
      readConversationIdFromUrl() ?? historyState.conversationId ?? stored?.conversationId ?? null;
    if (!candidateId) {
      setMessages(welcome());
      return () => {
        cancelled = true;
      };
    }

    void (async () => {
      try {
        await ensureAnonymousSession(locale);
        const history = await apiFetch<ConversationHistory>('/conversations/' + candidateId);
        if (cancelled) return;
        const restored: ChatMessage[] = history.messages
          .filter((message) => message.role === 'user' || message.role === 'assistant' || message.role === 'system')
          .map((message) => ({
            id: message.messageId,
            role: message.role as ChatMessage['role'],
            text: message.text,
          }));
        setConversationId(history.conversation.conversationId);
        const restoredChoices = stored?.choices ?? historyState.choices;
        syncChatHistoryState(history.conversation.conversationId, restoredChoices);
        setMessages(restored.length > 0 ? restored : welcome());
        // 推荐候选一并回填：点进商品详情再返回时，另外几款商品卡必须还在。
        setChoices(restoredChoices);
      } catch {
        if (cancelled) return;
        // 会话已失效/无权访问：清掉记忆与 URL 参数，回到新会话。
        clearChatSession();
        removeConversationFromUrl();
        setMessages(welcome());
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [locale]);

  useEffect(() => {
    // 进入对话即打点（每次页面加载一次）。
    track(H5_ANALYTICS_EVENT.sessionStarted, { channel: 'h5' });
  }, []);

  // 会话与推荐卡持久化：切换页面 / WebView 重建后回来，消息与候选都还在。
  useEffect(() => {
    if (!conversationId) return;
    saveChatSession(locale, conversationId, { choices });
    syncChatHistoryState(conversationId, choices);
  }, [conversationId, choices, locale]);

  const ensureConversation = useCallback(async (): Promise<string> => {
    if (conversationId) return conversationId;
    await ensureAnonymousSession(locale);
    const created = await apiFetch<ConversationCreateData>('/conversations', {
      method: 'POST',
      headers: { 'Idempotency-Key': newClientMessageId() },
      body: { locale, channel: 'h5' },
    });
    setConversationId(created.conversationId);
    // 记住会话：存储 + URL 双保险，切换页面/WebView 重建都能回来。
    saveChatSession(locale, created.conversationId, { choices });
    syncChatHistoryState(created.conversationId, choices);
    // 漏斗归并：会话建立后把埋点 session 切到 conversationId，使后续步骤落在同一 session。
    setAnalyticsSession(created.conversationId);
    track(H5_ANALYTICS_EVENT.conversationStarted, { channel: 'h5' });
    return created.conversationId;
  }, [conversationId, locale]);

  const applyResponse = useCallback(
    (data: ConversationMessageData) => {
      append({ id: data.assistantMessage.messageId, role: 'assistant', text: data.assistantMessage.text });
      setChoices(data.choices ?? []);
      if (data.intent) {
        track(H5_ANALYTICS_EVENT.intentIdentified, {
          intent: data.intent,
          ...(data.fallback ? { fallback: true } : {}),
        });
      }
      if ((data.choices?.length ?? 0) > 0) {
        track(H5_ANALYTICS_EVENT.candidatesPresented, {
          candidateCount: data.choices.length,
          ...(data.intent ? { intent: data.intent } : {}),
        });
      }
      // 代搜不再在对话内建单：识别到商品需求就带描述跳到代搜页，由用户在那里显式提交。
      lastIntentRef.current = data.intent ?? null;
      // 商品搜索已经把候选卡直接摆出来，点卡片就进详情；
      // 再显示「去对应页面确认条件」的交接框属于多余一步，这里直接不渲染。
      setHandoff(data.intent === 'search_product' ? null : (data.handoff ?? null));
      // 埋点只带非 PII 字段（needId / kind / source），不含 rawText 与坐标。
      if (data.need) {
        const startedAt = turnStartedAtRef.current;
        track(H5_ANALYTICS_EVENT.needCreated, {
          needId: data.need.needId,
          kind: data.need.kind,
          source: 'chat',
          ...(startedAt !== null ? { latencyMs: Date.now() - startedAt } : {}),
        });
      }
      if (data.handoff) {
        track(H5_ANALYTICS_EVENT.needHandedOff, {
          ...(data.need ? { needId: data.need.needId } : {}),
          kind: data.handoff.kind,
        });
      }
      setShopHandoff(
        data.intent === 'search_product' &&
          data.state === 'completed' &&
          (data.choices?.length ?? 0) === 0 &&
          !data.fallback
          ? lastUserTextRef.current
          : null,
      );
      setRideHandoff(data.intent === 'request_ride');
      if (data.fallback) setNotice(t('chat.fallbackNotice'));
      else if (data.degraded) setNotice(t('chat.degradedNotice'));
      else setNotice(null);
    },
    [append, t],
  );

  /**
   * §7.9：实时语音的 assistant.text 已原子回传 §7.3 结构化结果，直接渲染即可，
   * **不得**再为同一句语音调用 HTTP /messages（消除第二次 LLM 调用）。
   */
  const applyStructured = useCallback(
    (structured: RealtimeStructuredResult) => {
      applyResponse({
        assistantMessage: structured.assistantMessage,
        state: structured.state,
        intent: structured.intent,
        missingSlots: structured.missingSlots,
        choices: structured.choices,
        fallback: structured.fallback,
      });
      setConversationId(structured.conversationId);
    },
    [applyResponse],
  );

  const sendText = useCallback(
    async (text: string, selectedChoiceId?: string) => {
      const trimmed = text.trim();
      if (!trimmed && !selectedChoiceId) return;
      if (trimmed) lastUserTextRef.current = trimmed;
      turnStartedAtRef.current = Date.now();
      setBusy(true);
      setNotice(null);
      if (trimmed) append({ id: idOf('user'), role: 'user', text: trimmed });
      try {
        const id = await ensureConversation();
        const data = await apiFetch<ConversationMessageData>('/conversations/' + id + '/messages', {
          method: 'POST',
          body: {
            clientMessageId: newClientMessageId(),
            ...(trimmed ? { text: trimmed } : {}),
            ...(selectedChoiceId ? { selectedChoiceId } : {}),
          },
        });
        applyResponse(data);
      } catch (error) {
        const isNetwork = error instanceof Error && error.message === 'network_error';
        setNotice(isNetwork ? t('chat.errorNetwork') : t('chat.errorGeneric'));
      } finally {
        setBusy(false);
        setInput('');
      }
    },
    [applyResponse, append, ensureConversation, t],
  );

  /**
   * 首页提问（文字或语音转写）通过路由 state 带 initialText 过来：
   * 只消费一次并清掉 history state，避免刷新页面重复发送。
   */
  const initialSentRef = useRef(false);
  const location = useLocation();
  useEffect(() => {
    if (initialSentRef.current) return;
    const incoming = (location.state as { initialText?: string } | null)?.initialText;
    const text = typeof incoming === 'string' ? incoming.trim() : '';
    if (!text) return;
    initialSentRef.current = true;
    window.history.replaceState({}, '');
    void sendText(text);
  }, [location, sendText]);

  const startRecording = useCallback(async () => {
    setNotice(null);
    setVoiceDiag(null);
    // iOS 只在用户手势内允许创建/恢复 AudioContext：pointerdown 同步路径先预建，避免 await 后失效。
    // 返回实例同时用于下面的能力探测：实例级探测不触发原型访问器，也不会抛 Illegal invocation。
    const primedContext = primeRealtimeAudio();
    // 非安全上下文（http/LAN IP）：浏览器禁用麦克风与 AudioWorklet，必须明确提示「需要 HTTPS」，
    // 绝不能落到下面被误报成「麦克风权限」，也不要发起注定失败的 getUserMedia。
    if (!isVoiceSecureContext()) {
      setNotice(t('voice.needsHttps'));
      return;
    }
    // 保底路径：MediaRecorder + HTTP 上传（与既有行为一致，语音失败时文字快捷短语兜底）。
    try {
      const recorder = new VoiceRecorder();
      recorderRef.current = recorder;
      await recorder.start();
      setRecording(true);
    } catch {
      setNotice(t('voice.needPermission'));
      return;
    }
    // 并行尝试实时流（§7.9）；失败不影响录音状态，stop 时自动回退到 HTTP 路径。
    //
    // ⚠️ 回归修复（d5f49d5）：探测必须 ① 绝不抛出（否则会中断本函数，静默跳过实时路径）、
    // ② 判不支持时写入**可见诊断**（voiceDiag），而不是无声回退。
    // HTTP 兜底只写 notice，与 voiceDiag 是两个独立的 DOM 位，服务端文案不会覆盖该诊断。
    let realtimeSupported = true;
    try {
      const probe = probeRealtimeVoiceSupport(primedContext);
      realtimeSupported = probe.supported;
      if (!probe.supported) {
        console.error('[ktt:voice] realtime unsupported', probe.reason);
        setVoiceDiag(t('voice.realtimeDiag') + '：' + realtimeUnsupportedDiag(probe.reason ?? 'unknown'));
      }
    } catch (error) {
      // 探测本身异常 → 视为「可尝试」，绝不因此禁用实时路径。
      realtimeSupported = true;
      console.error('[ktt:voice] realtime support probe threw (treating as supported)', error);
    }
    if (realtimeSupported) {
      const session = new RealtimeVoiceSession({
        locale,
        conversationId,
        // 复用录音器已获取的 MediaStream，避免第二次 getUserMedia（移动端易互相抢占/录到静音）。
        ...(recorderRef.current?.getStream()
          ? { mediaStream: recorderRef.current.getStream() as MediaStream }
          : {}),
        callbacks: {
          onError: (code) => {
            // 错误码来自共享契约（P1-8）：与 @ktt/contracts 同源，禁止本地字面量。
            if (code === REALTIME_ERROR_CODES.unavailable || code === REALTIME_ERROR_CODES.upstreamInterrupted) {
              setNotice(t('voice.failed'));
            }
          },
          // 客户端诊断（P1-7）：协议漂移/帧解析失败等非致命问题走既有 voice-diag 位，绝不静默。
          onDiagnostic: (code, detail) => {
            setVoiceDiag(t('voice.realtimeDiag') + '：' + code + ' ' + detail);
          },
        },
      });
      realtimeRef.current = session;
      void (async () => {
        try {
          // 实时通道同样携带 kt_vid（Secure Cookie）：先确保匿名会话，否则 WS 升级
          // 与兜底 HTTP 一律 401（§7.9 握手沿用 Cookie，令牌不进 Query String）。
          await ensureAnonymousSession(locale);
        } catch (error) {
          // 无会话就没有 Cookie：继续 session.start() 只会拿到 401 并污染诊断。
          // 明确记录并终止实时路径（录音/HTTP 兜底不受影响）。
          const detail = error instanceof Error ? error.message : String(error);
          console.error('[ktt:voice] anonymous session bootstrap failed', detail);
          if (realtimeRef.current === session) realtimeRef.current = null;
          setVoiceDiag(t('voice.realtimeDiag') + '：anonymous_session_failed ' + detail);
          session.dispose();
          return;
        }
        await session.start();
      })().catch((error: unknown) => {
        if (realtimeRef.current === session) realtimeRef.current = null;
        const detail = error instanceof Error ? error.message : String(error);
        const stopped = session.isStopped();
        // 绝不静默吞掉：用户松手期间的失败同样把真实 code/detail 落 console 与 UI 诊断位，
        // 不再因 stopping=true 直接 return 而丢失诊断。
        console.error('[ktt:voice] realtime session.start failed', { stopped, detail });
        setVoiceDiag(t('voice.realtimeDiag') + '：' + detail);
        // 仅在非用户主动停止时弹「语音不可用」提示，避免慢握手场景误报（诊断位仍保留真实原因）。
        if (!stopped) setNotice(t('voice.failed'));
        session.dispose();
      });
    }
  }, [conversationId, locale, t]);

  const stopRecording = useCallback(async () => {
    const recorder = recorderRef.current;
    if (!recorder) return;
    setRecording(false);

    // 实时通道：无论是否已 speech.ready 都交给 stop() 收尾 —— 它会等握手完成（readyGate）、
    // 补发缓冲音频并发送 speech.end，避免「用户按压短于上游握手」时丢掉整句语音。
    const realtime = realtimeRef.current;
    realtimeRef.current = null;
    if (realtime) {
      setBusy(true);
      try {
        const outcome = await realtime.stop();
        const text = outcome.text.trim();
        if (text) {
          void recorder.cancel();
          recorderRef.current = null;
          if (outcome.structured) {
            // 新服务端：直接渲染结构化结果，不再复用 HTTP /messages。
            append({ id: idOf('user'), role: 'user', text });
            applyStructured(outcome.structured);
          } else {
            // 降级：旧服务端（assistant.text 缺新增字段）→ 原 HTTP 路径。
            await sendText(text);
          }
          return;
        }
        // 实时通道没拿到文本（上游不可用/超时）：落到下面的 HTTP 兜底，绝不静默丢弃。
      } catch {
        /* 落到 HTTP 兜底 */
      } finally {
        setBusy(false);
        // §7.9：tts.start/audio/end 紧跟在 assistant.text **之后**，而 stop() 在 assistant.text
        // 时就已 resolve。此处**立即 dispose() 会 close AudioContext**，把随后到达的 TTS 二进制帧
        // 全部丢弃 →「只有文字、听不到语音」。改为 TTS 播完（或宽限超时）后再释放。
        realtime.disposeAfterTts();
      }
    }

    setBusy(true);
    try {
      const result = await recorder.stop();
      if (!result) return;
      const form = new FormData();
      form.append('locale', locale);
      form.append('durationMs', String(result.durationMs));
      form.append('audio', result.blob, 'voice' + (result.mimeType.includes('mp4') ? '.m4a' : '.webm'));
      const transcribed = await apiFetch<VoiceTranscriptionData>('/voice/transcriptions', {
        method: 'POST',
        formData: form,
      });
      if (!transcribed.text || transcribed.confidence <= 0) {
        // 显式兜底：优先展示服务端可读提示（KTT_2601），绝不把空/假文本当转写提交。
        setNotice(transcribed.fallback?.notice ?? t('voice.failed'));
        setChoices([]);
        return;
      }
      if (transcribed.confidence < 0.85 || transcribed.requiresConfirmation) {
        setPending({
          text: transcribed.text,
          audioAssetId: transcribed.audioAssetId,
          confidence: transcribed.confidence,
        });
        return;
      }
      await sendText(transcribed.text);
    } catch {
      setNotice(t('voice.failed'));
    } finally {
      setBusy(false);
      recorderRef.current = null;
    }
  }, [append, applyStructured, locale, sendText, t]);

  // 顶部广告位：AD-03 CHAT_INLINE；无投放时组件不渲染，不占位。
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const page = await apiFetch<{ items: PromotionCardData[] }>(
          '/promotions?placement=CHAT_INLINE&locale=' + locale,
        );
        if (active) setAd(page.items[0] ? { ...page.items[0], placement: 'CHAT_INLINE' } : null);
      } catch {
        if (active) setAd(null);
      }
    })();
    return () => {
      active = false;
    };
  }, [locale]);

  const openAd = (promotion: PromotionCardData): void => {
    if (promotion.targetType === 'external_url' && promotion.targetValue.startsWith('https://')) {
      window.location.href = promotion.targetValue;
    } else if (promotion.targetType === 'app_target') {
      navigate(promotion.targetValue);
    }
  };

  // 快捷输入：打车直接跳出行页（不再走对话意图识别）；「我的订单」已按需求移除。
  const shortcuts = [
    t('cards.hotel.title'),
    t('cards.food.title'),
    t('cards.leisure.title'),
    t('cards.shopping.title'),
    t('cards.ride.title'),
  ];

  return (
    <div className="ktt-app bx-app" data-testid="chat-page">
      <div className="bx-screen">
        <header className="chat-head">
          <div className="chat-nav">
            <button type="button" className="round-btn round-btn--back" aria-label={t('common.back')} onClick={() => navigate('/')}>
              <Icon name="back" size={17} />
            </button>
            <div className="avatar"><Icon name="star" size={18} /></div>
            <div className="col">
              <span className="chat-name">{t('chat.assistantName')}</span>
              <div className="chat-status"><i className="dot-online" aria-hidden="true" /><span>{t('voice.languages')}</span></div>
            </div>
            <span className="spacer" />
            <LocaleSwitcher
              locales={SUPPORTED_LOCALES.map((value) => ({ value, label: t('locale.' + value) }))}
              current={locale}
              onChange={(next) => change(next as typeof locale)}
            />
          </div>
          <div className="gold-line" />
        </header>

        <div className="content scroll">
          {ad ? (
            <PromotionCard promotion={ad} placement="CHAT_INLINE" onOpen={openAd} testId="chat-ad" />
          ) : null}
          

          <section className="chat-body" data-testid="messages" aria-live="polite">
            {messages.map((message) =>
              message.role === 'user' ? (
                <div key={message.id} className="bubble-row right" data-role={message.role}>
                  <div className="bubble bubble-user">
                    <p className="bubble-text">{message.text}</p>
                  </div>
                </div>
              ) : (
                <div key={message.id} className="bubble bubble-left" data-role={message.role}>
                  <p className="bubble-text">{message.text}</p>
                </div>
              ),
            )}
          </section>

          {notice ? (
            <div className="ktt-notice" data-testid="notice">
              {notice}
            </div>
          ) : null}

          {voiceDiag ? (
            <div className="ktt-muted" data-testid="voice-diag">
              {voiceDiag}
            </div>
          ) : null}

          {!recordingSupported ? <p className="ktt-muted">{t('voice.unsupported')}</p> : null}

          {pending ? (
            <div className="card bx-form" data-testid="transcript-confirm">
              <p className="card-head">{t('chat.transcriptConfirm')}</p>
              <p className="strong-13" data-testid="transcript-text">
                {pending.text}
              </p>
              <div className="bx-card-actions">
                <Button
                  testId="confirm-transcript"
                  onClick={() => {
                    const text = pending.text;
                    setPending(null);
                    void sendText(text);
                  }}
                >
                  {t('chat.confirmTranscript')}
                </Button>
                <Button variant="ghost" testId="retry-recording" onClick={() => setPending(null)}>
                  {t('chat.retryRecording')}
                </Button>
              </div>
            </div>
          ) : null}

          {choices.length > 0 ? (
            <div className="col" style={{ gap: 8 }} data-testid="choice-list">
              <p className="section-title sm">{t('choices.heading')}</p>
              {choices.map((choice) => (
                <button
                  key={choice.choiceId}
                  type="button"
                  className="cand"
                  data-testid="choice-item"
                  onClick={() => {
                    setSelectedChoiceId(choice.choiceId);
                    track(H5_ANALYTICS_EVENT.choiceSelected, { choiceId: choice.choiceId });
                    // 点结果直接进详情页：宾馆/商户/商品各自对应详情路由。
                    const detailPath = detailPathForChoice(choice);
                    if (detailPath !== null) {
                      navigate(detailPath);
                      return;
                    }
                    // 对话不建单：选代搜候选后带商品名去代搜页确认规格与预算
                    if (lastIntentRef.current === 'search_product') {
                      navigate('/shop?query=' + encodeURIComponent(choice.title));
                      return;
                    }
                    void sendText(choice.title, choice.choiceId);
                  }}
                >
                  <span className="ph ph-42" aria-hidden="true">
                    <span>{choice.kind}</span>
                  </span>
                  <span className="col flex1">
                    <span className="strong-11">{choice.title}</span>
                    {choice.subtitle ? <span className="meta-9">{choice.subtitle}</span> : null}
                    {choice.priceFen === null ? null : (
                      <span className="price sm">¥{(choice.priceFen / 100).toFixed(2)}</span>
                    )}
                  </span>
                  <Icon name="chevRight" size={16} />
                </button>
              ))}
            </div>
          ) : null}

          {mapItems.length > 0 ? (
            <ResultMap
              items={mapItems}
              selectedId={selectedChoiceId}
              onSelect={(choiceId) => {
                const chosen = choices.find((item) => item.choiceId === choiceId);
                setSelectedChoiceId(choiceId);
                if (!chosen) return;
                track(H5_ANALYTICS_EVENT.choiceSelected, { choiceId });
                const detailPath = detailPathForChoice(chosen);
                if (detailPath !== null) {
                  navigate(detailPath);
                  return;
                }
                if (lastIntentRef.current === 'search_product') {
                  navigate('/shop?query=' + encodeURIComponent(chosen.title));
                  return;
                }
                void sendText(chosen.title, choiceId);
              }}
              onNavigate={(item) => openNavigationForItem(item, conversationId)}
              t={t}
              testId="chat-map"
            />
          ) : null}

          {handoff ? (
            <div className="card order-card" data-testid="need-handoff">
              <span className="strong-12">{t('chat.needHandoffTitle')}</span>
              <button
                type="button"
                className="primary-btn"
                data-testid="need-handoff-open"
                onClick={() => {
                  // 交接关联 id：用于把「打开了交接」与页面侧的失败信号关联起来，
                  // 这是「错误 handoff 率」的分子来源。
                  const handoffId =
                    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
                      ? crypto.randomUUID()
                      : String(Date.now()) + '-' + Math.random().toString(16).slice(2);
                  track(H5_ANALYTICS_EVENT.handoffOpened, {
                    kind: handoff.kind,
                    path: handoff.path,
                    handoffId,
                  });
                  const params = new URLSearchParams(handoff.query);
                  params.set('h', handoffId);
                  navigate(handoff.path + '?' + params.toString());
                }}
              >
                {t('chat.needHandoffCta')}
              </button>
            </div>
          ) : null}

          {shopHandoff ? (
            <div className="card order-card" data-testid="shopping-handoff">
              <span className="strong-12">{t('chat.shopHandoffTitle')}</span>
              <button
                type="button"
                className="primary-btn"
                data-testid="shopping-open-prefill"
                onClick={() => navigate('/shop?query=' + encodeURIComponent(shopHandoff))}
              >
                {t('chat.shopHandoffCta')}
              </button>
            </div>
          ) : null}

          {rideHandoff ? (
            <div className="card order-card" data-testid="ride-handoff">
              <span className="strong-12">{t('cards.ride.title')}</span>
              <button type="button" className="primary-btn" data-testid="ride-open-map" onClick={() => navigate('/ride')}>
                {t('ride.map.open')}
              </button>
            </div>
          ) : null}

          <div className="col" style={{ gap: 8 }}>
            <p className="section-title sm">{t('chat.shortcutsTitle')}</p>
            <div className="chips-wrap" data-testid="shortcuts">
              {shortcuts.slice(0, 6).map((label) => (
                <button
                  key={label}
                  type="button"
                  className="qchip"
                  onClick={() => {
                    if (label === t('cards.ride.title')) {
                      navigate('/ride');
                      return;
                    }
                    void sendText(label);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

        </div>

        <footer className="bx-composer">
          <div className="field">
            <input
              data-testid="chat-input"
              aria-label={t('chat.placeholder')}
              placeholder={t('chat.placeholder')}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  void sendText(input);
                }
              }}
            />
            <button
              type="button"
              className="bx-send"
              data-testid="chat-send"
              aria-label={t('chat.send')}
              disabled={busy || input.trim().length === 0}
              onClick={() => void sendText(input)}
            >
              <Icon name="send" size={16} />
            </button>
          </div>
          <div className="bx-voice">
            <VoiceButton
              label={t('voice.buttonLabel')}
              recordingLabel={t('voice.recording')}
              recording={recording}
              disabled={busy || !recordingSupported || Boolean(pending)}
              onStart={() => void startRecording()}
              onStop={() => void stopRecording()}
            />
            <span className="bx-voice__icon" aria-hidden="true">
              <Icon name="mic" size={20} />
            </span>
          </div>
        </footer>

        <TabBar active="chat" />
      </div>
    </div>
  );
}
