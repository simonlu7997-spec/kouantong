/**
 * @ktt/domain-merchant / application / menu-category —— 商家菜单/服务分类（C1）。
 *
 * 口径：
 *  - 按商家隔离：不存在与不属于当前商家一律 404（KTT_1003），避免跨商家探测。
 *  - 名称在同一商家内不区分大小写唯一；归档后可重新使用同名。
 *  - 归档为软删除（status=archived），重复调用幂等；服务项引用不删除（外键 ON DELETE SET NULL 只在硬删时生效）。
 */
import { KttError } from '@ktt/contracts';
import type {
  ClockPort,
  MenuCategoryCreateInput,
  MenuCategoryPatchInput,
  MenuCategoryRecord,
  MenuCategoryRepositoryPort,
} from '../ports/index.ts';

export interface MenuCategoryDeps {
  menuCategories: MenuCategoryRepositoryPort;
  clock: ClockPort;
}

export class MenuCategoryService {
  private readonly deps: MenuCategoryDeps;

  constructor(deps: MenuCategoryDeps) {
    this.deps = deps;
  }

  async list(input: { merchantId: string; includeArchived?: boolean }): Promise<MenuCategoryRecord[]> {
    return this.deps.menuCategories.listByMerchant(input.merchantId, {
      includeArchived: input.includeArchived === true,
    });
  }

  /** 归属校验：不存在或不属于该商家一律 404。 */
  async getOwned(input: { merchantId: string; categoryId: string }): Promise<MenuCategoryRecord> {
    const found = await this.deps.menuCategories.findById(input.categoryId);
    if (!found || found.merchantId !== input.merchantId) {
      throw new KttError('KTT_1003', '分类不存在', { categoryId: input.categoryId });
    }
    return found;
  }

  async create(input: {
    merchantId: string;
    /** 仓储入参的 merchantId 由服务填充，调用方只给名称与排序。 */
    data: Omit<MenuCategoryCreateInput, 'merchantId'>;
  }): Promise<MenuCategoryRecord> {
    const name = input.data.nameZh.trim();
    const existing = await this.deps.menuCategories.listByMerchant(input.merchantId);
    if (existing.some((item) => item.nameZh.trim().toLowerCase() === name.toLowerCase())) {
      throw new KttError('KTT_1000', '分类名称已存在：' + name, { name });
    }
    return this.deps.menuCategories.create({
      merchantId: input.merchantId,
      nameZh: name,
      ...(input.data.sortOrder !== undefined ? { sortOrder: input.data.sortOrder } : {}),
    });
  }

  async update(input: {
    merchantId: string;
    categoryId: string;
    data: MenuCategoryPatchInput;
  }): Promise<MenuCategoryRecord> {
    const current = await this.getOwned({ merchantId: input.merchantId, categoryId: input.categoryId });
    const patch: MenuCategoryPatchInput = { ...input.data };
    if (patch.nameZh !== undefined) {
      const name = patch.nameZh.trim();
      const existing = await this.deps.menuCategories.listByMerchant(input.merchantId);
      const clash = existing.some(
        (item) => item.id !== current.id && item.nameZh.trim().toLowerCase() === name.toLowerCase(),
      );
      if (clash) throw new KttError('KTT_1000', '分类名称已存在：' + name, { name });
      patch.nameZh = name;
    }
    const updated = await this.deps.menuCategories.update(input.categoryId, patch, this.deps.clock.now());
    if (!updated) throw new KttError('KTT_1003', '分类不存在');
    return updated;
  }

  /** 归档（软删除）；重复调用幂等。 */
  async archive(input: { merchantId: string; categoryId: string }): Promise<MenuCategoryRecord> {
    await this.getOwned({ merchantId: input.merchantId, categoryId: input.categoryId });
    const updated = await this.deps.menuCategories.update(
      input.categoryId,
      { status: 'archived' },
      this.deps.clock.now(),
    );
    if (!updated) throw new KttError('KTT_1003', '分类不存在');
    return updated;
  }
}
