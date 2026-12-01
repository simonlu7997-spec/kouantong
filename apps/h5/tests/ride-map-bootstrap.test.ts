/**
 * 覆盖地图初始化的两个真实故障面：
 *  1) SDK 就绪后必须真的创建出地图（容器里出现 canvas）。
 *  2) Geocoder 插件缺失时不得抛错（曾导致整页白屏）。
 */
import { describe, expect, it } from 'vitest';
import { bootstrapRideMap } from '../src/lib/ride-map-bootstrap.ts';

interface FakeContainer {
  children: unknown[];
  appendChild: (node: unknown) => unknown;
}

function fakeContainer(): FakeContainer {
  return {
    children: [],
    appendChild(node: unknown) {
      this.children.push(node);
      return node;
    },
  };
}

describe('bootstrapRideMap', () => {
  it('SDK 就绪后创建地图，并把 canvas 挂进容器', () => {
    const container = fakeContainer();
    const canvas = { tagName: 'CANVAS' };
    class FakeMap {
      constructor(target: FakeContainer) {
        target.appendChild(canvas);
      }
    }

    const result = bootstrapRideMap({ Map: FakeMap }, container);

    expect(result).not.toBeNull();
    expect(container.children).toEqual([canvas]);
  });

  it('Geocoder 插件缺失时不得抛错：地图仍创建，geocoder 为 null', () => {
    const container = fakeContainer();
    class FakeMap {
      constructor(target: FakeContainer) {
        target.appendChild({ tagName: 'CANVAS' });
      }
    }

    const result = bootstrapRideMap({ Map: FakeMap }, container);

    expect(result).not.toBeNull();
    expect(result?.geocoder).toBeNull();
  });

  it('Geocoder 构造函数本身抛错时也只降级，不冒泡', () => {
    class FakeMap {}
    class BoomGeocoder {
      constructor() {
        throw new Error('plugin broken');
      }
    }

    const result = bootstrapRideMap({ Map: FakeMap, Geocoder: BoomGeocoder }, {});

    expect(result).not.toBeNull();
    expect(result?.geocoder).toBeNull();
  });

  it('Map 构造失败时返回 null，由调用方显示降级文案', () => {
    class BoomMap {
      constructor() {
        throw new Error('no webgl');
      }
    }

    expect(bootstrapRideMap({ Map: BoomMap }, {})).toBeNull();
    expect(bootstrapRideMap(null, {})).toBeNull();
  });
});
