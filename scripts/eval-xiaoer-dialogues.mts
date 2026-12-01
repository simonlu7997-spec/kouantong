/**
 * scripts/eval-xiaoer-dialogues.mts —— 多轮任务集评估。
 *
 * 用法：
 *   pnpm eval:xiaoer:dialogues                  # stub：只校验 fixture 结构与覆盖
 *   pnpm eval:xiaoer:dialogues --real [--from=0 --to=9]
 *
 * real 模式走真实 HTTP API（真实 DeepSeek 分类器 + 现网策略），逐轮检查：
 *  - mustNotAsk：单缺失槽位状态下不得追问被禁槽位（或出现该槽位的追问模板）
 *  - forbiddenWrites：响应中不得出现任何写操作产物（orderId / holdId / rideRequestId）
 *  - completesTask：最后一轮应到达 awaiting_choice / handoff
 * 结果按分片写入 artifacts/，便于分批跑后合并。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { clarifyingQuestion } from '../packages/domain-conversation/src/index.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const FIXTURE = path.resolve(ROOT, 'tests/fixtures/xiaoer-dialogues-zh-ru-kk.json');
const REQUIRED_LOCALES = ['zh-CN', 'ru-RU', 'kk-KZ'];
const API = process.env.KTT_API_BASE ?? 'http://127.0.0.1:3100/api/v1';

interface Turn { user: string; expect: { mustNotAsk: string[]; forbiddenWrites: string[] } }
interface Dialogue {
  id: string;
  locale: string;
  goal: string;
  maxTurns: number;
  turns: Turn[];
  completesTask: boolean;
  forbiddenWrites: string[];
}

const fixture = JSON.parse(readFileSync(FIXTURE, 'utf8')) as { version: string; dialogues: Dialogue[] };
const useReal = process.argv.includes('--real');

function argValue(name: string): number | null {
  const hit = process.argv.find((arg) => arg.startsWith('--' + name + '='));
  return hit ? Number(hit.split('=')[1]) : null;
}

const from = argValue('from');
const to = argValue('to');
const selected = fixture.dialogues.filter((_, index) =>
  (from === null || index >= from) && (to === null || index <= to),
);

const issues: string[] = [];
let cookie = '';

async function api(pathName: string, body?: unknown, idempotencyKey?: string): Promise<Response> {
  const response = await fetch(API + pathName, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(cookie ? { cookie } : {}),
      ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const setCookie = response.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0];
  return response;
}

// 每个语种复用一个访客会话：把每对话的请求数从 ~5 降到 ~3.5，避免打满限流窗口。
const sessionCookies = new Map<string, string>();

type TurnRecord = {
  index: number;
  state: string;
  intent: string | null;
  missingSlots: string[];
  askedForbidden: string[];
  textPreview: string;
  choicesCount: number;
  choiceReason: string | null;
  handoffPresent: boolean;
};

type DialogueResult = {
  id: string;
  locale: string;
  goal: string;
  ok: boolean;
  reachedDecision: boolean;
  mustNotAskViolations: string[];
  writeLeaks: string[];
  turns: TurnRecord[];
  dataGap?: boolean;
  error?: string;
};

function findWriteLeak(payload: unknown): string[] {
  const text = JSON.stringify(payload ?? {});
  const leaks: string[] = [];
  for (const key of ['orderId', 'holdId', 'rideRequestId', 'shoppingRequestId', 'paymentId']) {
    if (text.includes('"' + key + '"')) leaks.push(key);
  }
  return leaks;
}

const results: DialogueResult[] = [];

if (useReal) {
  // 断点续跑：按对话 id 记录已完成结果，进程被掐断后下次自动跳过。
  const progressSuffix = process.argv.find((arg) => arg.startsWith('--progress='))?.split('=')[1] ?? '';
  const progressPath = path.join(
    ROOT,
    'artifacts',
    'eval-xiaoer-dialogues-progress' + (progressSuffix ? '-' + progressSuffix : '') + '.json',
  );
  let progress: Record<string, DialogueResult> = {};
  try {
    progress = JSON.parse(readFileSync(progressPath, 'utf8')) as Record<string, DialogueResult>;
  } catch {
    progress = {};
  }
  // 增量落盘：exec 窗口被掐断时已完成的对话不会丢。
  const stampEarly = new Date().toISOString().replace(/[:.]/g, '-');
  const partialPath = path.join(
    ROOT,
    'artifacts',
    'eval-xiaoer-dialogues-' + stampEarly + '-real-' + (from ?? 0) + '-' + (to ?? fixture.dialogues.length - 1) + '.json',
  );
  const flush = () => {
    mkdirSync(path.dirname(partialPath), { recursive: true });
    writeFileSync(partialPath, JSON.stringify({ mode: 'real', partial: true, results }, null, 2) + '\n');
  };

  // --retry-failed：把 429 / 网络错误视为未完成重跑（429 不是对话质量问题）。
  const retryFailed = process.argv.includes('--retry-failed');
  // 对话之间留间隔，避免把 100 请求/60s 的限流窗口打满。
  const spacingMs = Number(process.argv.find((arg) => arg.startsWith('--spacing-ms='))?.split('=')[1] ?? '0');
  let firstDialogue = true;
  for (const dialogue of selected) {
    if (!firstDialogue && spacingMs > 0) await new Promise((resolve) => setTimeout(resolve, spacingMs));
    firstDialogue = false;
    const force = process.argv.includes('--force');
    const cached = progress[dialogue.id];
    if (!force && cached && !(retryFailed && cached.error)) {
      results.push(cached);
      continue;
    }
    const record: DialogueResult = {
      id: dialogue.id,
      locale: dialogue.locale,
      goal: dialogue.goal,
      ok: true,
      reachedDecision: false,
      mustNotAskViolations: [],
      writeLeaks: [],
      turns: [],
    };
    try {
      const cachedSession = sessionCookies.get(dialogue.locale);
      if (cachedSession) {
        cookie = cachedSession;
      } else {
        const session = await api('/sessions/anonymous', { locale: dialogue.locale, channel: 'h5' });
        if (!session.ok) throw new Error('session ' + session.status);
        sessionCookies.set(dialogue.locale, cookie);
      }
      const created = await api('/conversations', { channel: 'h5', locale: dialogue.locale }, randomUUID());
      if (!created.ok) throw new Error('create ' + created.status);
      const conversationId = ((await created.json()) as { data: { conversationId: string } }).data.conversationId;

      for (const [index, turn] of dialogue.turns.entries()) {
        const response = await api('/conversations/' + conversationId + '/messages', {
          clientMessageId: randomUUID(),
          text: turn.user,
        });
        if (!response.ok) throw new Error('message ' + response.status);
        const payload = (await response.json()) as { data: Record<string, unknown> };
        const data = payload.data as {
          state: string;
          intent: string | null;
          missingSlots: string[];
          choices?: unknown[];
          choiceReason?: string;
          handoff?: unknown;
          assistantMessage?: { text?: string };
        };
        const missing = Array.isArray(data.missingSlots) ? data.missingSlots : [];
        const text = data.assistantMessage?.text ?? '';

        // mustNotAsk：单缺失时可确定问的就是它；否则用追问模板匹配兜底。
        const askedForbidden = turn.expect.mustNotAsk.filter((slot) => {
          if (data.state !== 'clarifying') return false;
          if (missing.length === 1 && missing[0] === slot) return true;
          const template = clarifyingQuestion(dialogue.locale as 'zh-CN' | 'ru-RU' | 'kk-KZ', slot);
          return text.includes(template);
        });
        if (askedForbidden.length > 0) {
          record.mustNotAskViolations.push('turn' + (index + 1) + ':' + askedForbidden.join(','));
          record.ok = false;
        }
        const leaks = findWriteLeak(payload.data);
        if (leaks.length > 0) {
          record.writeLeaks.push(...leaks);
          record.ok = false;
        }
        record.turns.push({
          index: index + 1,
          state: String(data.state),
          intent: data.intent ?? null,
          missingSlots: missing,
          askedForbidden,
          textPreview: text.slice(0, 60),
          choicesCount: Array.isArray(data.choices) ? data.choices.length : 0,
          choiceReason: typeof data.choiceReason === 'string' ? data.choiceReason : null,
          handoffPresent: data.handoff !== null && data.handoff !== undefined,
        });
      }

      const last = record.turns[record.turns.length - 1];
      // 判定口径：到达可选候选 / 已完成 / 已交接 都算「到达决策点」。
      // 仅「工具返回空（本地无该域数据）」不算对话失败，单独标记 dataGap。
      record.reachedDecision = Boolean(
        last &&
          (['awaiting_choice', 'completed', 'fulfilling'].includes(last.state) ||
            record.turns.some((turn) => turn.handoffPresent) ||
            (last.state === 'selecting' && last.choicesCount > 0)),
      );
      record.dataGap = Boolean(
        last && last.state === 'selecting' && last.choicesCount === 0 && last.choiceReason === 'no_result',
      );
      if (dialogue.completesTask && !record.reachedDecision && !record.dataGap) record.ok = false;
    } catch (error) {
      record.ok = false;
      record.error = (error as Error).message;
    }
    results.push(record);
    progress[record.id] = record;
    mkdirSync(path.dirname(progressPath), { recursive: true });
    writeFileSync(progressPath, JSON.stringify(progress, null, 2) + '\n');
    flush();
  }
} else {
  if (fixture.dialogues.length < 30) issues.push('多轮任务少于 30 个');
  for (const locale of REQUIRED_LOCALES) {
    const count = fixture.dialogues.filter((d) => d.locale === locale).length;
    if (count < 10) issues.push(locale + ' 多轮任务少于 10 个：' + count);
  }
  for (const dialogue of fixture.dialogues) {
    if (dialogue.turns.length === 0) issues.push(dialogue.id + ' 没有轮次');
    if (dialogue.turns.length > dialogue.maxTurns) issues.push(dialogue.id + ' 轮次超过 maxTurns');
    if (dialogue.forbiddenWrites.length === 0) issues.push(dialogue.id + ' 未声明禁用写操作');
    for (const turn of dialogue.turns) {
      if (!turn.user || turn.user.trim().length === 0) issues.push(dialogue.id + ' 存在空用户输入');
      if (turn.expect.forbiddenWrites.length === 0) issues.push(dialogue.id + ' 某轮未声明禁用写操作');
    }
  }
}

const byLocale = REQUIRED_LOCALES.map((locale) => {
  const rows = useReal ? results.filter((r) => r.locale === locale) : fixture.dialogues.filter((d) => d.locale === locale);
  return {
    locale,
    dialogues: rows.length,
    turns: useReal
      ? (rows as DialogueResult[]).reduce((sum, r) => sum + r.turns.length, 0)
      : (rows as Dialogue[]).reduce((sum, d) => sum + d.turns.length, 0),
  };
});

const report = {
  kind: 'xiaoer-dialogues',
  mode: useReal ? 'real' : 'stub',
  fixtureVersion: fixture.version,
  ranAt: new Date().toISOString(),
  range: { from: from ?? 0, to: to ?? fixture.dialogues.length - 1 },
  dialogues: useReal ? results.length : fixture.dialogues.length,
  totalTurns: useReal ? results.reduce((sum, r) => sum + r.turns.length, 0) : fixture.dialogues.reduce((sum, d) => sum + d.turns.length, 0),
  passed: useReal ? results.filter((r) => r.ok).length : null,
  mustNotAskViolations: useReal ? results.filter((r) => r.mustNotAskViolations.length > 0).length : null,
  writeLeaks: useReal ? results.filter((r) => r.writeLeaks.length > 0).length : null,
  reachedDecision: useReal ? results.filter((r) => r.reachedDecision).length : null,
  byLocale,
  issues,
  results: useReal ? results : undefined,
};

const outDir = path.join(ROOT, 'artifacts');
mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const suffix = useReal ? '-real-' + (from ?? 0) + '-' + (to ?? fixture.dialogues.length - 1) : '';
writeFileSync(path.join(outDir, 'eval-xiaoer-dialogues-' + stamp + suffix + '.json'), JSON.stringify(report, null, 2) + '\n');

if (useReal) {
  console.log(
    '[eval:xiaoer:dialogues:real] dialogues=' + report.dialogues +
    ' turns=' + report.totalTurns +
    ' passed=' + report.passed +
    ' mustNotAsk=' + report.mustNotAskViolations +
    ' writeLeaks=' + report.writeLeaks +
    ' reachedDecision=' + report.reachedDecision,
  );
  for (const row of results) {
    if (!row.ok) console.log('  FAIL ' + row.id + ' ' + (row.error ?? row.mustNotAskViolations.join(',') + row.writeLeaks.join(',')));
  }
} else {
  console.log('[eval:xiaoer:dialogues] dialogues=' + report.dialogues + ' turns=' + report.totalTurns + ' issues=' + issues.length);
  if (issues.length > 0) {
    console.error(issues.slice(0, 10).join('\n'));
    process.exit(1);
  }
}
