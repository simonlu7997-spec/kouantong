/** 最小 localStorage 替身（node 环境无 Web Storage）。 */
export class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) as string) : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  clear(): void {
    this.map.clear();
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
  get length(): number {
    return this.map.size;
  }
  dump(): Record<string, string> {
    return Object.fromEntries(this.map);
  }
}

export function installStorage(): MemoryStorage {
  const store = new MemoryStorage();
  Object.assign(globalThis, { localStorage: store });
  return store;
}

export function uninstallStorage(): void {
  Reflect.deleteProperty(globalThis, 'localStorage');
}
