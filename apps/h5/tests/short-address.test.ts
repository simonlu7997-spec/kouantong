/**
 * 单元测试：地址展示简化（shortAddress）
 * 规则：剥离「新疆维吾尔自治区 / 伊犁哈萨克自治州」等前缀，只保留到市；
 *      不做市名去重（同名片段可能是乡镇/路名）；超过 22 字截断；外地/外文地址不动。
 */
import { describe, expect, it } from 'vitest';
import { shortAddress } from '../src/lib/short-address.ts';

const LONG = '新疆维吾尔自治区伊犁哈萨克自治州霍尔果斯市霍尔果斯6路';

describe('shortAddress', () => {
  it('只剥离省/州前缀，保留完整市名路段（不去重）', () => {
    expect(shortAddress(LONG)).toBe('霍尔果斯市霍尔果斯6路');
  });

  it('同名片段不去重，避免语义歧义', () => {
    expect(shortAddress('霍尔果斯市霍尔果斯中亚风情街')).toBe('霍尔果斯市霍尔果斯中亚风情街');
  });

  it('保留兵团片区标识', () => {
    expect(shortAddress('新疆维吾尔自治区伊犁哈萨克自治州霍尔果斯市兵团六十二团东风路金桥华府')).toBe(
      '霍尔果斯市兵团六十二团东风路金桥华府',
    );
  });

  it('超长地址截断到 22 字并加省略号', () => {
    const long = '霍尔果斯市兵团六十二团东风路金桥华府小区三号楼二单元';
    const out = shortAddress(long);
    expect(out.length).toBe(22);
    expect(out.endsWith('…')).toBe(true);
  });

  it('外地地址原样返回', () => {
    expect(shortAddress('伊宁市解放路 12 号')).toBe('伊宁市解放路 12 号');
  });

  it('俄语/哈萨克语地址不受影响', () => {
    expect(shortAddress('Хоргос, ул. Дружбы 1')).toBe('Хоргос, ул. Дружбы 1');
  });

  it('空值返回空串', () => {
    expect(shortAddress(null)).toBe('');
    expect(shortAddress('   ')).toBe('');
  });

  it('只削开头前缀，不误伤中间内容', () => {
    expect(shortAddress('霍尔果斯市新疆路 8 号')).toBe('霍尔果斯市新疆路 8 号');
  });
});
