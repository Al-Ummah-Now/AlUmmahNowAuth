const TTL_MS = 60_000;
const MAX_ENTRIES = 128;

export function createAdminCountCache<T>() {
  type Entry = { expiresAt: number; value: T };
  let databases = new WeakMap<D1Database, Map<string, Entry>>();
  let generation = 0;

  return {
    async get(db: D1Database, params: readonly (string | number | undefined)[], load: () => Promise<T>): Promise<T> {
      const key = JSON.stringify(params);
      const hit = databases.get(db)?.get(key);
      if (hit && Date.now() < hit.expiresAt) return hit.value;

      // Resolve inside the caller's request IoContext and cache only plain values:
      // caching an in-flight Promise across Cloudflare Workers requests risks
      // hanging later callers if the originating request is cancelled.
      const gen = generation;
      const value = await load();
      if (gen !== generation) return value;

      let entries = databases.get(db);
      if (!entries) {
        entries = new Map();
        databases.set(db, entries);
      }
      const now = Date.now();
      const existing = entries.get(key);
      if (existing && now < existing.expiresAt) return value;

      entries.delete(key);
      if (entries.size >= MAX_ENTRIES) entries.delete(entries.keys().next().value!);
      entries.set(key, { expiresAt: now + TTL_MS, value });
      return value;
    },
    clear() {
      generation += 1;
      databases = new WeakMap();
    },
  };
}
