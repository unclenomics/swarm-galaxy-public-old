import { describe, expect, it } from "vite-plus/test";

import {
  getOrCreateAccountDeviceKey,
  readLastAccountSiteUrl,
  saveLastAccountSiteUrl,
} from "./galaxyAccountApi";

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

describe("galaxyAccountApi", () => {
  it("persists a stable per-device account key", () => {
    const storage = makeMemoryStorage();
    const first = getOrCreateAccountDeviceKey(storage);
    const second = getOrCreateAccountDeviceKey(storage);
    expect(first).toMatch(/^sg-[a-f0-9]{24}$/);
    expect(second).toBe(first);
  });

  it("remembers the last account website URL", () => {
    const storage = makeMemoryStorage();
    expect(readLastAccountSiteUrl(storage)).toBe("");
    saveLastAccountSiteUrl("https://studio.test:8443", storage);
    expect(readLastAccountSiteUrl(storage)).toBe("https://studio.test:8443");
  });
});
