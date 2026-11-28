import { describe, expect, it } from "vitest";
import type { KeyValueCache } from "$lib/cache/keyValueCache";
import { keyValueDiscMetadataStore } from "./discMetadataCache";

const memoryCache = (): KeyValueCache & { values: Map<string, unknown> } => {
  const values = new Map<string, unknown>();
  return {
    values,
    get: async <T>(key: string) => values.get(key) as T | undefined,
    set: async (key, value) => void values.set(key, value),
    delete: async (key) => void values.delete(key),
  };
};

const files = [
  { tags: [{ key: "TIT2", value: "One", standard: "TrackTitle" }], durationSeconds: 180 },
  { tags: [], durationSeconds: 0 },
];

describe("keyValueDiscMetadataStore", () => {
  it("loads what was saved for the same disc", async () => {
    const store = keyValueDiscMetadataStore(memoryCache());
    await store.save("disc", files);
    expect(await store.load("disc")).toEqual(files);
  });

  it("has nothing for another disc", async () => {
    const store = keyValueDiscMetadataStore(memoryCache());
    await store.save("disc", files);
    expect(await store.load("other")).toBeNull();
  });

  it("only keeps the most recent disc", async () => {
    const cache = memoryCache();
    const store = keyValueDiscMetadataStore(cache);
    await store.save("disc", files);
    await store.save("other", files.slice(1));

    expect(await store.load("disc")).toBeNull();
    expect(await store.load("other")).toEqual(files.slice(1));
    expect(cache.values.size).toBe(1);
  });

  it("reads corrupt data as nothing stored", async () => {
    const cache = memoryCache();
    cache.values.set("files-disc-metadata", { discKey: "disc", files: [{ tags: "nope" }] });
    expect(await keyValueDiscMetadataStore(cache).load("disc")).toBeNull();
  });

  it("reads a failing cache as nothing stored, and ignores failed writes", async () => {
    const failing: KeyValueCache = {
      get: () => Promise.reject(new Error("blocked")),
      set: () => Promise.reject(new Error("blocked")),
      delete: () => Promise.reject(new Error("blocked")),
    };
    const store = keyValueDiscMetadataStore(failing);
    await expect(store.save("disc", files)).resolves.toBeUndefined();
    expect(await store.load("disc")).toBeNull();
  });

  it("does nothing without a cache", async () => {
    const store = keyValueDiscMetadataStore(null);
    await store.save("disc", files);
    expect(await store.load("disc")).toBeNull();
  });
});
