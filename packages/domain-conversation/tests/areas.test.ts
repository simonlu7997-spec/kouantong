/** Task 34 / ARCH_SPEC v1.0.17 §10.4.3：区域受控枚举解析与半径语义。 */
import { describe, expect, it } from 'vitest';
import {
  AREA_CODES,
  AREA_REGISTRY,
  areaDisplayName,
  isAreaCode,
  isWithinArea,
  resolveAreaCode,
} from '../src/domain/areas.ts';

describe('区域受控枚举', () => {
  it('冻结 12 个 code，且每个都有坐标与半径', () => {
    expect(AREA_CODES).toHaveLength(12);
    for (const area of AREA_REGISTRY) {
      expect(Number.isFinite(area.center.longitude)).toBe(true);
      expect(Number.isFinite(area.center.latitude)).toBe(true);
      expect(area.radiusMeters).toBeGreaterThan(0);
      expect(area.aliases.length).toBeGreaterThan(0);
    }
  });

  it('中文别名解析到正确 code', () => {
    expect(resolveAreaCode('兵团分区')).toBe('xpcc_division');
    expect(resolveAreaCode('六十二团')).toBe('regiment_62');
    expect(resolveAreaCode('合作中心')).toBe('horgos_coop');
    expect(resolveAreaCode('口岸')).toBe('horgos_port');
    expect(resolveAreaCode('保税区')).toBe('horgos_bonded');
    expect(resolveAreaCode('可克达拉')).toBe('cocodala');
    expect(resolveAreaCode('伊车嘎善')).toBe('yiche_gashan');
    expect(resolveAreaCode('莫乎尔')).toBe('mohuer');
  });

  it('已识别的 code 原样返回', () => {
    for (const code of AREA_CODES) expect(resolveAreaCode(code)).toBe(code);
  });

  it('未收录自由文本一律返回 null，不猜最近似值', () => {
    for (const text of ['市政府附近', '随便哪里', '附近', '', '   ', '某个不存在的地方']) {
      expect(resolveAreaCode(text)).toBeNull();
    }
    expect(resolveAreaCode(null)).toBeNull();
    expect(resolveAreaCode(123)).toBeNull();
  });

  it('最长别名优先：含“兵团分区”的整串不会被“霍尔果斯”抢走', () => {
    expect(resolveAreaCode('霍尔果斯经济开发区兵团分区')).toBe('xpcc_division');
    expect(resolveAreaCode('农四师六十二团')).toBe('regiment_62');
  });

  it('半径语义：中心附近入选，远处不入选，无坐标不入选', () => {
    const city = AREA_REGISTRY.find((area) => area.code === 'horgos_city')!;
    expect(isWithinArea('horgos_city', city.center.latitude, city.center.longitude)).toBe(true);
    // 可克达拉离霍尔果斯市区约 45km，远超 6km 半径
    const keda = AREA_REGISTRY.find((area) => area.code === 'cocodala')!;
    expect(isWithinArea('horgos_city', keda.center.latitude, keda.center.longitude)).toBe(false);
    expect(isWithinArea('horgos_city', null, null)).toBe(false);
    expect(isWithinArea(null, city.center.latitude, city.center.longitude)).toBe(false);
  });

  it('规范名按 locale 输出，未知 code 返回 null', () => {
    expect(areaDisplayName('regiment_62', 'zh-CN')).toBe('六十二团');
    expect(areaDisplayName('horgos_port', 'zh-CN')).toContain('口岸');
    expect(areaDisplayName('regiment_62', 'ru-RU')).toBeTruthy();
    expect(areaDisplayName('regiment_62', 'kk-KZ')).toBeTruthy();
    expect(areaDisplayName('not_a_code', 'zh-CN')).toBeNull();
    expect(isAreaCode('not_a_code')).toBe(false);
  });
});
