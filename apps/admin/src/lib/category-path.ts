/**
 * apps/admin/src/lib/category-path.ts —— 三级类目路径渲染。
 *
 * 旧 merchant_category 枚举只有 4 个值，transport/services 在兼容映射里落到 leisure，
 * 直接展示会误导（停车场显示成「休闲」）。后台展示统一走 category_code 的三级路径。
 */
export interface CategoryNode {
  code: string;
  parentCode: string | null;
  nameZh: string;
}

export interface CategoryTreeNode {
  title: string;
  value: string;
  children?: CategoryTreeNode[];
}

/** 扁平类目（含 parentCode）→ antd TreeSelect 树。 */
export function buildCategoryTree(items: CategoryNode[]): CategoryTreeNode[] {
  const byParent = new Map<string | null, CategoryNode[]>();
  for (const item of items) {
    const list = byParent.get(item.parentCode) ?? [];
    list.push(item);
    byParent.set(item.parentCode, list);
  }
  const build = (parent: string | null): CategoryTreeNode[] =>
    (byParent.get(parent) ?? [])
      .slice()
      .sort((a, b) => a.code.localeCompare(b.code))
      .map((item) => {
        const children = build(item.code);
        return { title: item.nameZh, value: item.code, ...(children.length > 0 ? { children } : {}) };
      });
  return build(null);
}

export function buildCategoryPath(items: CategoryNode[]): (code: string | null | undefined) => string {
  const byCode = new Map(items.map((item) => [item.code, item]));
  return (code) => {
    if (!code) return '';
    const parts: string[] = [];
    let current = byCode.get(code);
    let guard = 0;
    while (current && guard < 5) {
      parts.unshift(current.nameZh);
      current = current.parentCode ? byCode.get(current.parentCode) : undefined;
      guard += 1;
    }
    return parts.length > 0 ? parts.join(' / ') : code;
  };
}
