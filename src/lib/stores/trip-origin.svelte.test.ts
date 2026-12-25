import { sharedYamlFingerprint } from "$lib/domain/trip-progress";
import { appStorage } from "$lib/infra/storage/app-storage";
import { createLocalStorageStub } from "$lib/testing/stubs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { TRIP_ORIGINS_KEY } from "./trip-origin.svelte";

// The store reads storage when its module is evaluated, so each test rebuilds the module
// graph and imports a fresh instance — the pattern share-link.svelte.test.ts uses.
async function freshStore() {
    vi.resetModules();
    return (await import("./trip-origin.svelte")).tripOrigins;
}

const LINK = { id: "abc123", key: "k-abc" };
const YAML = "trip:\n  name: 東京\n";

describe("tripOrigins", () => {
    beforeEach(() => {
        vi.stubGlobal("localStorage", createLocalStorageStub());
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it("marks a slot, persists it, and reports it after a reload", async () => {
        const store = await freshStore();
        expect(store.isShared("p1")).toBe(false);

        store.markShared("p1", LINK, YAML);

        expect(store.isShared("p1")).toBe(true);
        expect(store.linkFor("p1")).toEqual(LINK);
        expect(store.takenHash("p1")).toBe(sharedYamlFingerprint(YAML));
        expect(Object.keys(JSON.parse(appStorage.get(TRIP_ORIGINS_KEY)!) as object)).toEqual([
            "p1",
        ]);

        // The link and the version taken both have to survive a reload, or the next
        // background check either cannot ask or cannot tell what moved.
        const reloaded = await freshStore();
        expect(reloaded.linkFor("p1")).toEqual(LINK);
        expect(reloaded.takenHash("p1")).toBe(sharedYamlFingerprint(YAML));
    });

    it("adopts an origin from Drive when absent or newer, and ignores stale ones", async () => {
        const store = await freshStore();
        store.adopt("p1", {
            receivedAt: "2026-09-01T00:00:00.000Z",
            updatedAt: "2026-09-02T00:00:00.000Z",
            id: "abc123",
            key: "k-abc",
            takenHash: "h2",
        });
        expect(store.linkFor("p1")).toEqual({ id: "abc123", key: "k-abc" });
        expect(store.takenHash("p1")).toBe("h2");

        // Stale Drive metadata must not roll back takenHash
        store.adopt("p1", {
            receivedAt: "2026-09-01T00:00:00.000Z",
            updatedAt: "2026-09-01T00:00:00.000Z",
            id: "abc123",
            key: "k-abc",
            takenHash: "h1",
        });
        expect(store.takenHash("p1")).toBe("h2");

        // Newer Drive metadata updates both link and takenHash
        store.adopt("p1", {
            receivedAt: "2026-09-01T00:00:00.000Z",
            updatedAt: "2026-09-03T00:00:00.000Z",
            id: "def456",
            key: "k-def",
            takenHash: "h3",
        });
        expect(store.linkFor("p1")).toEqual({ id: "def456", key: "k-def" });
        expect(store.takenHash("p1")).toBe("h3");
    });

    it("keeps an untracked tombstone against older Drive origins and blocks adopt while pendingPush is set", async () => {
        const store = await freshStore();
        store.markShared("p1", LINK, YAML);

        expect(store.untrack("p1")).toBe(true);
        expect(store.isShared("p1")).toBe(false);
        expect(store.pendingPushIds()).toEqual(["p1"]);

        // An older Drive listing (still carrying the link) must not resurrect the untracked slot.
        store.adopt("p1", {
            receivedAt: "2026-09-01T00:00:00.000Z",
            updatedAt: "2020-01-01T00:00:00.000Z",
            id: "abc123",
            key: "k-abc",
            takenHash: "h1",
        });
        expect(store.isShared("p1")).toBe(false);

        // Once synced, an older or equal remote origin still cannot resurrect the tombstone.
        store.markSynced("p1", store.rawForTrip("p1")?.updatedAt);
        expect(store.pendingPushIds()).toEqual([]);
        store.adopt("p1", {
            receivedAt: "2026-09-01T00:00:00.000Z",
            updatedAt: "2020-01-01T00:00:00.000Z",
            id: "abc123",
            key: "k-abc",
            takenHash: "h1",
        });
        expect(store.isShared("p1")).toBe(false);
    });

    it("adopt accepts a strictly newer remote origin even while pendingPush is set", async () => {
        const store = await freshStore();
        store.adopt("p1", {
            receivedAt: "2026-09-01T00:00:00.000Z",
            updatedAt: "2026-09-02T00:00:00.000Z",
            id: "abc123",
            key: "k-abc",
            takenHash: "h1",
        });
        store.markPendingPush("p1");

        // Older or equal remote origin stays blocked while pendingPush is set.
        store.adopt("p1", {
            receivedAt: "2026-09-01T00:00:00.000Z",
            updatedAt: "2026-09-02T00:00:00.000Z",
            id: "abc123",
            key: "k-abc",
            takenHash: "h0",
        });
        expect(store.takenHash("p1")).toBe("h1");
        expect(store.pendingPushIds()).toEqual(["p1"]);

        // Strictly newer remote origin wins and clears pendingPush.
        store.adopt("p1", {
            receivedAt: "2026-09-01T00:00:00.000Z",
            updatedAt: "2026-09-03T00:00:00.000Z",
            id: "abc123",
            key: "k-abc",
            takenHash: "h2",
        });
        expect(store.takenHash("p1")).toBe("h2");
        expect(store.pendingPushIds()).toEqual([]);
    });

    it("markSynced ignores a stale expectedUpdatedAt when the local origin changed mid-flight", async () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date("2026-09-01T00:00:00.000Z"));
            const store = await freshStore();
            store.markShared("p1", LINK, YAML);
            store.recordTakenHash("p1", "h1", undefined, { pendingPush: true });
            const firstUpdatedAt = store.rawForTrip("p1")?.updatedAt;

            // User decides to untrack while the earlier push is still in flight.
            vi.setSystemTime(new Date("2026-09-01T00:00:05.000Z"));
            store.untrack("p1");
            const secondUpdatedAt = store.rawForTrip("p1")?.updatedAt;

            store.markSynced("p1", firstUpdatedAt);
            expect(store.pendingPushIds()).toEqual(["p1"]);

            store.markSynced("p1", secondUpdatedAt);
            expect(store.pendingPushIds()).toEqual([]);
        } finally {
            vi.useRealTimers();
        }
    });

    it("replaceFromRemote overwrites an active takenHash, leaves undefined remote alone, and protects untracked tombstones", async () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date("2026-09-05T00:00:00.000Z"));
            const store = await freshStore();
            store.markShared("p1", LINK, YAML);
            store.recordTakenHash("p1", "local-newer-hash");

            // Active slot: forced cloud pull replaces local takenHash with Drive's origin.
            store.replaceFromRemote("p1", {
                receivedAt: "2026-09-01T00:00:00.000Z",
                updatedAt: "2026-09-02T00:00:00.000Z",
                id: "abc123",
                key: "k-abc",
                takenHash: "cloud-older-hash",
            });
            expect(store.takenHash("p1")).toBe("cloud-older-hash");

            // Drive carrying no origin leaves existing local origin untouched.
            store.replaceFromRemote("p1", undefined);
            expect(store.takenHash("p1")).toBe("cloud-older-hash");

            // Pending untracked tombstone survives a pull carrying an older or even newer active origin.
            store.untrack("p1");
            store.replaceFromRemote("p1", {
                receivedAt: "2026-09-01T00:00:00.000Z",
                updatedAt: "2026-09-04T00:00:00.000Z",
                id: "abc123",
                key: "k-abc",
                takenHash: "h-old",
            });
            expect(store.isShared("p1")).toBe(false);
            expect(store.pendingPushIds()).toEqual(["p1"]);

            // Once synced, an older active origin still cannot resurrect the tombstone,
            // while a strictly newer active origin (re-imported elsewhere) does.
            store.markSynced("p1", store.rawForTrip("p1")?.updatedAt);
            store.replaceFromRemote("p1", {
                receivedAt: "2026-09-01T00:00:00.000Z",
                updatedAt: "2026-09-04T00:00:00.000Z",
                id: "abc123",
                key: "k-abc",
                takenHash: "h-old",
            });
            expect(store.isShared("p1")).toBe(false);

            store.replaceFromRemote("p1", {
                receivedAt: "2026-09-06T00:00:00.000Z",
                updatedAt: "2026-09-06T00:00:00.000Z",
                id: "abc123",
                key: "k-abc",
                takenHash: "h-revived",
            });
            expect(store.isShared("p1")).toBe(true);
            expect(store.takenHash("p1")).toBe("h-revived");
        } finally {
            vi.useRealTimers();
        }
    });

    it("refuses to mark or adopt a slot's own published share link as an upstream origin", async () => {
        localStorage.setItem(
            "showmeway_share_links",
            JSON.stringify({
                p1: {
                    id: LINK.id,
                    key: LINK.key,
                    editToken: "tok",
                    createdAt: "2026-09-01T00:00:00.000Z",
                    updatedAt: "2026-09-01T00:00:00.000Z",
                    expiresAt: null,
                },
            }),
        );
        const store = await freshStore();

        store.markShared("p1", LINK, YAML);
        expect(store.isShared("p1")).toBe(false);

        store.adopt("p1", {
            receivedAt: "2026-09-01T00:00:00.000Z",
            updatedAt: "2026-09-02T00:00:00.000Z",
            id: LINK.id,
            key: LINK.key,
            takenHash: "h1",
        });
        expect(store.isShared("p1")).toBe(false);

        store.replaceFromRemote("p1", {
            receivedAt: "2026-09-01T00:00:00.000Z",
            updatedAt: "2026-09-02T00:00:00.000Z",
            id: LINK.id,
            key: LINK.key,
            takenHash: "h1",
        });
        expect(store.isShared("p1")).toBe(false);
    });

    it("marks an inline link as received but keeps nothing to re-read it with", async () => {
        const store = await freshStore();

        store.markShared("p1", null, YAML);

        expect(store.isShared("p1")).toBe(true);
        // No server holds an inline `#s=` payload, so there is no later version to fetch.
        expect(store.linkFor("p1")).toBeNull();
    });

    it("records the version taken, including the one that was declined", async () => {
        const store = await freshStore();
        store.markShared("p1", LINK, YAML);

        store.recordTaken("p1", "trip:\n  name: 大阪\n");

        expect(store.takenHash("p1")).toBe(sharedYamlFingerprint("trip:\n  name: 大阪\n"));
        // Nothing to record against for a slot that never came from a link.
        store.recordTaken("p2", YAML);
        expect(store.isShared("p2")).toBe(false);
    });

    it("forgets a slot and drops the key once nothing is marked", async () => {
        const store = await freshStore();
        store.markShared("p1", LINK, YAML);
        store.markShared("p2", LINK, YAML);

        store.forget("p1");
        expect(store.isShared("p1")).toBe(false);
        expect(store.isShared("p2")).toBe(true);

        store.forget("p2");
        expect(appStorage.get(TRIP_ORIGINS_KEY)).toBeNull();
    });

    it("survives unreadable storage and drops malformed entries rather than the map", async () => {
        appStorage.set(
            TRIP_ORIGINS_KEY,
            JSON.stringify({
                p1: { receivedAt: "2026-01-01T00:00:00.000Z" },
                p2: 7,
                p3: { id: "x" },
            }),
        );
        const store = await freshStore();

        expect(store.isShared("p1")).toBe(true);
        // A record with no `receivedAt` is not one this store wrote.
        expect(store.isShared("p2")).toBe(false);
        expect(store.isShared("p3")).toBe(false);
        // Marked but not watchable: an older mark that predates the stored link.
        expect(store.linkFor("p1")).toBeNull();

        appStorage.set(TRIP_ORIGINS_KEY, "not json");
        expect((await freshStore()).isShared("p1")).toBe(false);
    });

    it("keeps the mark in memory when the write is refused", async () => {
        const store = await freshStore();
        vi.spyOn(console, "error").mockImplementation(() => {});
        vi.spyOn(localStorage, "setItem").mockImplementation(() => {
            throw new DOMException("quota", "QuotaExceededError");
        });

        store.markShared("p1", LINK, YAML);

        expect(store.isShared("p1")).toBe(true);
    });
});
