import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { moduleDescription, moduleName } from '../src/index.ts';
import { checksumOf, listMigrationFiles, stripOuterTransaction } from '../src/migrator.ts';

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url).pathname;
const SPEC_PATH = new URL('../../../ARCH_SPEC.md', import.meta.url).pathname;
const MIGRATOR_SRC = new URL('../src/migrator.ts', import.meta.url).pathname;

/** 从 ARCH_SPEC §6.2 中抽取 sql 代码块（冻结基线，不得改写）。 */
async function specDdlBlock(): Promise<string> {
  const spec = await readFile(SPEC_PATH, 'utf8');
  const lines = spec.split('\n');
  const start = lines.findIndex(
    (line, index) => line.trim() === '```sql' && lines[index + 1]?.trim() === 'BEGIN;',
  );
  if (start < 0) throw new Error('未在 ARCH_SPEC §6.2 找到 sql 代码块');
  const end = lines.findIndex((line, index) => index > start && line.trim() === '```');
  if (end < 0) throw new Error('sql 代码块未闭合');
  return lines.slice(start + 1, end).join('\n') + '\n';
}

/** 从 ARCH_SPEC §6.2.1 读取机器可读的业务表清单（迁移建表的唯一事实来源）。 */
async function specTableInventory(): Promise<string[]> {
  const spec = await readFile(SPEC_PATH, 'utf8');
  const marker = '#### 6.2.1 业务表清单（机器可读）';
  const markerIndex = spec.indexOf(marker);
  if (markerIndex < 0) throw new Error('未在 ARCH_SPEC 找到 §6.2.1 业务表清单');
  const rest = spec.slice(markerIndex);
  const nextSection = rest.indexOf('### 6.3 ', 1);
  const section = nextSection < 0 ? rest : rest.slice(0, nextSection);
  // 清单块内每行一个表名；其余是中文说明，不会命中该模式。
  return section
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^[a-z][a-z0-9_]*$/.test(line));
}

/** 汇总全部迁移文件里 CREATE TABLE 的表名（保持首次出现顺序，便于定位重复）。 */
function migrationCreatedTables(files: Array<{ name: string; sql: string }>): string[] {
  const tables: string[] = [];
  for (const file of files) {
    const pattern = /CREATE TABLE (?:IF NOT EXISTS )?([a-z0-9_]+)/g;
    let match: RegExpExecArray | null = pattern.exec(file.sql);
    while (match !== null) {
      tables.push(match[1] as string);
      match = pattern.exec(file.sql);
    }
  }
  return tables;
}

/**
 * 唯一的已登记偏差：PostgreSQL 16 中 array_to_string(anyarray, text) 为 STABLE，
 * 不能用于生成列；migration 因此引入 IMMUTABLE 包装函数。
 * 归一化后必须与 §6.2 逐字一致，防止任何"自行发明表结构"。
 * 实现刻意不使用正则，避免转义歧义。
 */
function normalizeDocumentedDeviation(sql: string): string {
  const beginIndex = sql.indexOf('BEGIN;');
  const withoutHeader = beginIndex >= 0 ? sql.slice(beginIndex) : sql;
  const helperEnd = withoutHeader.indexOf('CREATE TABLE product_translations (');
  // migration 文件用“偏差 1 相关”标注；ARCH_SPEC v1.0.1 回填后该注释位于代码块内且措辞不同。
  const helperMarkers = ['-- 偏差 1 相关', '-- PostgreSQL 16 的 array_to_string'];
  let helperStart = -1;
  for (const marker of helperMarkers) {
    const index = withoutHeader.indexOf(marker);
    if (index >= 0 && (helperStart < 0 || index < helperStart)) helperStart = index;
  }
  const withoutHelper =
    helperStart >= 0 && helperEnd > helperStart
      ? withoutHeader.slice(0, helperStart) + withoutHeader.slice(helperEnd)
      : withoutHeader;
  return withoutHelper.split('ktt_array_to_string_immutable(').join('array_to_string(');
}

function removeKnownIncrementalBlock(sql: string, startNeedle: string, endNeedle: string): string {
  const start = sql.indexOf(startNeedle);
  if (start < 0) return sql;
  const end = sql.indexOf(endNeedle, start);
  if (end < 0) return sql;
  return sql.slice(0, start) + sql.slice(end + endNeedle.length);
}

function normalizeSpecBackToInitialMigration(sql: string): string {
  let out = sql;
  out = removeKnownIncrementalBlock(
    out,
    'CREATE TABLE profile_memory_facts (',
    '  WHERE source_message_id IS NOT NULL;\n\n',
  );
  out = removeKnownIncrementalBlock(
    out,
    'CREATE TABLE conversation_memory_summaries (',
    'CREATE INDEX idx_conversation_memory_summary_tags\n  ON conversation_memory_summaries USING gin(intent_tags);\n\n',
  );
  out = removeKnownIncrementalBlock(
    out,
    'CREATE TABLE source_platforms (',
    "  ('jd', '京东', 'jd', false);\n\n",
  );
  return out.split('source_platform text NOT NULL REFERENCES source_platforms(code)').join(
    "source_platform text NOT NULL CHECK (source_platform IN ('1688', 'taobao'))",
  );
}

function countOccurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

describe('@ktt/db scaffold', () => {
  it('exports its workspace name', () => {
    expect(moduleName).toBe('@ktt/db');
  });

  it('documents its responsibility', () => {
    expect(moduleDescription.length).toBeGreaterThan(0);
  });
});

describe('migration 与 ARCH_SPEC §6.2 的一致性', () => {
  it('归一化已登记偏差后与规约 DDL 逐字一致（不自行发明表结构）', async () => {
    const files = await listMigrationFiles(MIGRATIONS_DIR);
    const baseline = files.find((file) => file.name === '202610081200_init.sql');
    expect(baseline, '冻结基线 202610081200_init.sql 必须存在').toBeDefined();
    const specDdl = await specDdlBlock();
    // 两侧都归一化已登记偏差（v1.0.1 起 ARCH_SPEC 也包含该包装函数），再逐字比较。
    const normalized = normalizeDocumentedDeviation(baseline?.sql ?? '');
    const normalizedSpec = normalizeSpecBackToInitialMigration(normalizeDocumentedDeviation(specDdl));
    expect(normalized).toBe(normalizedSpec);
  });

  /**
   * 增量的「准入规则」不再依赖人工维护的文件名清单：以前每加一条迁移都要改测试，
   * 漏改就把主分支弄红。改为校验结构不变量——新增迁移只要合规就自动通过，
   * 违规（破坏顺序、重复建表、删表删列）才会失败。
   */
  it('迁移序列结构自洽：基线在首位、时间戳递增、不重复建表、增量只做加法', async () => {
    const files = await listMigrationFiles(MIGRATIONS_DIR);
    expect(files.length).toBeGreaterThan(0);
    expect(files[0]?.name).toBe('202610081200_init.sql');

    // 前缀必须严格递增：apply 顺序就是字典序，顺序不确定会让不同环境跑出不同结果。
    const prefixes = files.map((file) => file.name.slice(0, 12));
    expect([...prefixes].sort()).toEqual(prefixes);
    expect(new Set(prefixes).size, '时间戳前缀不得重复').toBe(prefixes.length);

    // 同一张表只能被创建一次：重复建表会让迁移在不同环境表现不一致。
    const createdTables = migrationCreatedTables(files);
    expect(createdTables.length, '迁移里至少要有建表语句').toBeGreaterThan(0);
    const duplicated = createdTables.filter((table, index) => createdTables.indexOf(table) !== index);
    expect(duplicated, '同一张表被多个迁移重复创建').toEqual([]);

    // 增量只允许加法：删表/删列必须另立评审，不能在增量里静默发生。
    for (const file of files.slice(1)) {
      expect(file.sql, file.name + ' 不得 DROP TABLE').not.toMatch(/DROP\s+TABLE/i);
      expect(file.sql, file.name + ' 不得 DROP COLUMN').not.toMatch(/DROP\s+COLUMN/i);
    }
  });

  it('迁移实际建表与 ARCH_SPEC §6.2.1 机器可读清单逐项一致', async () => {
    const files = await listMigrationFiles(MIGRATIONS_DIR);
    const created = new Set(migrationCreatedTables(files));
    const inventory = await specTableInventory();
    // 集合相等：既不允许「迁移建了但规约没登记」，也不允许「规约登记了但无人创建」。
    expect([...created].sort()).toEqual([...inventory].sort());

    // schema_migrations 不属于任何迁移文件，必须由迁移器程序化创建；78 + 1 = 79 才与 §7.10 一致。
    const migratorSource = await readFile(MIGRATOR_SRC, 'utf8');
    expect(migratorSource).toContain('CREATE TABLE IF NOT EXISTS schema_migrations');
    expect(inventory.length).toBe(78);
    expect(created.has('schema_migrations')).toBe(false);
  });

  it('增量迁移仅新增对话归档列/索引，不改动既有表结构（P2-7 子项）', async () => {
    const files = await listMigrationFiles(MIGRATIONS_DIR);
    const archive = files.find((file) => file.name === '202610101000_conversation_archive.sql');
    const sql = archive?.sql ?? '';
    expect(sql).toContain('ALTER TABLE conversations ADD COLUMN IF NOT EXISTS archived_at timestamptz');
    expect(sql).toContain('CREATE INDEX IF NOT EXISTS idx_conversations_retention');
    expect(countOccurrences(sql, 'ALTER TABLE ')).toBe(1);
    expect(countOccurrences(sql, 'CREATE TABLE ')).toBe(0);
    expect(countOccurrences(sql, 'DROP ')).toBe(0);
  });

  it('source_platforms 增量迁移只增加平台注册表与平台外键', async () => {
    const files = await listMigrationFiles(MIGRATIONS_DIR);
    const platforms = files.find((file) => file.name === '202610151000_source_platforms.sql');
    const sql = platforms?.sql ?? '';
    expect(sql).toContain('CREATE TABLE source_platforms');
    expect(sql).toContain("('1688', '1688', '1688', true)");
    expect(sql).toContain("('taobao', '淘宝', 'taobao', true)");
    expect(sql).toContain("('pdd', '拼多多', 'pdd', false)");
    expect(sql).toContain("('jd', '京东', 'jd', false)");
    expect(sql).toContain('FOREIGN KEY (source_platform) REFERENCES source_platforms(code)');
    expect(countOccurrences(sql, 'DROP CONSTRAINT IF EXISTS')).toBe(2);
    expect(countOccurrences(sql, 'DROP TABLE')).toBe(0);
  });

  it('source_platforms adapter_key 唯一约束通过独立增量迁移补齐', async () => {
    const files = await listMigrationFiles(MIGRATIONS_DIR);
    const unique = files.find((file) => file.name === '202610151030_source_platform_adapter_unique.sql');
    const sql = unique?.sql ?? '';
    expect(sql).toContain('ADD CONSTRAINT uq_source_platforms_adapter_key UNIQUE (adapter_key)');
    expect(countOccurrences(sql, 'ALTER TABLE source_platforms')).toBe(1);
    expect(countOccurrences(sql, 'DROP ')).toBe(0);
  });

  it('偏差范围恰好为 1 个包装函数 + 1 处生成表达式调用点', async () => {
    const [file] = await listMigrationFiles(MIGRATIONS_DIR);
    const sql = file?.sql ?? '';
    expect(countOccurrences(sql, 'CREATE FUNCTION ')).toBe(1);
    // 文件头说明 + 函数定义 = 2；生成表达式调用点 = 1，合计 3。
    expect(countOccurrences(sql, 'ktt_array_to_string_immutable(')).toBe(3);
    expect(countOccurrences(sql, "array_to_string(keywords, ' ')")).toBe(0);
    expect(sql).toContain('偏差 1');
  });

  it('包含 34 张业务表与 3 个向量索引', async () => {
    const [file] = await listMigrationFiles(MIGRATIONS_DIR);
    const sql = file?.sql ?? '';
    expect(countOccurrences(sql, 'CREATE TABLE ')).toBe(34);
    for (const index of [
      'idx_product_embedding_zh',
      'idx_product_embedding_ru',
      'idx_product_embedding_kk',
    ]) {
      expect(sql).toContain(index);
    }
    expect(sql).toContain('CREATE EXTENSION IF NOT EXISTS vector');
    expect(sql).toContain(
      'CREATE INDEX idx_product_translation_fts ON product_translations USING gin(search_document)',
    );
  });

  it('文件名符合 YYYYMMDDHHMM_<name>.sql 规则', async () => {
    const files = await listMigrationFiles(MIGRATIONS_DIR);
    for (const file of files) {
      expect(file.name).toMatch(/^\d{12}_[a-z0-9_]+\.sql$/);
      expect(file.checksum).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});

describe('migrator 工具函数', () => {
  it('checksumOf 稳定且对内容敏感', () => {
    expect(checksumOf('SELECT 1;')).toBe(checksumOf('SELECT 1;'));
    expect(checksumOf('SELECT 1;')).not.toBe(checksumOf('SELECT 2;'));
    expect(checksumOf('SELECT 1;')).toHaveLength(64);
  });

  it('stripOuterTransaction 仅去掉最外层事务控制语句', () => {
    const sql = 'BEGIN;\nCREATE TABLE t (id int);\nCOMMIT;\n';
    const stripped = stripOuterTransaction(sql);
    expect(stripped.startsWith('BEGIN')).toBe(false);
    expect(stripped.endsWith('COMMIT;')).toBe(false);
    expect(stripped).toContain('CREATE TABLE t (id int);');
  });

  it('stripOuterTransaction 保留文件其余字节', async () => {
    const [file] = await listMigrationFiles(MIGRATIONS_DIR);
    const stripped = stripOuterTransaction(file?.sql ?? '');
    expect(stripped).toContain('CREATE TABLE visitors (');
    expect(stripped).toContain('CREATE TABLE audit_logs (');
    expect(stripped).not.toMatch(/^BEGIN;/);
  });
});
