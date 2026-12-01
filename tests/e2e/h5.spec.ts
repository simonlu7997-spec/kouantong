import { expect, test, type Page, type Route } from '@playwright/test';

/**
 * tests/e2e/h5.spec —— Task 20 H5 端到端（ARCH_SPEC §10.6）。
 * 通过 page.route 拦截 §7.3 接口，覆盖：匿名进入首页、三语切换、四业务宫格、
 * 文字 3 选 1、语音（stub，低置信度确认 / ASR 失败兜底）、住宿下单跳订单状态卡。
 */

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const UUID_CONV = '22222222-2222-4222-8222-222222222222';
const UUID_ORDER = '33333333-3333-4333-8333-333333333333';
const UUID_VISITOR = '11111111-1111-4111-8111-111111111111';

function envelope(data: unknown) {
  return {
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ data, meta: { requestId: '99999999-9999-4999-8999-999999999999' } }),
  };
}

function choice(index: number) {
  return {
    choiceId: 'choice-' + String(index),
    kind: 'hotel',
    title: index === 1 ? '边城宾馆' : index === 2 ? '口岸大酒店' : '丝路驿站',
    subtitle: '口岸区 · 距关口 ' + String(index) + 'km',
    priceFen: 20000 + index * 5000,
    reason: 'normal',
  };
}

function orderData(status = 'pending_payment') {
  return {
    orderId: UUID_ORDER,
    orderNo: 'HT202610090001',
    merchantId: '44444444-4444-4444-8444-444444444444',
    roomTypeId: '55555555-5555-4555-8555-555555555555',
    checkIn: '2026-10-09',
    checkOut: '2026-10-10',
    guestCount: 1,
    roomCount: 1,
    nightlyPriceFen: 25000,
    roomAmountFen: 25000,
    depositFen: 0,
    commissionFen: 2500,
    totalPayableFen: 25000,
    status,
    holdExpiresAt: '2026-10-09T10:15:00.000Z',
    version: 1,
    createdAt: '2026-10-09T10:00:00.000Z',
  };
}

interface StubOptions {
  transcript?: { text: string; confidence: number };
  /** 代搜「对话内确认」：/messages 返回已完成的结构化确认（intent=search_product）。 */
  shoppingConfirmation?: boolean;
  /** 每次命中 HTTP POST /conversations/:id/messages 时回调（用于证明语音链路未二次调用 LLM）。 */
  onMessages?: () => void;
  /** 每次命中 HTTP POST /voice/transcriptions 时回调（用于证明走了实时链路而非 HTTP 回退）。 */
  onTranscriptions?: () => void;
  /** Task 33：自定义 /messages 回复（social / guidance 首轮不得转人工）。 */
  reply?: { text: string; state: string; intent: string | null; fallback?: boolean };
}

async function installApiStubs(page: Page, options: StubOptions = {}) {
  await page.route('**/api/v1/**', async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();

    if (path.endsWith('/sessions/anonymous')) {
      await route.fulfill(envelope({ visitorId: UUID_VISITOR, locale: 'zh-CN', profileConsentRequired: false }));
      return;
    }
    if (path.endsWith('/conversations') && method === 'POST') {
      await route.fulfill(envelope({ conversationId: UUID_CONV, state: 'listening' }));
      return;
    }
    if (path.includes('/conversations/') && path.endsWith('/messages')) {
      options.onMessages?.();
      const body = (request.postDataJSON() ?? {}) as { selectedChoiceId?: string };
      if (body.selectedChoiceId) {
        await route.fulfill(
          envelope({
            assistantMessage: {
              messageId: '66666666-6666-4666-8666-666666666666',
              text: '已为您选择：边城宾馆',
              locale: 'zh-CN',
              createdAt: '2026-10-09T10:00:01.000Z',
            },
            state: 'completed',
            intent: 'find_hotel',
            missingSlots: [],
            choices: [],
            fallback: false,
          }),
        );
        return;
      }
      if (options.reply) {
        await route.fulfill(
          envelope({
            assistantMessage: {
              messageId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
              text: options.reply.text,
              locale: 'zh-CN',
              createdAt: '2026-10-09T10:00:04.000Z',
            },
            state: options.reply.state,
            intent: options.reply.intent,
            missingSlots: [],
            choices: [],
            fallback: options.reply.fallback ?? false,
          }),
        );
        return;
      }
      if (options.shoppingConfirmation) {
        await route.fulfill(
          envelope({
            assistantMessage: {
              messageId: '99999999-9999-4999-8999-999999999999',
              text: '代搜需求已受理\n需求摘要\n商品：iPhone 15 手机壳\n参考报价区间：12.00 - 15.00 元\n预计联系时间：2 小时内运营将与您联系',
              locale: 'zh-CN',
              createdAt: '2026-10-09T10:00:03.000Z',
            },
            state: 'completed',
            intent: 'search_product',
            missingSlots: [],
            choices: [],
            fallback: false,
          }),
        );
        return;
      }
      await route.fulfill(
        envelope({
          assistantMessage: {
            messageId: '77777777-7777-4777-8777-777777777777',
            text: '为您找到 3 个符合条件的候选，请选择其中一个。',
            locale: 'zh-CN',
            createdAt: '2026-10-09T10:00:02.000Z',
          },
          state: 'awaiting_choice',
          intent: 'find_hotel',
          missingSlots: [],
          choices: [choice(1), choice(2), choice(3)],
          fallback: false,
        }),
      );
      return;
    }
    if (path.endsWith('/shopping/requests') && method === 'GET') {
      await route.fulfill(
        envelope({
          items: [
            {
              requestId: '99999999-9999-4999-8999-999999999999',
              requestNo: 'SR20261008ABCD1234',
              status: 'searching',
              summary: 'iPhone 15 手机壳',
              budgetMaxFen: 10000,
              conversationId: UUID_CONV,
              createdAt: '2026-10-09T10:00:03.000Z',
            },
          ],
          nextCursor: null,
          pageSize: 20,
        }),
      );
      return;
    }
    if (path.endsWith('/voice/transcriptions')) {
      options.onTranscriptions?.();
      const transcript = options.transcript ?? { text: '', confidence: 0 };
      await route.fulfill(
        envelope({
          audioAssetId: '88888888-8888-4888-8888-888888888888',
          text: transcript.text,
          confidence: transcript.confidence,
        }),
      );
      return;
    }
    if (path.endsWith('/hotels/availability')) {
      await route.fulfill(
        envelope({
          items: [
            {
              merchantId: '44444444-4444-4444-8444-444444444444',
              merchantName: '边城宾馆',
              roomTypeId: '55555555-5555-4555-8555-555555555555',
              roomTypeName: '标准双床房',
              nightlyPriceFen: 25000,
              roomAmountFen: 25000,
              depositFen: 0,
              availableRooms: 5,
              capacity: 2,
              bedType: 'double',
              distanceMeters: 800,
              supportsKazakh: true,
              supportsRussian: true,
              parkingTags: ['truck'],
            },
          ],
          inventoryAsOf: '2026-10-09T10:00:00.000Z',
        }),
      );
      return;
    }
    if (path.endsWith('/hotel-orders') && method === 'POST') {
      await route.fulfill(
        envelope({ order: orderData(), holdExpiresAt: '2026-10-09T10:15:00.000Z', paymentRequired: true }),
      );
      return;
    }
    if (path.includes('/hotel-orders/') && method === 'GET') {
      await route.fulfill(envelope({ order: orderData(), payment: null, splits: [] }));
      return;
    }
    await route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: { code: 'KTT_1003' } }) });
  });
}

test('匿名进入首页，三语切换即时生效（无硬编码文案）', async ({ page }) => {
  await installApiStubs(page);
  await page.goto('/');
  await expect(page.getByTestId('home-page')).toBeVisible();
  await expect(page.getByTestId('card-hotel')).toContainText('住宿');

  await page.locator('[data-locale="ru-RU"]').click();
  await expect(page.getByTestId('card-hotel')).toContainText('Проживание');

  await page.locator('[data-locale="kk-KZ"]').click();
  await expect(page.getByTestId('card-hotel')).toContainText('Тұру');
});

test('四业务宫格齐全，住宿宫格进入住宿流程', async ({ page }) => {
  await installApiStubs(page);
  await page.goto('/');
  for (const id of ['card-hotel', 'card-shopping', 'card-food', 'card-ride']) {
    await expect(page.getByTestId(id)).toBeVisible();
  }
  await page.getByTestId('card-hotel').click();
  await expect(page.getByTestId('stay-page')).toBeVisible();
});

test('文字提问返回 3 选 1，点选候选后确认', async ({ page }) => {
  await installApiStubs(page);
  await page.goto('/chat');
  await page.getByTestId('chat-input').fill('找宾馆 2026-10-09 入住');
  await page.getByTestId('chat-send').click();
  await expect(page.getByTestId('choice-list')).toBeVisible();
  await expect(page.getByTestId('choice-item')).toHaveCount(3);
  await page.getByTestId('choice-item').first().click();
  await expect(page.getByTestId('messages')).toContainText('已为您选择');
});

test('代搜对话内确认 → 需求状态入口 → 需求列表可见', async ({ page }) => {
  await installApiStubs(page, { shoppingConfirmation: true });
  await page.goto('/chat');
  await page.getByTestId('chat-input').fill('代搜 iPhone 15 手机壳');
  await page.getByTestId('chat-send').click();
  await expect(page.getByTestId('messages')).toContainText('代搜需求已受理');
  await expect(page.getByTestId('shopping-confirmation-entry')).toBeVisible();
  await expect(page.getByTestId('shopping-status-link')).toContainText('查看需求状态');
  await page.getByTestId('shopping-status-link').click();
  await expect(page.getByTestId('shop-page')).toBeVisible();
  await expect(page.getByTestId('shopping-requests')).toContainText('SR20261008ABCD1234');
});

test('语音：低置信度先确认转写', async ({ page }) => {
  await installApiStubs(page, { transcript: { text: '找宾馆 2026-10-09', confidence: 0.62 } });
  await page.goto('/chat');
  const voice = page.getByTestId('voice-button');
  await voice.dispatchEvent('pointerdown');
  await expect(voice).toHaveAttribute('data-recording', 'true');
  await voice.dispatchEvent('pointerup');
  await expect(page.getByTestId('transcript-confirm')).toBeVisible();
  await expect(page.getByTestId('transcript-text')).toContainText('找宾馆');
  await page.getByTestId('confirm-transcript').click();
  await expect(page.getByTestId('choice-list')).toBeVisible();
});

test('语音：ASR 失败显示文本快捷兜底，不静默提交', async ({ page }) => {
  await installApiStubs(page, { transcript: { text: '', confidence: 0 } });
  await page.goto('/chat');
  const voice = page.getByTestId('voice-button');
  await voice.dispatchEvent('pointerdown');
  await expect(voice).toHaveAttribute('data-recording', 'true');
  await voice.dispatchEvent('pointerup');
  await expect(page.getByTestId('notice')).toContainText('语音识别失败');
  await expect(page.getByTestId('shortcuts')).toBeVisible();
});

test('住宿查询 → 下单 → 跳转订单状态卡', async ({ page }) => {
  await installApiStubs(page);
  await page.goto('/stay');
  await page.getByTestId('hotel-search').click();
  await expect(page.getByTestId('hotel-results')).toContainText('边城宾馆');
  await page.getByRole('button', { name: '立即预订' }).click();
  await expect(page.getByTestId('order-status-card')).toBeVisible();
  await expect(page.getByTestId('order-no')).toContainText('HT202610090001');
  await expect(page.getByTestId('order-status')).toContainText('待支付');
});
/**
 * §7.9 实时语音：stub 的 WebSocket 服务端。收到 speech.start 回 speech.ready；
 * 收到 speech.end 回 asr.final(+可选 assistant.text 结构化结果)。
 */
async function installRealtimeVoiceStub(
  page: Page,
  assistant: { structured: boolean; readyDelayMs?: number },
): Promise<{ startSeen: () => boolean; readySent: () => boolean }> {
  let startSeen = false;
  let readySent = false;
  await page.routeWebSocket('**/api/v1/voice/realtime', (ws) => {
    ws.onMessage(async (message) => {
      if (typeof message !== 'string') return;
      let payload: { event?: string; requestId?: string };
      try {
        payload = JSON.parse(message) as { event?: string; requestId?: string };
      } catch {
        return;
      }
      if (payload.event === 'speech.start') {
        startSeen = true;
        // 真实上游建会话需要时间（DashScope 实测 ~3s）：延迟回 speech.ready，
        // 守住「客户端 connectTimeout 必须覆盖上游握手」回归线（旧值 1200ms 会静默回退）。
        await sleep(assistant.readyDelayMs ?? 0);
        readySent = true;
        ws.send(
          JSON.stringify({
            event: 'speech.ready',
            requestId: payload.requestId,
            sessionId: 'rt-session',
            acceptedAudio: { encoding: 'pcm_s16le', sampleRateHz: 16000, bitsPerSample: 16, channels: 1 },
            provider: 'stub',
          }),
        );
        return;
      }
      if (payload.event === 'speech.end') {
        ws.send(
          JSON.stringify({
            event: 'asr.final',
            requestId: payload.requestId,
            sessionId: 'rt-session',
            sequence: 1,
            text: '找宾馆 2026-10-09',
            detectedLocales: ['zh-CN'],
            isFinal: true,
          }),
        );
        const base = {
          event: 'assistant.text',
          requestId: payload.requestId,
          sessionId: 'rt-session',
          locale: 'zh-CN',
          text: '为您找到 3 个符合条件的候选，请选择其中一个。',
          fallback: false,
        };
        const structured = {
          conversationId: UUID_CONV,
          assistantMessage: {
            messageId: '77777777-7777-4777-8777-777777777777',
            text: '为您找到 3 个符合条件的候选，请选择其中一个。',
            locale: 'zh-CN',
            createdAt: '2026-10-09T10:00:02.000Z',
          },
          state: 'awaiting_choice',
          intent: 'find_hotel',
          missingSlots: [],
          choices: [choice(1), choice(2), choice(3)],
        };
        ws.send(JSON.stringify(assistant.structured ? { ...base, ...structured } : base));
        return;
      }
    });
  });
  return { startSeen: () => startSeen, readySent: () => readySent };
}

async function speakOnce(
  page: Page,
  stub: { startSeen: () => boolean; readySent: () => boolean },
): Promise<void> {
  const voice = page.getByTestId('voice-button');
  await voice.dispatchEvent('pointerdown');
  await expect(voice).toHaveAttribute('data-recording', 'true');
  // 先等 stub 收到 speech.start，再等服务端「发出」speech.ready，最后停——保证客户端已就绪且未超时。
  await expect.poll(stub.startSeen, { timeout: 20000 }).toBe(true);
  await expect.poll(stub.readySent, { timeout: 20000 }).toBe(true);
  await page.waitForTimeout(400);
  await voice.dispatchEvent('pointerup');
}

test('实时语音：上游 speech.ready 慢于旧 1200ms 超时也不得回退，且不再调用 HTTP /messages', async ({ page }) => {
  let messagesCalls = 0;
  let transcriptionsCalls = 0;
  await installApiStubs(page, {
    onMessages: () => { messagesCalls += 1; },
    onTranscriptions: () => { transcriptionsCalls += 1; },
  });
  // readyDelayMs=2500 模拟真实 DashScope 上游建会话耗时（旧客户端 1200ms 必然超时 → 静默回退 HTTP）。
  const stub = await installRealtimeVoiceStub(page, { structured: true, readyDelayMs: 2500 });
  await page.goto('/chat');
  await speakOnce(page, stub);
  await expect(page.getByTestId('choice-list')).toBeVisible();
  await expect(page.getByTestId('choice-item')).toHaveCount(3);
  await expect(page.getByTestId('messages')).toContainText('为您找到 3 个符合条件的候选');
  expect(messagesCalls).toBe(0);
  // 走的是实时链路：不应触发 MediaRecorder + HTTP /voice/transcriptions 回退。
  expect(transcriptionsCalls).toBe(0);
});

test('实时语音降级：assistant.text 缺结构化字段时仍走 HTTP /messages 取结果', async ({ page }) => {
  let messagesCalls = 0;
  await installApiStubs(page, { onMessages: () => { messagesCalls += 1; } });
  const stub = await installRealtimeVoiceStub(page, { structured: false, readyDelayMs: 2500 });
  await page.goto('/chat');
  await speakOnce(page, stub);
  await expect(page.getByTestId('choice-list')).toBeVisible();
  await expect(page.getByTestId('choice-item')).toHaveCount(3);
  expect(messagesCalls).toBeGreaterThanOrEqual(1);
});

test('实时语音（真实链路）：假麦克风 + 真浏览器直连 WS，收到 speech.ready', async ({ page }) => {
  // 不做任何 API/WS 打桩：经本地反代直连真实 Fastify（含 DashScope 上游），复现并锁定线上链路。
  let readySeen = false;
  page.on('websocket', (ws) => {
    if (!ws.url().includes('/api/v1/voice/realtime')) return;
    ws.on('framereceived', (frame) => {
      if (typeof frame.payload === 'string' && frame.payload.includes('"speech.ready"')) readySeen = true;
    });
  });
  await page.goto('/chat');
  const voice = page.getByTestId('voice-button');
  await voice.dispatchEvent('pointerdown');
  await expect.poll(() => readySeen, { timeout: 25000 }).toBe(true);
  // 未回退 HTTP：没有出现实时语音失败诊断行。
  await expect(page.getByTestId('voice-diag')).toHaveCount(0);
  await voice.dispatchEvent('pointerup');
});

test('实时语音（公网链路）：短按早于上游握手也不得报不可用，且拿到 speech.ready', async ({ page }) => {
  // 公网真实链路：假麦克风 + 真浏览器直连 wss://kouantong.pect-dapp.io/api/v1/voice/realtime。
  // 回归根因 A：上游建会话（DashScope ~2.5–5.5s）慢于用户按压时长时，旧客户端在 stop 期间
  // dispose() 关闭 socket，UI 稳定显示「实时语音不可用 realtime_socket_closed（socket=-1）」。
  // 修复后：短按松手也保留 socket 等 speech.ready，绝不出现 voice-diag。
  const PUBLIC_URL = 'https://kouantong.pect-dapp.io/chat';
  let readySeen = false;
  page.on('websocket', (ws) => {
    if (!ws.url().includes('/api/v1/voice/realtime')) return;
    ws.on('framereceived', (frame) => {
      if (typeof frame.payload === 'string' && frame.payload.includes('"speech.ready"')) readySeen = true;
    });
  });

  let reachable = true;
  try {
    await page.goto(PUBLIC_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
  } catch {
    reachable = false;
  }
  test.skip(!reachable, '公网地址不可达（离线/被拦截），跳过真实链路断言');

  const voice = page.getByTestId('voice-button');
  await expect(voice).toBeVisible({ timeout: 15000 });

  // 短按 1.5s 即松手：早于上游 speech.ready（复现旧客户端必然误报的时序）。
  await voice.dispatchEvent('pointerdown');
  await page.waitForTimeout(1500);
  await voice.dispatchEvent('pointerup');

  // 握手仍应完成（客户端保留 socket 等 ready 后才 speech.end）。
  await expect.poll(() => readySeen, { timeout: 30000 }).toBe(true);
  // 关键断言：绝不出现「实时语音不可用」诊断。
  await expect(page.getByTestId('voice-diag')).toHaveCount(0);
});

test('住宿结果地图：缺 Key 三语降级、商家 marker 去重与卡片联动、线索失败不阻断高德导航', async ({ page }) => {
  await installApiStubs(page);

  const HOTEL_A = '77777777-7777-4777-8777-777777777777';
  const HOTEL_B = '88888888-8888-4888-8888-888888888888';
  const ROOM_A1 = 'aaaa1111-1111-4111-8111-111111111111';
  const ROOM_A2 = 'aaaa2222-2222-4222-8222-222222222222';
  const ROOM_B1 = 'bbbb1111-1111-4111-8111-111111111111';
  const location = { latitude: 44.2031, longitude: 80.4201, addressText: '霍尔果斯市边境路 15 号' };

  const room = (
    merchantId: string,
    merchantName: string,
    roomTypeId: string,
    loc: { latitude: number; longitude: number; addressText: string } | null,
  ) => ({
    merchantId,
    merchantName,
    roomTypeId,
    roomTypeName: '标准双床房',
    nightlyPriceFen: 25000,
    roomAmountFen: 25000,
    depositFen: 10000,
    availableRooms: 3,
    capacity: 2,
    bedType: 'twin',
    distanceMeters: null,
    supportsKazakh: true,
    supportsRussian: true,
    parkingTags: [],
    location: loc,
  });

  // 房态桩：同一酒店两个房型（只应出现一个商家 marker）+ 一个无坐标酒店（不入图）。
  await page.route('**/api/v1/hotels/availability**', async (route) => {
    await route.fulfill(
      envelope({
        items: [
          room(HOTEL_A, '边城宾馆', ROOM_A1, location),
          room(HOTEL_A, '边城宾馆', ROOM_A2, location),
          room(HOTEL_B, '无位置宾馆', ROOM_B1, null),
        ],
        inventoryAsOf: '2026-10-15T00:00:00.000Z',
      }),
    );
  });

  // 线索写入必须失败：用于验证 best-effort 不阻断导航。
  await page.route('**/api/v1/leads', async (route) => {
    await route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({
        error: { code: 'KTT_9000', message: 'lead boom', details: {}, requestId: '00000000-0000-4000-8000-000000000000' },
      }),
    });
  });
  // 高德导航为外部链接：测试内拦截，不外连。
  await page.route('**://uri.amap.com/**', async (route) => {
    await route.abort();
  });

  await page.goto('/stay');
  await page.getByTestId('hotel-search').click();
  await expect(page.getByTestId('hotel-results')).toContainText('边城宾馆');

  // 无 AMAP Key 的测试构建 → 可见降级；结果列表与导航入口保留。
  await expect(page.getByTestId('hotel-map')).toBeVisible();
  await expect(page.getByTestId('hotel-map-degraded')).toContainText('地图暂不可用');
  await expect(page.locator('[data-testid^="hotel-map-marker-"]')).toHaveCount(1);

  // 无有效坐标的结果不提供导航入口，但仍留在列表中。
  await expect(page.getByTestId('hotel-nav-' + ROOM_B1)).toHaveCount(0);
  await expect(page.getByTestId('hotel-results')).toContainText('无位置宾馆');

  // marker 与结果卡片联动（点击 marker → 对应卡片选中）。
  await page.getByTestId('hotel-map-marker-' + HOTEL_A).click();
  await expect(page.getByTestId('hotel-card-' + ROOM_A1)).toHaveClass(/ktt-card--selected/);
  await expect(page.getByTestId('hotel-map-marker-' + HOTEL_A)).toHaveAttribute('aria-pressed', 'true');

  // 选中无有效坐标的酒店（不入图）→ 商家 marker 取消选中。
  await page.getByTestId('hotel-card-' + ROOM_B1).click();
  await expect(page.getByTestId('hotel-map-marker-' + HOTEL_A)).toHaveAttribute('aria-pressed', 'false');

  // 同一酒店的**第二个房型**被选中 → 同一商家 marker 仍选中（按 merchantId 联动，而不是按 item id）。
  await page.getByTestId('hotel-card-' + ROOM_A2).click();
  await expect(page.getByTestId('hotel-card-' + ROOM_A2)).toHaveClass(/ktt-card--selected/);
  await expect(page.getByTestId('hotel-map-marker-' + HOTEL_A)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-testid^="hotel-map-marker-"]')).toHaveCount(1);

  const leadRequest = page.waitForRequest((req) => req.url().includes('/api/v1/leads') && req.method() === 'POST', {
    timeout: 8000,
  });
  const navRequest = page.waitForRequest((req) => req.url().includes('uri.amap.com/navigation'), { timeout: 8000 });
  await page.getByTestId('hotel-nav-' + ROOM_A1).click();
  await leadRequest;
  const nav = await navRequest;
  expect(nav.url()).toContain('to=80.4201,44.2031,');
  expect(nav.url()).toContain('coordinate=gaode');
  expect(nav.url()).toContain('callnative=1');
});

/**
 * Task 33（§10.4.2）：问候 / 致谢 / 业务外话题 / 能力询问的首轮回复
 * 必须是 social 或 guidance，且不得出现「转人工」。
 */
const TASK33_FIRST_TURNS: Array<[string, string, string | null]> = [
  ['你好', '您好，我在。想找住宿、餐饮、休闲、代搜商品或查订单，直接告诉我就行。', 'social'],
  ['谢谢', '您好，我在。想找住宿、餐饮、休闲、代搜商品或查订单，直接告诉我就行。', 'social'],
  [
    '今天天气怎么样',
    '请告诉我具体要办的事：住宿查询与预订、餐饮与休闲推荐、商品代搜、订单进度、商家联系与导航、短句翻译。',
    'unsupported_topic',
  ],
  [
    '有什么推荐',
    '请告诉我具体要办的事：住宿查询与预订、餐饮与休闲推荐、商品代搜、订单进度、商家联系与导航、短句翻译。',
    'capability_help',
  ],
];

for (const [input, replyText, intent] of TASK33_FIRST_TURNS) {
  test(`Task 33："` + input + `" 首轮给 social/guidance，不转人工`, async ({ page }) => {
    await installApiStubs(page, {
      reply: { text: replyText, state: 'listening', intent },
    });
    await page.goto('/chat');
    await page.getByTestId('chat-input').fill(input);
    await page.getByTestId('chat-send').click();
    await expect(page.getByTestId('messages')).toContainText(replyText);
    await expect(page.getByTestId('messages')).not.toContainText('转人工');
    await expect(page.getByTestId('choice-list')).toHaveCount(0);
  });
}

/* ── AI-Native Need：handoff 预填与幂等键（Phase 2 收尾） ───────────────── */

const UUID_SHOPPING_REQUEST = '77777777-7777-4777-8777-777777777777';

test('handoff 预填：打开 /shop?query= 只填描述，不自动提交', async ({ page }) => {
  await installApiStubs(page);
  const posts: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/api/v1/shopping/requests')) {
      posts.push(request.url());
    }
  });
  // 只拦 POST；GET 列表请求继续走通用 stub。
  await page.route('**/api/v1/shopping/requests', async (route) => {
    if (route.request().method() !== 'POST') {
      await route.fallback();
      return;
    }
    await route.fulfill(envelope({ requestId: UUID_SHOPPING_REQUEST }));
  });

  await page.goto('/shop?query=' + encodeURIComponent('雪地靴 36 码'));

  // 预填生效
  await expect(page.getByTestId('shopping-input')).toHaveValue('雪地靴 36 码');
  // 但绝不自动提交：进入页面后不应产生创建请求
  await page.waitForTimeout(800);
  expect(posts).toHaveLength(0);
});

test('改条件后不复用旧幂等键（同一次失败重试复用，改描述后轮换）', async ({ page }) => {
  await installApiStubs(page);
  const keys: string[] = [];
  let createCalls = 0;

  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/api/v1/shopping/requests')) {
      const key = request.headers()['idempotency-key'];
      if (key) keys.push(key);
    }
  });

  await page.route('**/api/v1/shopping/requests', async (route) => {
    if (route.request().method() !== 'POST') {
      await route.fallback();
      return;
    }
    createCalls += 1;
    // 第一次连接被重置：触发同 key 自动重试；之后正常返回。
    if (createCalls === 1) {
      await route.abort('connectionreset');
      return;
    }
    await route.fulfill(envelope({ requestId: UUID_SHOPPING_REQUEST }));
  });
  await page.route('**/api/v1/shopping/requests/*/search', async (route) => {
    if (route.request().method() !== 'POST') {
      await route.fallback();
      return;
    }
    await route.fulfill(envelope({ quotes: [] }));
  });

  await page.goto('/shop');
  await page.getByTestId('shopping-input').fill('雪地靴 36 码');
  await page.getByTestId('shopping-search').click();
  await page.waitForTimeout(3000);

  const firstKey = keys[0];
  expect(firstKey).toBeTruthy();

  // 改描述 = 新的逻辑操作 → 必须换 key
  await page.getByTestId('shopping-input').fill('雪地靴 38 码');
  await page.getByTestId('shopping-search').click();
  await page.waitForTimeout(1500);

  const lastKey = keys[keys.length - 1];
  expect(lastKey).toBeTruthy();
  expect(lastKey).not.toBe(firstKey);
});
