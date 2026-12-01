/**
 * pnpm db:check —— 结构与约束验收（ARCH_SPEC §10.2）：
 *  1) 迁移无漂移且无待应用文件；
 *  2) 业务表 + 3 个向量索引 + 3 个扩展齐备；
 *  3) 关键 CHECK / UNIQUE / FK 约束真实生效（探针在事务内执行并回滚）。
 */
import pg from 'pg';
import { DOMAIN_TABLES } from '../src/types.ts';
import { migrationStatus } from '../src/migrator.ts';
import { connectOptions, loadProjectEnv, migrationsDir } from './_env.ts';

interface Probe {
  name: string;
  sql: string;
  expected: string;
}

const PROBES: Probe[] = [
  {
    name: 'enum app_locale 拒绝非法值',
    sql: "INSERT INTO visitors (preferred_locale) VALUES ('de-DE')",
    expected: '22P02',
  },
  {
    name: 'merchants 经纬度 CHECK',
    sql: "INSERT INTO merchants (category, legal_name, display_name, address_text, longitude) VALUES ('hotel','L','D','A',200)",
    expected: '23514',
  },
  {
    name: 'audit_logs actor_type CHECK',
    sql: "INSERT INTO audit_logs (actor_type, action, resource_type) VALUES ('robot','x','y')",
    expected: '23514',
  },
  {
    name: 'user_identities 外键 visitor_id',
    sql: "INSERT INTO user_identities (visitor_id, identity_type, identity_hash) VALUES (gen_random_uuid(),'visitor_cookie', repeat('a',64))",
    expected: '23503',
  },
  {
    name: 'products (source_platform, source_product_id) 唯一',
    sql: "INSERT INTO products (source_platform, source_product_id, title_zh, source_url) VALUES ('1688','p1','t','u'), ('1688','p1','t','u')",
    expected: '23505',
  },
  {
    name: 'products.source_platform 外键',
    sql: "INSERT INTO products (source_platform, source_product_id, title_zh, source_url) VALUES ('unknown','p2','t','u')",
    expected: '23503',
  },
  {
    name: 'hotel_room_inventory 可用+占用 <= 总量',
    sql:
      "WITH m AS (INSERT INTO merchants (category, legal_name, display_name, address_text) VALUES ('hotel','L','D','A') RETURNING id), " +
      "rt AS (INSERT INTO hotel_room_types (merchant_id, code, name_zh, capacity, base_price_fen) SELECT id, 'P1', 'T', 2, 100 FROM m RETURNING id) " +
      "INSERT INTO hotel_room_inventory (room_type_id, inventory_date, total_rooms, available_rooms, held_rooms, price_fen) " +
      "SELECT id, '2026-10-08', 1, 1, 1, 100 FROM rt",
    expected: '23514',
  },
  {
    name: 'hotel_orders check_out > check_in',
    sql:
      "WITH v AS (INSERT INTO visitors (preferred_locale) VALUES ('ru-RU') RETURNING id), " +
      "m AS (INSERT INTO merchants (category, legal_name, display_name, address_text) VALUES ('hotel','L2','D','A') RETURNING id), " +
      "rt AS (INSERT INTO hotel_room_types (merchant_id, code, name_zh, capacity, base_price_fen) SELECT id, 'P2', 'T', 2, 100 FROM m RETURNING id) " +
      "INSERT INTO hotel_orders (order_no, visitor_id, merchant_id, room_type_id, check_in_date, check_out_date, guest_count, room_count, nightly_price_fen, room_amount_fen, commission_rate, commission_fen, total_payable_fen, status) " +
      "SELECT 'P2-ORDER', v.id, m.id, rt.id, '2026-10-10', '2026-10-10', 1, 1, 100, 100, 0.1, 10, 100, 'pending_payment' FROM v, m, rt",
    expected: '23514',
  },
  {
    name: 'payment_transactions provider CHECK',
    sql:
      "WITH v AS (INSERT INTO visitors (preferred_locale) VALUES ('ru-RU') RETURNING id), " +
      "m AS (INSERT INTO merchants (category, legal_name, display_name, address_text) VALUES ('hotel','L3','D','A') RETURNING id) " +
      "INSERT INTO payment_transactions (payment_no, purpose, business_order_id, payer_visitor_id, payee_merchant_id, provider, amount_fen, idempotency_key) " +
      "SELECT 'P3-PAY', 'hotel_room', gen_random_uuid(), v.id, m.id, 'wechat', 100, 'k3' FROM v, m",
    expected: '23514',
  },
  {
    name: 'staff_users.username citext 大小写不敏感唯一',
    sql:
      "INSERT INTO staff_users (merchant_id, username, password_hash, role, display_name) VALUES " +
      "(NULL, 'CaseUser', 'x', 'merchant_admin', 'D'), (NULL, 'caseuser', 'x', 'merchant_admin', 'D')",
    expected: '23505',
  },
  {
    name: 'job_queue 活跃任务 dedupe 唯一索引',
    sql:
      "INSERT INTO job_queue (job_type, payload, dedupe_key) VALUES ('sync','{}','d1'), ('sync','{}','d1')",
    expected: '23505',
  },
];

async function tableCounts(client: pg.Client): Promise<{ missing: string[]; extra: string[] }> {
  const result = await client.query<{ tablename: string }>(
    "SELECT tablename FROM pg_tables WHERE schemaname = 'public'",
  );
  const present = new Set(result.rows.map((row) => row.tablename));
  const expected = new Set<string>([...DOMAIN_TABLES, 'schema_migrations']);
  const missing = [...expected].filter((name) => !present.has(name));
  const extra = [...present].filter((name) => !expected.has(name) && !name.startsWith('spatial_ref_sys'));
  return { missing, extra };
}

async function main(): Promise<void> {
  const env = loadProjectEnv();
  const dir = migrationsDir();
  const client = new pg.Client({ connectionString: connectOptions(env).connectionString });
  await client.connect();
  const failures: string[] = [];
  try {
    const status = await migrationStatus(client as unknown as pg.Pool, dir).catch(() => null);
    if (status === null) {
      failures.push('无法读取迁移账本（请先执行 pnpm db:migrate）');
    } else {
      console.log(
        '[db:check] 迁移：已应用 ' +
          status.applied.length +
          '，待应用 ' +
          status.pending.length +
          '，漂移 ' +
          status.drifted.length +
          '，缺失 ' +
          status.missing.length,
      );
      if (status.pending.length > 0) failures.push('存在待应用迁移：' + status.pending.join(', '));
      if (status.drifted.length > 0) failures.push('存在迁移漂移：' + status.drifted.join(', '));
      if (status.missing.length > 0) failures.push('账本文件缺失：' + status.missing.join(', '));
    }

    const { missing, extra } = await tableCounts(client);
    console.log('[db:check] 表：业务表 ' + DOMAIN_TABLES.length + ' 张，缺失 ' + missing.length + '，多余 ' + extra.length);
    if (missing.length > 0) failures.push('缺少表：' + missing.join(', '));
    if (extra.length > 0) console.log('[db:check] 提示：额外表 ' + extra.join(', '));

    const extensions = await client.query<{ extname: string; extversion: string }>(
      "SELECT extname, extversion FROM pg_extension WHERE extname IN ('vector','pgcrypto','citext') ORDER BY extname",
    );
    const extNames = extensions.rows.map((row) => row.extname);
    console.log('[db:check] 扩展：' + extensions.rows.map((r) => r.extname + '=' + r.extversion).join(', '));
    for (const required of ['vector', 'pgcrypto', 'citext']) {
      if (!extNames.includes(required)) failures.push('缺少扩展：' + required);
    }

    const vectorIndexes = await client.query<{ indexname: string }>(
      "SELECT indexname FROM pg_indexes WHERE indexname IN ('idx_product_embedding_zh','idx_product_embedding_ru','idx_product_embedding_kk')",
    );
    console.log('[db:check] 三语向量索引：' + vectorIndexes.rows.length + '/3');
    if (vectorIndexes.rows.length !== 3) failures.push('向量索引数量不为 3');

    // 约束探针：全部在事务内执行并回滚，不留下任何数据。
    await client.query('BEGIN');
    try {
      for (const probe of PROBES) {
        if (probe.expected === 'SKIP') continue;
        const savepoint = 'probe_' + Math.random().toString(36).slice(2);
        await client.query('SAVEPOINT ' + savepoint);
        let observed = 'NO_ERROR';
        try {
          await client.query(probe.sql);
        } catch (error) {
          observed = (error as { code?: string }).code ?? 'UNKNOWN';
        }
        await client.query('ROLLBACK TO SAVEPOINT ' + savepoint);
        const ok = observed === probe.expected;
        console.log('[db:check] 约束探针 ' + (ok ? 'PASS' : 'FAIL') + '  ' + probe.name + '  -> ' + observed + '（期望 ' + probe.expected + '）');
        if (!ok) failures.push('约束探针失败：' + probe.name + '（得到 ' + observed + '）');
      }
      await client.query('ROLLBACK');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      failures.push('约束探针执行异常：' + (error as Error).message);
    }
  } finally {
    await client.end();
  }

  if (failures.length > 0) {
    console.error('[db:check] 失败：');
    for (const failure of failures) console.error('  - ' + failure);
    process.exitCode = 1;
    return;
  }
  console.log('[db:check] OK：迁移无漂移、结构齐备、关键约束生效');
}

main().catch((error: unknown) => {
  console.error('[db:check] 失败：', error);
  process.exitCode = 1;
});
