#!/usr/bin/env node
/**
 * scripts/reclassify-amap-merchants.mts —— 按当前类目规则重算高德导入商家的三级类目。
 *
 * 用途：映射规则演进后（例如新增「垂钓 / 露营」），把已入库的 amap 商家重新归类，
 *      覆盖 draft / active / archived 全状态，但**只改 data_source='amap' 的行**。
 *
 * 用法：
 *   node --no-warnings scripts/reclassify-amap-merchants.mts            # dry-run
 *   node --no-warnings scripts/reclassify-amap-merchants.mts --apply    # 落库
 */
import { createPool } from '../packages/db/src/client.ts';
import { connectOptions, loadProjectEnv } from '../packages/db/scripts/_env.ts';
import { legacyCategoryFor, mapAmapCategory } from './lib/amap-category-map.mts';

const apply = process.argv.includes('--apply');
const pool = createPool(connectOptions(loadProjectEnv()));
const client = await pool.connect();
try {
  const rows = await client.query(
    "select id, display_name, category_code, status, raw_payload from merchants where data_source='amap'",
  );
  const changes: Array<{ id: string; name: string; from: string; to: string; status: string }> = [];
  for (const row of rows.rows) {
    const poi = row.raw_payload ?? {};
    const next = mapAmapCategory({ name: poi.name ?? row.display_name, type: poi.type, typecode: poi.typecode });
    if (!next || next === row.category_code) continue;
    changes.push({ id: row.id, name: row.display_name, from: row.category_code ?? '(null)', to: next, status: row.status });
  }

  const summary = changes.reduce<Record<string, number>>((acc, item) => {
    const key = item.from + ' → ' + item.to;
    acc[key] = (acc[key] ?? 0) + 1;
    return acc;
  }, {});
  console.log('扫描:', rows.rowCount, '条；需要改类目:', changes.length, '条');
  console.log('变更分布:', JSON.stringify(summary, null, 0));
  for (const item of changes.slice(0, 12)) {
    console.log('  - [' + item.status + '] ' + item.name + ': ' + item.from + ' → ' + item.to);
  }

  if (!apply) {
    console.log('\n[dry-run] 未写库。确认后加 --apply 执行。');
  } else if (changes.length > 0) {
    await client.query('BEGIN');
    for (const item of changes) {
      await client.query('update merchants set category_code=$1, category=$2, updated_at=now() where id=$3', [
        item.to,
        legacyCategoryFor(item.to),
        item.id,
      ]);
    }
    await client.query('COMMIT');
    console.log('\n已更新:', changes.length, '条');
  }
} catch (error) {
  await client.query('ROLLBACK').catch(() => undefined);
  console.error('失败已回滚:', (error as Error).message);
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}
