// Leaf helpers for the caches kept in appStorage (`weather.ts`, the Drive user),
// extracted after two near-identical copies drifted apart once. Deliberately NOT a generic SWR
// engine: the consumers' fetch and refresh shapes differ enough that
// parameterising them would cost more than it saves.

import { appStorage } from "./app-storage";

// Mirrors the store so a failed write (quota, private mode) degrades to
// per-session caching instead of a refetch on every foreground return.
const memCache = new Map<string, unknown>();

/** Drops the in-memory mirror: a full reset calls it so nothing is served that storage no longer holds, and tests call it so a cached value does not leak into the next case. */
export function clearStorageCacheMemory(): void {
    memCache.clear();
}

/**
 * The cached value, or null. An entry that fails `isValid` — corrupt, or written
 * by an older shape — is deleted rather than ignored: nothing else would ever
 * clear it, and it would shadow the cache forever.
 */
export function readCachedJson<T>(key: string, isValid: (value: unknown) => value is T): T | null {
    if (memCache.has(key)) {
        const mirrored = memCache.get(key);
        if (isValid(mirrored)) return mirrored;
        memCache.delete(key);
    }
    let cached: string | null;
    try {
        cached = appStorage.get(key);
    } catch (e) {
        // Blocked site data (Chrome's "block all cookies", some embedded webviews) throws
        // on every access, not just writes. Callers run this from module-scope field
        // initialisers, where a throw takes the whole import graph — and the app — down.
        console.warn("Failed to read cached data", e);
        return null;
    }
    if (!cached) return null;
    try {
        const parsed: unknown = JSON.parse(cached);
        if (isValid(parsed)) {
            memCache.set(key, parsed);
            return parsed;
        }
    } catch (e) {
        console.warn("Failed to parse cached data", e);
    }
    removeCachedKeys([key]);
    return null;
}

/** Never throws: freshly fetched data must not be lost just because caching it failed. */
export function writeCachedJson(key: string, value: unknown): void {
    memCache.set(key, value);
    try {
        appStorage.set(key, JSON.stringify(value));
    } catch (e) {
        console.warn("Failed to cache data", e);
    }
}

/** A snapshot, so the caller can remove keys while walking the result. */
export function cachedKeysWithPrefix(prefix: string): string[] {
    try {
        return appStorage.names().filter((name) => name.startsWith(prefix));
    } catch (e) {
        console.warn("Failed to enumerate cached data", e);
        return [];
    }
}

/** Clears the mirror too — remove only the stored side and it keeps serving what storage no longer has. */
export function removeCachedKeys(keys: readonly string[]): void {
    for (const key of keys) {
        memCache.delete(key);
        try {
            appStorage.remove(key);
        } catch (e) {
            console.warn("Failed to remove cached data", e);
        }
    }
}

/** A future timestamp counts as stale: after a clock rollback it would otherwise never expire. */
export function isFresh(timestamp: number, ttl: number, now: number): boolean {
    return timestamp <= now && now - timestamp < ttl;
}
