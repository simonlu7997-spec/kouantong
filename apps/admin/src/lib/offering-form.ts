/**
 * 服务项（Offering）的类别适配与字段映射（B 项：餐饮/休闲最小管理集）。
 *
 * 设计取舍：菜品分类 / 图片 / 排序先复用既有 `attributes` JSON 与 `sortOrder` 列，
 * **不做数据库迁移**；等字段稳定后再考虑结构化。这里集中放纯函数，便于单测覆盖。
 */

export type OfferingType = 'menu_item' | 'leisure_service' | 'hotel_service';

/** 服务项区块标题：按商家类别给出贴切说法。 */
export function offeringSectionTitle(category: string | null | undefined): string {
  switch (category) {
    case 'restaurant':
      return '菜品管理';
    case 'leisure':
      return '休闲服务管理';
    case 'shopping_fulfiller':
      return '商品服务管理';
    default:
      return 'Offering（菜单 / 服务项）';
  }
}

/** 新建弹窗标题与按钮文案。 */
export function offeringNoun(category: string | null | undefined): string {
  switch (category) {
    case 'restaurant':
      return '菜品';
    case 'leisure':
      return '服务';
    case 'shopping_fulfiller':
      return '商品';
    default:
      return 'Offering';
  }
}

/** 默认服务项类型：与商家类别匹配，避免餐厅默认建成「酒店服务」。 */
export function defaultOfferingType(category: string | null | undefined): OfferingType {
  switch (category) {
    case 'restaurant':
      return 'menu_item';
    case 'leisure':
      return 'leisure_service';
    case 'hotel':
      return 'hotel_service';
    default:
      return 'menu_item';
  }
}

/**
 * 表单值 → attributes（只保留非空，裁剪长度）。
 * 复用 attributes 的好处：无需迁移即可上线；代价是查询聚合需要读 JSON。
 */
export function offeringAttributesFromForm(input: {
  menuCategory?: unknown;
  imageUrl?: unknown;
}): Record<string, unknown> {
  const attributes: Record<string, unknown> = {};
  const category = String(input.menuCategory ?? '').trim();
  if (category.length > 0) attributes.menuCategory = category.slice(0, 40);
  const imageUrl = String(input.imageUrl ?? '').trim();
  if (imageUrl.length > 0) attributes.imageUrl = imageUrl.slice(0, 500);
  return attributes;
}

/** 从已有 attributes 读回分类（渲染表格用）。 */
export function offeringCategoryOf(attributes: Record<string, unknown> | null | undefined): string | null {
  const value = attributes?.menuCategory;
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}
