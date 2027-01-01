import { yamlFingerprint } from "$lib/domain/utils";
import { appStorage } from "$lib/infra/storage/app-storage";
import { ensureActiveProfileId, getActiveProfileId } from "$lib/infra/storage/profiles";
// The sync executor: `decideSyncAction` decides, this layer carries the decision out
// against Drive and the record store. `gdrive.test.ts` covers the decision truth table;
// what is only reachable here is whether the right request goes out, whether the record
// advances at the right moment, and — the property the whole design rests on — that a
// conflict changes nothing on either side.
//
// `gdriveSync` is a module-level singleton whose state no export resets, so every test
// re-imports it through `vi.resetModules()`. A pre-seeded token cache keeps
// `getValidToken` from ever reaching Google Identity Services.
import { USER_YAML_KEY } from "$lib/infra/storage/yaml-storage";
import { decideSyncAction } from "$lib/services/drive-sync";
import { createLocalStorageStub } from "$lib/testing/stubs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

type GdriveModule = typeof import("$lib/infra/http/gdrive");
type SyncModule = typeof import("./gdrive.svelte");

let gdrive: GdriveModule;
let sync: SyncModule["gdriveSync"];

const TRIP = "p-tokyo";
const YAML_A = "trip:\n  name: 東京\ndays:\n  - date: '2026-10-01'\n";
const YAML_B = "trip:\n  name: 東京改\ndays:\n  - date: '2026-10-01'\n";

/** A fetch stub that answers by URL+method, so tests assert on shape not call order. */
function createDriveStub(routes: {
    meta?: { status?: number; body?: unknown };
    download?: string;
    upload?: { id: string; name: string; md5Checksum?: string };
    list?: unknown[];
}) {
    const calls: { url: string; method: string; body?: string }[] = [];
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        calls.push({ url, method, body: typeof init?.body === "string" ? init.body : undefined });

        if (url.includes("/upload/drive/v3/files")) {
            return Promise.resolve({
                ok: true,
                status: 200,
                json: () => Promise.resolve(routes.upload ?? { id: "file-new", name: "東京.yaml" }),
            });
        }
        if (url.includes("alt=media")) {
            return Promise.resolve({
                ok: true,
                status: 200,
                text: () => Promise.resolve(routes.download ?? ""),
            });
        }
        if (url.includes("drive/v3/files?q=")) {
            // A trip's own folder is never found, so a new file's upload creates one below.
            const files = decodeURIComponent(url).includes("appProperties has")
                ? []
                : (routes.list ?? []);
            return Promise.resolve({
                ok: true,
                status: 200,
                json: () => Promise.resolve({ files }),
            });
        }
        // A folder: a create with no id in the path, reached when a folder search above came
        // back empty.
        if (url.endsWith("/drive/v3/files") && method === "POST") {
            return Promise.resolve({
                ok: true,
                status: 200,
                json: () => Promise.resolve({ id: "folder-1" }),
            });
        }
        // Single-file metadata.
        const status = routes.meta?.status ?? 200;
        return Promise.resolve({
            ok: status >= 200 && status < 300,
            status,
            json: () => Promise.resolve(routes.meta?.body ?? {}),
        });
    });
    vi.stubGlobal("fetch", fetchMock);
    return calls;
}

/**
 * `gdriveSync` reads the record map once, when the module is constructed, so anything a
 * test seeds has to be in storage before this runs.
 */
async function loadSync() {
    sync = (await import("./gdrive.svelte")).gdriveSync;
}

beforeEach(async () => {
    vi.resetModules();
    vi.stubGlobal("localStorage", createLocalStorageStub());
    // Silences the toast service without pulling its timers into these tests.
    vi.doMock("./toast.svelte", () => ({ showToast: vi.fn(), showErrorToast: vi.fn() }));

    gdrive = await import("$lib/infra/http/gdrive");
    // Signed in, with a token that has not expired, so no GIS popup is ever attempted.
    gdrive.saveGdriveUser({ email: "a@example.com", name: "A" });
    gdrive.setCachedAccessToken("token-1", 3600);
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.doUnmock("./toast.svelte");
    vi.restoreAllMocks();
});

describe("sync: pushing", () => {
    it("creates a Drive file for a trip with no record, then remembers both sides", async () => {
        await loadSync();
        const calls = createDriveStub({
            upload: { id: "file-1", name: "東京.yaml", md5Checksum: "md5-1" },
        });

        const res = await sync.sync(YAML_A, TRIP);

        expect(res?.action).toBe("pushed");
        const upload = calls.find((c) => c.url.includes("/upload/"));
        expect(upload?.method).toBe("POST");
        expect(upload?.url).toContain("uploadType=multipart");
        // The metadata part has to name a parent, or Drive drops the file in the root.
        expect(upload?.body).toContain('"parents"');
        expect(upload?.body).toContain("name: 東京");
        expect(gdrive.loadTripSyncMap()[TRIP]).toEqual({
            fileId: "file-1",
            remoteMd5: "md5-1",
            localHash: yamlFingerprint(YAML_A),
            remoteHash: yamlFingerprint(YAML_A),
        });
    });

    it("publishes the trip's own id, not the local profile slot's", async () => {
        // The profile id means nothing on another device, which is what made this
        // appProperty useless for recognising a trip after the local state was lost.
        await loadSync();
        const calls = createDriveStub({ upload: { id: "file-1", name: "東京.yaml" } });

        await sync.sync(
            "trip:\n  name: 東京\n  id: t-tokyo\ndays:\n  - date: '2026-10-01'\n",
            TRIP,
        );

        const upload = calls.find((c) => c.url.includes("/upload/"));
        expect(upload?.body).toContain('"showmewayTripId":"t-tokyo"');
        expect(upload?.body).not.toContain(TRIP);
    });

    it("updates the bound file when only the local copy moved", async () => {
        gdrive.saveTripSyncMap({
            [TRIP]: { fileId: "file-1", remoteMd5: "md5-1", localHash: yamlFingerprint(YAML_A) },
        });
        await loadSync();
        const calls = createDriveStub({
            meta: { body: { id: "file-1", name: "東京.yaml", md5Checksum: "md5-1" } },
            upload: { id: "file-1", name: "東京.yaml", md5Checksum: "md5-2" },
        });

        const res = await sync.sync(YAML_B, TRIP);

        expect(res?.action).toBe("pushed");
        const upload = calls.find((c) => c.url.includes("/upload/"));
        expect(upload?.method).toBe("PATCH");
        expect(upload?.url).toContain("/files/file-1");
        expect(upload?.body).not.toContain('"parents"');
        expect(gdrive.loadTripSyncMap()[TRIP]?.localHash).toBe(yamlFingerprint(YAML_B));
    });

    it("fingerprints the bytes it sent, not a later edit, so a mid-upload save still syncs", async () => {
        await loadSync();
        createDriveStub({ upload: { id: "file-1", name: "東京.yaml", md5Checksum: "md5-1" } });

        await sync.sync(YAML_A, TRIP);

        // The user edited while that upload was in flight: the record must still describe
        // YAML_A, or the next sync would call the newer content already sent.
        expect(gdrive.loadTripSyncMap()[TRIP]?.localHash).not.toBe(yamlFingerprint(YAML_B));
        expect(
            decideSyncAction({
                record: gdrive.loadTripSyncMap()[TRIP]!,
                remoteExists: true,
                remoteMd5: "md5-1",
                // What that upload published, so the remote still describes YAML_A.
                remoteHash: yamlFingerprint(YAML_A),
                localHash: yamlFingerprint(YAML_B),
            }),
        ).toBe("push");
    });

    it("creates a new file instead of patching one Drive no longer has", async () => {
        gdrive.saveTripSyncMap({ [TRIP]: { fileId: "gone", remoteMd5: "md5-1", localHash: "h" } });
        await loadSync();
        const calls = createDriveStub({
            meta: { status: 404 },
            upload: { id: "file-2", name: "東京.yaml", md5Checksum: "md5-2" },
        });

        const res = await sync.sync(YAML_A, TRIP);

        expect(res?.action).toBe("pushed");
        expect(calls.find((c) => c.url.includes("/upload/"))?.method).toBe("POST");
        expect(gdrive.loadTripSyncMap()[TRIP]?.fileId).toBe("file-2");
    });

    it("treats a file in Drive's trash as gone rather than syncing into the bin", async () => {
        gdrive.saveTripSyncMap({
            [TRIP]: { fileId: "binned", remoteMd5: "md5-1", localHash: "h" },
        });
        await loadSync();
        const calls = createDriveStub({
            meta: {
                body: { id: "binned", name: "東京.yaml", md5Checksum: "md5-1", trashed: true },
            },
            upload: { id: "file-3", name: "東京.yaml", md5Checksum: "md5-3" },
        });

        await sync.sync(YAML_A, TRIP);

        expect(calls.find((c) => c.url.includes("/upload/"))?.method).toBe("POST");
        expect(gdrive.loadTripSyncMap()[TRIP]?.fileId).toBe("file-3");
    });
});

describe("sync: pulling", () => {
    // A function, not a const: `gdrive` is re-imported per test, so a describe-scope value
    // would be built at collection time against a module that does not exist yet.
    const behindRemote = () => ({
        fileId: "file-1",
        remoteMd5: "md5-1",
        localHash: yamlFingerprint(YAML_A),
    });

    it("hands the remote YAML back and records it once the caller commits", async () => {
        gdrive.saveTripSyncMap({ [TRIP]: behindRemote() });
        await loadSync();
        createDriveStub({
            meta: { body: { id: "file-1", name: "東京.yaml", md5Checksum: "md5-2" } },
            download: YAML_B,
        });

        const res = await sync.sync(YAML_A, TRIP);

        expect(res?.action).toBe("pulled");
        expect(res?.yaml).toBe(YAML_B);
        res?.commit?.();
        expect(gdrive.loadTripSyncMap()[TRIP]).toEqual({
            fileId: "file-1",
            remoteMd5: "md5-2",
            localHash: yamlFingerprint(YAML_B),
            remoteHash: yamlFingerprint(YAML_B),
        });
    });

    it("leaves the record alone when the caller never lands the download", async () => {
        // The caller's persist can fail (quota, a trip switched out from under the round
        // trip). A record that advanced anyway claims this device holds YAML_B, and the
        // next sync pushes the older YAML_A over the newer cloud copy.
        gdrive.saveTripSyncMap({ [TRIP]: behindRemote() });
        await loadSync();
        createDriveStub({
            meta: { body: { id: "file-1", name: "東京.yaml", md5Checksum: "md5-2" } },
            download: YAML_B,
        });

        const res = await sync.sync(YAML_A, TRIP);

        expect(res?.action).toBe("pulled");
        expect(gdrive.loadTripSyncMap()[TRIP]).toEqual(behindRemote());
        expect(
            decideSyncAction({
                record: gdrive.loadTripSyncMap()[TRIP]!,
                remoteExists: true,
                remoteMd5: "md5-2",
                remoteHash: yamlFingerprint(YAML_B),
                localHash: yamlFingerprint(YAML_A),
            }),
        ).toBe("pull");
    });

    it("pulls an edit made outside this app, whose published hash is stale", async () => {
        // Someone edited the YAML in Drive itself: the bytes moved, but contentHash still
        // names the copy this app last wrote — which is exactly what is on this device.
        // Trusting the hash here would report `已是最新` and overwrite them on the next push.
        const agreedHash = yamlFingerprint(YAML_A);
        gdrive.saveTripSyncMap({
            [TRIP]: {
                fileId: "file-1",
                remoteMd5: "md5-1",
                localHash: agreedHash,
                remoteHash: agreedHash,
            },
        });
        await loadSync();
        createDriveStub({
            meta: {
                body: {
                    id: "file-1",
                    name: "東京.yaml",
                    md5Checksum: "md5-2",
                    appProperties: { contentHash: agreedHash },
                },
            },
            download: YAML_B,
        });

        const res = await sync.sync(YAML_A, TRIP);

        expect(res?.action).toBe("pulled");
        expect(res?.yaml).toBe(YAML_B);
    });
});

describe("sync: content equality", () => {
    it("settles a divergence where both sides were edited into the same content", async () => {
        // Would be a conflict on checksums alone, and there is nothing for the user to
        // decide: the two copies are byte-identical.
        gdrive.saveTripSyncMap({
            [TRIP]: {
                fileId: "file-1",
                remoteMd5: "md5-1",
                localHash: yamlFingerprint(YAML_A),
                remoteHash: yamlFingerprint(YAML_A),
            },
        });
        await loadSync();
        const calls = createDriveStub({
            meta: {
                body: {
                    id: "file-1",
                    name: "東京.yaml",
                    md5Checksum: "md5-2",
                    appProperties: { contentHash: yamlFingerprint(YAML_B) },
                },
            },
        });

        const res = await sync.sync(YAML_B, TRIP);

        expect(res?.action).toBe("up_to_date");
        expect(sync.conflictFor(TRIP, YAML_B)).toBeNull();
        // Neither side moves, and no bytes travel in either direction.
        expect(calls.some((c) => c.url.includes("alt=media") || c.url.includes("/upload/"))).toBe(
            false,
        );
        // The base has to advance too, or the next real edit reads as "both changed".
        expect(gdrive.loadTripSyncMap()[TRIP]).toEqual({
            fileId: "file-1",
            remoteMd5: "md5-2",
            localHash: yamlFingerprint(YAML_B),
            remoteHash: yamlFingerprint(YAML_B),
        });
    });

    it("leaves the base alone when up_to_date rests on no evidence at all", async () => {
        // Drive reported no checksum and the file carries no contentHash: nothing moved as
        // far as we can tell, which is not the same as having verified the two copies.
        const record = {
            fileId: "file-1",
            remoteMd5: "md5-1",
            localHash: yamlFingerprint(YAML_A),
            remoteHash: yamlFingerprint(YAML_A),
        };
        gdrive.saveTripSyncMap({ [TRIP]: record });
        await loadSync();
        createDriveStub({ meta: { body: { id: "file-1", name: "東京.yaml" } } });

        expect((await sync.sync(YAML_A, TRIP))?.action).toBe("up_to_date");
        expect(gdrive.loadTripSyncMap()[TRIP]).toEqual(record);
    });
});

describe("sync: checkOnly", () => {
    it("offers the download as its own tap instead of downloading, and never PATCHes or GETs the bytes", async () => {
        gdrive.saveTripSyncMap({
            [TRIP]: { fileId: "file-1", remoteMd5: "md5-1", localHash: yamlFingerprint(YAML_A) },
        });
        await loadSync();
        const calls = createDriveStub({
            meta: { body: { id: "file-1", name: "東京.yaml", md5Checksum: "md5-2" } },
            download: YAML_B,
        });

        const res = await sync.sync(YAML_A, TRIP, { checkOnly: true });

        expect(res?.action).toBe("pull_ready");
        expect(sync.cloudActionFor(TRIP, YAML_A)).toEqual({ kind: "download" });
        expect(sync.conflictFor(TRIP, YAML_A)).toBeNull();
        expect(calls.some((c) => c.url.includes("alt=media"))).toBe(false);
        expect(gdrive.loadTripSyncMap()[TRIP]?.remoteMd5).toBe("md5-1");
    });

    it("a real sync afterwards re-decides from scratch instead of trusting the armed flag", async () => {
        gdrive.saveTripSyncMap({
            [TRIP]: { fileId: "file-1", remoteMd5: "md5-1", localHash: yamlFingerprint(YAML_A) },
        });
        await loadSync();
        createDriveStub({
            meta: { body: { id: "file-1", name: "東京.yaml", md5Checksum: "md5-2" } },
            download: YAML_B,
        });
        await sync.sync(YAML_A, TRIP, { checkOnly: true });
        expect(sync.cloudActionFor(TRIP, YAML_A)).toEqual({ kind: "download" });

        // The user typed an edit before tapping `下載`: local is now dirty too, so the
        // follow-up call must land on "conflict", not blindly overwrite it.
        const res = await sync.sync(YAML_B, TRIP);

        expect(res?.action).toBe("conflict");
        expect(sync.cloudActionFor(TRIP, YAML_A)).toEqual({ kind: "conflict" });
    });

    it("offers the upload as its own tap when the bound file has gone, without re-creating it", async () => {
        // A clean trip decides `push` exactly when its Drive copy vanished — the user
        // tidied their Drive, or another device deleted it. A button that only promised
        // to compare must not resurrect a file someone deliberately removed.
        gdrive.saveTripSyncMap({
            [TRIP]: { fileId: "file-1", remoteMd5: "md5-1", localHash: yamlFingerprint(YAML_A) },
        });
        await loadSync();
        const calls = createDriveStub({ meta: { status: 404 } });

        const res = await sync.sync(YAML_A, TRIP, { checkOnly: true });

        expect(res?.action).toBe("push_ready");
        expect(calls.some((c) => c.url.includes("/upload/"))).toBe(false);
        expect(sync.cloudActionFor(TRIP, YAML_A)).toEqual({ kind: "upload", overwrite: false });
    });

    it("uploads on the follow-up tap that is no longer checkOnly", async () => {
        gdrive.saveTripSyncMap({
            [TRIP]: { fileId: "file-1", remoteMd5: "md5-1", localHash: yamlFingerprint(YAML_A) },
        });
        await loadSync();
        const calls = createDriveStub({
            meta: { status: 404 },
            upload: { id: "file-2", name: "東京.yaml", md5Checksum: "md5-2" },
        });
        await sync.sync(YAML_A, TRIP, { checkOnly: true });

        const res = await sync.sync(YAML_A, TRIP);

        expect(res?.action).toBe("pushed");
        // A new file, not a PATCH of the id that just answered 404.
        expect(calls.find((c) => c.url.includes("/upload/"))?.method).toBe("POST");
    });

    it("still up to date: toasts and keeps the button on check", async () => {
        gdrive.saveTripSyncMap({
            [TRIP]: { fileId: "file-1", remoteMd5: "md5-1", localHash: yamlFingerprint(YAML_A) },
        });
        await loadSync();
        createDriveStub({
            meta: { body: { id: "file-1", name: "東京.yaml", md5Checksum: "md5-1" } },
        });

        const res = await sync.sync(YAML_A, TRIP, { checkOnly: true });

        expect(res?.action).toBe("up_to_date");
        expect(sync.cloudActionFor(TRIP, YAML_A)).toEqual({ kind: "check" });
    });
});

describe("cloudActionFor", () => {
    it("offers upload for an unbound or dirty trip, check when clean", async () => {
        gdrive.saveTripSyncMap({
            [TRIP]: { fileId: "file-1", remoteMd5: "md5-1", localHash: yamlFingerprint(YAML_A) },
        });
        await loadSync();

        expect(sync.cloudActionFor("p-unbound", YAML_A)).toEqual({
            kind: "upload",
            overwrite: false,
        });
        expect(sync.cloudActionFor(TRIP, YAML_A)).toEqual({ kind: "check" });
        expect(sync.cloudActionFor(TRIP, YAML_B)).toEqual({ kind: "upload", overwrite: false });

        // Only once the bound file is live in the cloud list does the upload overwrite it.
        sync.cloudFiles = [
            { id: "file-1", name: "東京.yaml", modifiedTime: "2026-06-11T00:00:00Z" },
        ];
        expect(sync.cloudActionFor(TRIP, YAML_B)).toEqual({ kind: "upload", overwrite: true });
    });

    it("asks for login when signed out, whatever the trip's state", async () => {
        gdrive.clearGdriveUser();
        await loadSync();

        expect(sync.cloudActionFor(TRIP, YAML_A)).toEqual({ kind: "login" });
    });
});

describe("sync: conflict", () => {
    // A stale fingerprint: any value that is not YAML_A's makes the local side "changed",
    // which is all decideSyncAction compares.
    const diverged = { fileId: "file-1", remoteMd5: "md5-1", localHash: "stale-hash" };

    it("changes nothing on either side when both moved", async () => {
        gdrive.saveTripSyncMap({ [TRIP]: diverged });
        await loadSync();
        const calls = createDriveStub({
            meta: { body: { id: "file-1", name: "東京.yaml", md5Checksum: "md5-2" } },
            download: YAML_B,
        });

        const res = await sync.sync(YAML_A, TRIP);

        expect(res?.action).toBe("conflict");
        expect(sync.conflictFor(TRIP, YAML_A)).toEqual({ tripId: TRIP, fileName: "東京" });
        // No upload, no download, and the record untouched — this is the property the
        // "never destructive on its own" contract rests on.
        expect(calls.some((c) => c.url.includes("/upload/"))).toBe(false);
        expect(calls.some((c) => c.url.includes("alt=media"))).toBe(false);
        expect(gdrive.loadTripSyncMap()[TRIP]).toEqual(diverged);
    });

    it("force local overwrites the remote and clears the conflict", async () => {
        gdrive.saveTripSyncMap({ [TRIP]: diverged });
        await loadSync();
        const calls = createDriveStub({
            meta: { body: { id: "file-1", name: "東京.yaml", md5Checksum: "md5-2" } },
            upload: { id: "file-1", name: "東京.yaml", md5Checksum: "md5-3" },
        });
        await sync.sync(YAML_A, TRIP);
        expect(sync.conflictFor(TRIP, YAML_A)).not.toBeNull();

        const res = await sync.sync(YAML_A, TRIP, { force: "local" });

        expect(res?.action).toBe("pushed");
        expect(sync.conflictFor(TRIP, YAML_A)).toBeNull();
        expect(calls.filter((c) => c.url.includes("/upload/")).length).toBe(1);
        expect(gdrive.loadTripSyncMap()[TRIP]?.remoteMd5).toBe("md5-3");
    });

    it("force remote returns the cloud copy and clears the conflict", async () => {
        gdrive.saveTripSyncMap({ [TRIP]: diverged });
        await loadSync();
        createDriveStub({
            meta: { body: { id: "file-1", name: "東京.yaml", md5Checksum: "md5-2" } },
            download: YAML_B,
        });
        await sync.sync(YAML_A, TRIP);

        const res = await sync.sync(YAML_A, TRIP, { force: "remote" });

        expect(res?.action).toBe("pulled");
        expect(res?.yaml).toBe(YAML_B);
        // The conflict outlives the download and is cleared by the commit, so a pull the
        // caller could not land leaves the decision strip up rather than looking settled.
        expect(sync.conflictFor(TRIP, YAML_A)).not.toBeNull();
        res?.commit?.();
        expect(sync.conflictFor(TRIP, YAML_A)).toBeNull();
    });

    it("offers no push for a trip whose conflict is unresolved", async () => {
        gdrive.saveTripSyncMap({ [TRIP]: diverged });
        await loadSync();
        createDriveStub({
            meta: { body: { id: "file-1", name: "東京.yaml", md5Checksum: "md5-2" } },
        });
        await sync.sync(YAML_A, TRIP);
        expect(sync.conflictFor(TRIP, YAML_A)).not.toBeNull();

        // A prompt to upload would compete with the decision strip for the same answer.
        expect(sync.hasUnpushedEdits(TRIP, YAML_B)).toBe(false);
    });
});

describe("sync: guards", () => {
    it("does nothing when not signed in", async () => {
        gdrive.clearGdriveUser();
        await loadSync();
        createDriveStub({});

        expect(await sync.sync(YAML_A, TRIP)).toBeNull();
    });

    it("reports up to date without writing when neither side moved", async () => {
        const record = { fileId: "file-1", remoteMd5: "md5-1", localHash: yamlFingerprint(YAML_A) };
        gdrive.saveTripSyncMap({ [TRIP]: record });
        await loadSync();
        const calls = createDriveStub({
            meta: { body: { id: "file-1", name: "東京.yaml", md5Checksum: "md5-1" } },
        });

        const res = await sync.sync(YAML_A, TRIP);

        expect(res?.action).toBe("up_to_date");
        expect(calls.some((c) => c.url.includes("/upload/"))).toBe(false);
        expect(gdrive.loadTripSyncMap()[TRIP]).toEqual(record);
    });

    it("drops the cached token on a 401 so the next attempt re-authenticates", async () => {
        gdrive.saveTripSyncMap({
            [TRIP]: { fileId: "file-1", remoteMd5: "md5-1", localHash: "h" },
        });
        await loadSync();
        createDriveStub({ meta: { status: 401 } });

        expect(await sync.sync(YAML_A, TRIP)).toBeNull();
        expect(gdrive.getCachedAccessToken()).toBeNull();
    });

    it("keeps the cached token on a 403, which is usually a rate limit", async () => {
        gdrive.saveTripSyncMap({
            [TRIP]: { fileId: "file-1", remoteMd5: "md5-1", localHash: "h" },
        });
        await loadSync();
        createDriveStub({ meta: { status: 403 } });

        expect(await sync.sync(YAML_A, TRIP)).toBeNull();
        expect(gdrive.getCachedAccessToken()).toBe("token-1");
    });
});

describe("rebinding after the local state is lost", () => {
    const YAML_ID = "trip:\n  name: 東京\n  id: t-tokyo\ndays:\n  - date: '2026-10-01'\n";
    const YAML_ID_EDITED = "trip:\n  name: 東京改\n  id: t-tokyo\ndays:\n  - date: '2026-10-01'\n";

    /** The state a sign-out and back in leaves: the trip is still here, the binding is not. */
    function seedUnboundTrip(yaml: string = YAML_ID) {
        appStorage.set(USER_YAML_KEY, yaml);
        ensureActiveProfileId();
    }

    /** One listing answer carrying the appProperties Drive would return. */
    function stubList(
        files: {
            id: string;
            name: string;
            tripId?: string;
            contentHash?: string;
            md5Checksum?: string;
        }[],
    ) {
        return createDriveStub({
            list: files.map((f) => ({
                id: f.id,
                name: f.name,
                modifiedTime: "2026-08-24T00:00:00Z",
                md5Checksum: f.md5Checksum ?? "md5-1",
                appProperties: { showmewayTripId: f.tripId, contentHash: f.contentHash },
            })),
        });
    }

    it("re-binds silently when the cloud copy is the same content", async () => {
        seedUnboundTrip();
        await loadSync();
        stubList([
            {
                id: "file-1",
                name: "東京.yaml",
                tripId: "t-tokyo",
                contentHash: yamlFingerprint(YAML_ID),
            },
        ]);

        await sync.refreshFiles({ force: true });

        const profileId = getActiveProfileId()!;
        // A complete merge base, recovered from the listing alone — nothing was downloaded.
        expect(gdrive.loadTripSyncMap()[profileId]).toEqual({
            fileId: "file-1",
            remoteMd5: "md5-1",
            remoteHash: yamlFingerprint(YAML_ID),
            localHash: yamlFingerprint(YAML_ID),
        });
        expect(sync.conflictFor(profileId, YAML_ID)).toBeNull();
    });

    // The file was deleted and another device has since uploaded the trip again.
    it("re-binds a trip whose bound file is gone to the copy that replaced it, instead of pushing a second one", async () => {
        seedUnboundTrip();
        const profileId = getActiveProfileId()!;
        gdrive.saveTripSyncMap({
            [profileId]: {
                fileId: "file-deleted",
                remoteMd5: "md5-0",
                localHash: yamlFingerprint(YAML_ID),
                remoteHash: yamlFingerprint(YAML_ID),
            },
        });
        await loadSync();
        stubList([
            {
                id: "file-2",
                name: "東京.yaml",
                tripId: "t-tokyo",
                contentHash: yamlFingerprint(YAML_ID),
            },
        ]);

        await sync.refreshFiles({ force: true });

        expect(sync.cloudFileId(profileId)).toBe("file-2");
        expect(sync.conflictFor(profileId, YAML_ID)).toBeNull();
    });

    it("binds but asks when the two copies have drifted apart", async () => {
        seedUnboundTrip(YAML_ID_EDITED);
        await loadSync();
        stubList([
            {
                id: "file-1",
                name: "東京",
                tripId: "t-tokyo",
                contentHash: yamlFingerprint(YAML_ID),
            },
        ]);

        await sync.refreshFiles({ force: true });

        const profileId = getActiveProfileId()!;
        // Bound, so nothing creates a second file — but with no local agreement recorded.
        expect(sync.cloudFileId(profileId)).toBe("file-1");
        expect(gdrive.loadTripSyncMap()[profileId]?.localHash).toBeUndefined();
        expect(sync.conflictFor(profileId, YAML_ID_EDITED)).toEqual({
            tripId: profileId,
            fileName: "東京",
        });
    });

    it("holds the drifted trip on that conflict, since the record alone would push", async () => {
        seedUnboundTrip(YAML_ID_EDITED);
        await loadSync();
        stubList([
            {
                id: "file-1",
                name: "東京",
                tripId: "t-tokyo",
                contentHash: yamlFingerprint(YAML_ID),
            },
        ]);
        await sync.refreshFiles({ force: true });
        const profileId = getActiveProfileId()!;

        expect(sync.hasUnpushedEdits(profileId, YAML_ID_EDITED)).toBe(false);
    });

    it("keeps holding the drifted trip after a reload drops the in-memory conflict", async () => {
        // The failure this guards: the record is persisted, the conflict used not to be.
        // A restart left a binding with no base — which decides `push` on its own — and
        // the next checklist tap overwrote the cloud copy nobody had looked at yet.
        seedUnboundTrip(YAML_ID_EDITED);
        await loadSync();
        stubList([
            {
                id: "file-1",
                name: "東京",
                tripId: "t-tokyo",
                contentHash: yamlFingerprint(YAML_ID),
            },
        ]);
        await sync.refreshFiles({ force: true });
        const profileId = getActiveProfileId()!;

        vi.resetModules();
        await loadSync();
        const calls = createDriveStub({
            meta: { body: { id: "file-1", name: "東京", md5Checksum: "md5-1" } },
        });

        expect(sync.conflictFor(profileId, YAML_ID_EDITED)).not.toBeNull();
        expect(await sync.sync(YAML_ID_EDITED, profileId)).toMatchObject({ action: "conflict" });
        expect(calls.some((c) => c.url.includes("/upload/"))).toBe(false);
    });

    it("resolves the recorded divergence once the user picks a side", async () => {
        seedUnboundTrip(YAML_ID_EDITED);
        await loadSync();
        stubList([
            {
                id: "file-1",
                name: "東京",
                tripId: "t-tokyo",
                contentHash: yamlFingerprint(YAML_ID),
            },
        ]);
        await sync.refreshFiles({ force: true });
        const profileId = getActiveProfileId()!;
        createDriveStub({
            meta: { body: { id: "file-1", name: "東京", md5Checksum: "md5-1" } },
            upload: { id: "file-1", name: "東京.yaml", md5Checksum: "md5-2" },
        });

        await sync.sync(YAML_ID_EDITED, profileId, { force: "local" });

        expect(gdrive.loadTripSyncMap()[profileId]?.diverged).toBeUndefined();
        expect(sync.conflictFor(profileId, YAML_ID_EDITED)).toBeNull();
    });

    it("leaves a trip that is already bound alone", async () => {
        seedUnboundTrip();
        appStorage.set(
            gdrive.GDRIVE_TRIPS_STORAGE,
            JSON.stringify({ [TRIP]: { fileId: "file-old", remoteMd5: "md5-old" } }),
        );
        await loadSync();
        stubList([
            {
                id: "file-1",
                name: "東京.yaml",
                tripId: "t-tokyo",
                contentHash: yamlFingerprint(YAML_ID),
            },
        ]);

        await sync.refreshFiles({ force: true });

        expect(gdrive.loadTripSyncMap()[TRIP]?.fileId).toBe("file-old");
    });

    it("ignores files no local trip claims, and trips no file claims", async () => {
        seedUnboundTrip();
        await loadSync();
        stubList([
            { id: "file-1", name: "首爾.yaml", tripId: "t-seoul", contentHash: "whatever" },
            { id: "file-2", name: "無標記.yaml" },
        ]);

        await sync.refreshFiles({ force: true });

        expect(gdrive.loadTripSyncMap()).toEqual({});
    });

    it("takes the newest of two files claiming one trip", async () => {
        // Exactly the duplicates the missing rebind used to produce; listCloudTrips orders
        // by modifiedTime, so the first match is the one to keep.
        seedUnboundTrip();
        await loadSync();
        stubList([
            {
                id: "file-new",
                name: "東京.yaml",
                tripId: "t-tokyo",
                contentHash: yamlFingerprint(YAML_ID),
            },
            {
                id: "file-old",
                name: "東京.yaml",
                tripId: "t-tokyo",
                contentHash: yamlFingerprint(YAML_ID),
            },
        ]);

        await sync.refreshFiles({ force: true });

        expect(sync.cloudFileId(getActiveProfileId()!)).toBe("file-new");
    });

    it("re-runs a rebind pass that a sync in flight made it skip", async () => {
        // Nothing else would retry it: the 60s listing TTL turns every later refresh into
        // a cache hit, and the trip left unbound creates a duplicate Drive file on its
        // next push — the very bug rebinding exists to prevent.
        const parkedYaml = "trip:\n  name: 京都\n  id: t-kyoto\ndays:\n  - date: '2026-11-01'\n";
        seedUnboundTrip();
        localStorage.setItem(
            "showmeway_profiles",
            JSON.stringify([{ id: "p-parked", yaml: parkedYaml, savedAt: "2026-08-01T00:00:00Z" }]),
        );
        gdrive.saveTripSyncMap({
            [TRIP]: { fileId: "file-1", remoteMd5: "md5-1", localHash: yamlFingerprint(YAML_A) },
        });
        await loadSync();

        let releaseMeta: (() => void) | null = null;
        const listBody = {
            files: [
                {
                    id: "file-2",
                    name: "京都.yaml",
                    modifiedTime: "2026-08-24T00:00:00Z",
                    md5Checksum: "md5-2",
                    appProperties: {
                        showmewayTripId: "t-kyoto",
                        contentHash: yamlFingerprint(parkedYaml),
                    },
                },
            ],
        };
        vi.stubGlobal(
            "fetch",
            vi.fn((url: string, init?: RequestInit) => {
                // The trip's own metadata is the one call the sync blocks on, so the
                // listing lands while it is still in flight.
                if (url.includes("/drive/v3/files/file-1")) {
                    return new Promise((resolve) => {
                        releaseMeta = () =>
                            resolve({
                                ok: true,
                                status: 200,
                                json: () =>
                                    Promise.resolve({
                                        id: "file-1",
                                        name: "東京.yaml",
                                        md5Checksum: "md5-1",
                                    }),
                            });
                    });
                }
                if (url.endsWith("/drive/v3/files") && (init?.method ?? "GET") === "POST") {
                    return Promise.resolve({
                        ok: true,
                        status: 200,
                        json: () => Promise.resolve({ id: "folder-1" }),
                    });
                }
                return Promise.resolve({
                    ok: true,
                    status: 200,
                    json: () => Promise.resolve(listBody),
                });
            }),
        );

        const inFlight = sync.sync(YAML_A, TRIP);
        await sync.refreshFiles({ force: true });
        // Skipped, because the sync owns the record map for the moment.
        expect(sync.cloudFileId("p-parked")).toBeNull();

        releaseMeta!();
        await inFlight;
        // Drained by the retry the busy lock schedules on its way out.
        await vi.waitFor(() => expect(sync.cloudFileId("p-parked")).toBe("file-2"));
    });

    it("binds a parked profile too, not only the trip on screen", async () => {
        const parkedYaml = "trip:\n  name: 京都\n  id: t-kyoto\ndays:\n  - date: '2026-11-01'\n";
        seedUnboundTrip();
        localStorage.setItem(
            "showmeway_profiles",
            JSON.stringify([{ id: "p-parked", yaml: parkedYaml, savedAt: "2026-08-01T00:00:00Z" }]),
        );
        await loadSync();
        stubList([
            {
                id: "file-2",
                name: "京都.yaml",
                tripId: "t-kyoto",
                contentHash: yamlFingerprint(parkedYaml),
            },
        ]);

        await sync.refreshFiles({ force: true });

        expect(sync.cloudFileId("p-parked")).toBe("file-2");
    });
});

describe("record bookkeeping", () => {
    it("adopts a downloaded cloud trip as the agreed copy", async () => {
        await loadSync();
        sync.adoptCloudTrip(TRIP, "file-9", YAML_A, "md5-9");

        expect(sync.cloudFileId(TRIP)).toBe("file-9");
        expect(gdrive.loadTripSyncMap()[TRIP]).toEqual({
            fileId: "file-9",
            remoteMd5: "md5-9",
            localHash: yamlFingerprint(YAML_A),
            remoteHash: yamlFingerprint(YAML_A),
        });
    });

    it("forgets everything about a trip on unbind", async () => {
        await loadSync();
        sync.adoptCloudTrip(TRIP, "file-9", YAML_A, "md5-9");
        sync.unbindTrip(TRIP);

        expect(sync.cloudFileId(TRIP)).toBeNull();
        expect(gdrive.loadTripSyncMap()).toEqual({});
    });

    it("unbinds every trip pointing at a file it deleted from Drive", async () => {
        await loadSync();
        sync.adoptCloudTrip("p-a", "file-1", YAML_A, "md5-1");
        sync.adoptCloudTrip("p-b", "file-2", YAML_B, "md5-2");
        createDriveStub({});

        await sync.deleteTrip("file-1");

        expect(sync.cloudFileId("p-a")).toBeNull();
        expect(sync.cloudFileId("p-b")).toBe("file-2");
    });
});

describe("boundFileIdsFor", () => {
    function cloudFile(id: string): { id: string; name: string; modifiedTime: string } {
        return { id, name: `${id}.yaml`, modifiedTime: "2026-06-11T00:00:00Z" };
    }

    it("includes only ids whose bound file is still present in cloudFiles", async () => {
        await loadSync();
        sync.adoptCloudTrip("p-a", "file-1", YAML_A, "md5-1");
        sync.adoptCloudTrip("p-b", "file-2", YAML_B, "md5-2");
        sync.cloudFiles = [cloudFile("file-1")]; // file-2 has since been trashed/removed

        expect([...sync.boundFileIdsFor(["p-a", "p-b"])]).toEqual(["file-1"]);
    });

    it("omits an unbound trip id entirely", async () => {
        await loadSync();
        sync.adoptCloudTrip("p-a", "file-1", YAML_A, "md5-1");
        sync.cloudFiles = [cloudFile("file-1")];

        expect([...sync.boundFileIdsFor(["p-a", "p-never-bound"])]).toEqual(["file-1"]);
    });

    it("returns an empty set when nothing is bound or nothing is live", async () => {
        await loadSync();
        expect(sync.boundFileIdsFor([]).size).toBe(0);
        expect(sync.boundFileIdsFor(["p-a"]).size).toBe(0);
    });
});

describe("disconnect", () => {
    // Signing into another account afterwards must not PATCH files the first one owns.
    it("forgets every binding, which the next sign-in rebuilds from its own listing", async () => {
        await loadSync();
        sync.adoptCloudTrip(TRIP, "file-1", YAML_A, "md5-1");

        sync.disconnect();

        expect(sync.cloudFileId(TRIP)).toBeNull();
        expect(gdrive.loadTripSyncMap()).toEqual({});
    });
});

describe("hasUnpushedEdits", () => {
    it("is true only for a bound trip whose YAML has moved since the last agreement", async () => {
        gdrive.saveTripSyncMap({
            [TRIP]: { fileId: "file-1", remoteMd5: "md5-1", localHash: yamlFingerprint(YAML_A) },
        });
        await loadSync();

        expect(sync.hasUnpushedEdits(TRIP, YAML_A)).toBe(false);
        expect(sync.hasUnpushedEdits(TRIP, YAML_B)).toBe(true);
    });

    it("is false for a trip Drive has never held", async () => {
        await loadSync();

        // An edit to a trip that has never been uploaded is not an unsynced change; it is a
        // trip that does not sync, and prompting would offer to create a file nobody asked for.
        expect(sync.hasUnpushedEdits(TRIP, YAML_A)).toBe(false);
    });

    it("is false while signed out, whatever the record says", async () => {
        gdrive.saveTripSyncMap({
            [TRIP]: { fileId: "file-1", remoteMd5: "md5-1", localHash: yamlFingerprint(YAML_A) },
        });
        gdrive.clearGdriveUser();
        await loadSync();

        expect(sync.hasUnpushedEdits(TRIP, YAML_B)).toBe(false);
    });
});

describe("cloudCopyFor", () => {
    const RECORD = { fileId: "file-1", remoteMd5: "md5-1", localHash: yamlFingerprint(YAML_A) };

    it("reports no copy for a trip Drive has never held", async () => {
        await loadSync();

        expect(sync.cloudCopyFor(TRIP, YAML_A)).toBe("none");
    });

    it("tells a copy that has everything apart from one missing local edits", async () => {
        gdrive.saveTripSyncMap({ [TRIP]: RECORD });
        await loadSync();

        expect(sync.cloudCopyFor(TRIP, YAML_A)).toBe("kept");
        expect(sync.cloudCopyFor(TRIP, YAML_B)).toBe("behind");
    });

    it("reports no copy once signed out, since signing out forgets the binding", async () => {
        gdrive.saveTripSyncMap({ [TRIP]: RECORD });
        await loadSync();

        sync.disconnect();

        expect(sync.cloudCopyFor(TRIP, YAML_A)).toBe("none");
    });

    it("reports no copy once a loaded listing no longer has the bound file", async () => {
        gdrive.saveTripSyncMap({ [TRIP]: RECORD });
        await loadSync();
        createDriveStub({ list: [] });
        await sync.refreshFiles({ force: true });

        expect(sync.cloudCopyFor(TRIP, YAML_A)).toBe("none");
    });
});

describe("remoteStatusFor", () => {
    const AGREED = { fileId: "file-1", remoteMd5: "md5-1", remoteHash: "", localHash: "" };

    /** The listing as the background refresh leaves it, with both checksums on the file. */
    async function listWith(file: { md5Checksum?: string; contentHash?: string }) {
        createDriveStub({
            list: [
                {
                    id: "file-1",
                    name: "東京.yaml",
                    modifiedTime: "2026-08-24T00:00:00Z",
                    md5Checksum: file.md5Checksum ?? "md5-1",
                    appProperties: { contentHash: file.contentHash },
                },
            ],
        });
        await sync.refreshFiles({ force: true });
    }

    function agreedOn(yaml: string) {
        return { ...AGREED, remoteHash: yamlFingerprint(yaml), localHash: yamlFingerprint(yaml) };
    }

    it("offers the download when only Drive moved", async () => {
        gdrive.saveTripSyncMap({ [TRIP]: agreedOn(YAML_A) });
        await loadSync();
        await listWith({ md5Checksum: "md5-2", contentHash: yamlFingerprint(YAML_B) });

        expect(sync.remoteStatusFor(TRIP, YAML_A)).toBe("pull");
    });

    it("reports the divergence when both sides moved", async () => {
        gdrive.saveTripSyncMap({ [TRIP]: agreedOn(YAML_A) });
        await loadSync();
        await listWith({ md5Checksum: "md5-2", contentHash: "remote-edit" });

        expect(sync.remoteStatusFor(TRIP, YAML_B)).toBe("conflict");
    });

    it("stays silent when nothing moved, and when only the local copy did", async () => {
        gdrive.saveTripSyncMap({ [TRIP]: agreedOn(YAML_A) });
        await loadSync();
        await listWith({ contentHash: yamlFingerprint(YAML_A) });

        expect(sync.remoteStatusFor(TRIP, YAML_A)).toBeNull();
        // A local-only edit is the publish prompt's business, not this one's.
        expect(sync.remoteStatusFor(TRIP, YAML_B)).toBeNull();
    });

    it("stays silent when the bound file is not in the listing", async () => {
        gdrive.saveTripSyncMap({ [TRIP]: agreedOn(YAML_A) });
        await loadSync();
        createDriveStub({ list: [] });
        await sync.refreshFiles({ force: true });

        // A vanished cloud copy is a decision for the `同步` button, not a background notice.
        expect(sync.remoteStatusFor(TRIP, YAML_A)).toBeNull();
    });
});

describe("refreshFiles", () => {
    const CLOUD = { id: "file-1", name: "東京.yaml", modifiedTime: "2026-06-11T00:00:00Z" };

    /** How many list round-trips actually went out. */
    function listCalls(calls: { url: string }[]): number {
        return calls.filter((c) => decodeURIComponent(c.url).includes("mimeType = 'text/yaml'"))
            .length;
    }

    it("serves the cached list inside the TTL and refetches once past it", async () => {
        await loadSync();
        const calls = createDriveStub({ list: [CLOUD], meta: { body: { id: "folder-1" } } });

        vi.useFakeTimers();
        try {
            await sync.refreshFiles();
            expect(listCalls(calls)).toBe(1);

            await sync.refreshFiles();
            expect(listCalls(calls)).toBe(1);

            vi.advanceTimersByTime(61_000);
            await sync.refreshFiles();
            expect(listCalls(calls)).toBe(2);
        } finally {
            vi.useRealTimers();
        }
    });

    it("refetches inside the TTL when forced, which is what a push or delete needs", async () => {
        await loadSync();
        const calls = createDriveStub({ list: [CLOUD], meta: { body: { id: "folder-1" } } });

        await sync.refreshFiles();
        await sync.refreshFiles({ force: true });

        expect(listCalls(calls)).toBe(2);
    });

    it("never reaches Google when the token has expired", async () => {
        gdrive.clearCachedAccessToken();
        await loadSync();
        const calls = createDriveStub({ list: [CLOUD], meta: { body: { id: "folder-1" } } });

        await sync.refreshFiles();

        // The whole point: no request, and above all no popup outside a gesture.
        expect(calls.length).toBe(0);
        expect(sync.cloudListState).toBe("failed");
    });

    it("keeps the last good list when a later refresh fails, so a retry cannot flash empty", async () => {
        await loadSync();
        createDriveStub({ list: [CLOUD], meta: { body: { id: "folder-1" } } });
        await sync.refreshFiles();
        expect(sync.cloudFiles).toHaveLength(1);

        gdrive.clearCachedAccessToken();
        await sync.refreshFiles({ force: true });

        expect(sync.cloudListState).toBe("failed");
        expect(sync.cloudFiles).toHaveLength(1);
    });

    it("reports idle rather than failed when nobody is signed in", async () => {
        gdrive.clearGdriveUser();
        await loadSync();

        expect(await sync.refreshFiles()).toEqual([]);
        expect(sync.cloudListState).toBe("idle");
    });
});

describe("connect", () => {
    /** Captures the prompt GIS was asked for; the token cache must be empty or it short-circuits. */
    function stubGis(): string[] {
        const prompts: string[] = [];
        vi.stubGlobal("window", {
            google: {
                accounts: {
                    oauth2: {
                        initTokenClient: (config: {
                            prompt?: string;
                            callback: (r: unknown) => void;
                        }) => ({
                            requestAccessToken: (opts?: { prompt?: string }) => {
                                prompts.push(opts?.prompt ?? config.prompt ?? "");
                                config.callback({
                                    access_token: "gis-token",
                                    expires_in: 3600,
                                    scope: "https://www.googleapis.com/auth/drive.file",
                                });
                            },
                        }),
                    },
                },
            },
        });
        vi.stubGlobal(
            "fetch",
            vi.fn((url: string) => {
                if (url.includes("oauth2/v3/userinfo")) {
                    return Promise.resolve({
                        ok: true,
                        status: 200,
                        json: () => Promise.resolve({ email: "a@example.com", name: "A" }),
                    });
                }
                return Promise.resolve({
                    ok: true,
                    status: 200,
                    json: () => Promise.resolve({ files: [] }),
                });
            }),
        );
        return prompts;
    }

    it("re-authorizes an account that is already signed in without the consent screen", async () => {
        gdrive.clearCachedAccessToken();
        await loadSync();
        const prompts = stubGis();

        expect(await sync.connect()).toBe(true);
        expect(prompts).toEqual([""]);
    });

    it("asks for consent on a first sign-in", async () => {
        gdrive.clearGdriveUser();
        gdrive.clearCachedAccessToken();
        await loadSync();
        const prompts = stubGis();

        expect(await sync.connect()).toBe(true);
        expect(prompts).toEqual(["consent"]);
    });
});

// The share link is metadata, never content: it has to reach the user's own other devices
// through the Drive file, while the YAML a recipient decrypts stays free of it.
describe("sync: the share link rides in appProperties", () => {
    const LINK = {
        id: "sh0rt1d",
        key: "K".repeat(22),
        editToken: "edit-token",
        createdAt: "2026-09-04T00:00:00.000Z",
        updatedAt: "2026-09-04T00:00:00.000Z",
        expiresAt: null,
    };

    function seedShareLink(profileId = TRIP) {
        localStorage.setItem("showmeway_share_links", JSON.stringify({ [profileId]: LINK }));
    }

    it("publishes the link this device holds alongside the content", async () => {
        seedShareLink();
        await loadSync();
        const calls = createDriveStub({ upload: { id: "file-1", name: "東京.yaml" } });

        await sync.sync(YAML_A, TRIP);

        const upload = calls.find((c) => c.url.includes("/upload/"));
        expect(upload?.body).toContain(`"shareLink":"${LINK.id}.${LINK.key}.${LINK.editToken}"`);
        // Metadata only — the part carrying the trip must not name the key or the token.
        expect(upload?.body?.slice(upload.body.indexOf("trip:"))).not.toContain(LINK.key);
    });

    it("leaves the property alone when this device holds no link, rather than clearing another device's", async () => {
        await loadSync();
        const calls = createDriveStub({ upload: { id: "file-1", name: "東京.yaml" } });

        await sync.sync(YAML_A, TRIP);

        expect(calls.find((c) => c.url.includes("/upload/"))?.body).not.toContain("shareLink");
    });

    it("adopts the link a bound file carries, so the other device updates the same one", async () => {
        gdrive.saveTripSyncMap({
            [TRIP]: {
                fileId: "file-1",
                remoteMd5: "md5-1",
                localHash: yamlFingerprint(YAML_A),
                remoteHash: yamlFingerprint(YAML_A),
            },
        });
        await loadSync();
        createDriveStub({
            meta: {
                body: {
                    id: "file-1",
                    name: "東京.yaml",
                    md5Checksum: "md5-1",
                    appProperties: {
                        contentHash: yamlFingerprint(YAML_A),
                        shareLink: `${LINK.id}.${LINK.key}.${LINK.editToken}`,
                        shareLinkAt: "...",
                    },
                },
            },
        });

        await sync.sync(YAML_A, TRIP);

        const { shareLinks } = await import("./share-link.svelte");
        expect(shareLinks.forTrip(TRIP)).toMatchObject({
            id: LINK.id,
            key: LINK.key,
            editToken: LINK.editToken,
        });
    });

    it("pushShareLink patches metadata only, and clears the pair once the link is revoked", async () => {
        gdrive.saveTripSyncMap({ [TRIP]: { fileId: "file-1", localHash: "h" } });
        seedShareLink();
        await loadSync();
        const calls = createDriveStub({});

        await sync.pushShareLink(TRIP);
        expect(calls.some((c) => c.url.includes("/upload/"))).toBe(false);
        expect(calls.at(-1)?.method).toBe("PATCH");
        expect(calls.at(-1)?.url).toContain("/drive/v3/files/file-1");
        expect(calls.at(-1)?.body).toContain(LINK.editToken);

        const { shareLinks } = await import("./share-link.svelte");
        shareLinks.forget(TRIP);
        await sync.pushShareLink(TRIP);

        expect(calls.at(-1)?.body).toBe('{"appProperties":{"shareLink":null,"shareLinkAt":null}}');
    });

    it("syncs tripOrigin in appProperties on push and clears it when untracked", async () => {
        localStorage.setItem(
            "showmeway_trip_origins",
            JSON.stringify({
                [TRIP]: {
                    receivedAt: "2026-09-04T00:00:00.000Z",
                    updatedAt: "2026-09-04T00:00:00.000Z",
                    id: LINK.id,
                    key: LINK.key,
                    takenHash: "h-shared",
                },
            }),
        );
        await loadSync();
        const calls = createDriveStub({ upload: { id: "file-1", name: "東京.yaml" } });

        await sync.sync(YAML_A, TRIP);

        const upload = calls.find((c) => c.url.includes("/upload/"));
        expect(upload?.body).toContain(`"originLink":"${LINK.id}.${LINK.key}"`);
        expect(upload?.body).toContain("h-shared");
        expect(upload?.body).not.toContain("edit-token");

        const { tripOrigins } = await import("./trip-origin.svelte");
        tripOrigins.untrack(TRIP);
        await sync.pushTripOrigin(TRIP);
        expect(calls.at(-1)?.body).toContain('"originLink":"untracked"');
    });

    it("retries a pending origin push on the next refreshFiles when an earlier push had no cached token", async () => {
        gdrive.saveTripSyncMap({
            [TRIP]: {
                fileId: "file-1",
                remoteMd5: "md5-1",
                localHash: yamlFingerprint(YAML_A),
                remoteHash: yamlFingerprint(YAML_A),
            },
        });
        localStorage.setItem(
            "showmeway_trip_origins",
            JSON.stringify({
                [TRIP]: {
                    receivedAt: "2026-09-04T00:00:00.000Z",
                    updatedAt: "2026-09-04T00:00:00.000Z",
                    id: LINK.id,
                    key: LINK.key,
                    takenHash: "h-v1",
                },
            }),
        );
        await loadSync();
        // Token expired while user chose `停止追蹤` → queued as pendingPush.
        gdrive.clearCachedAccessToken();
        const { tripOrigins } = await import("./trip-origin.svelte");
        tripOrigins.untrack(TRIP);
        await sync.pushTripOrigin(TRIP);
        expect(tripOrigins.pendingPushIds()).toEqual([TRIP]);

        // Next listing with a valid token flushes the untracked tombstone instead of re-adopting Drive's older origin.
        gdrive.setCachedAccessToken("valid-token", 3600);
        const { encodeTripOriginProperties } = await import("$lib/infra/storage/trip-origins");
        const oldRemoteOrigin = encodeTripOriginProperties({
            receivedAt: "2026-09-04T00:00:00.000Z",
            updatedAt: "2026-09-04T00:00:00.000Z",
            id: LINK.id,
            key: LINK.key,
            takenHash: "h-v1",
        })!;
        const calls = createDriveStub({
            list: [
                {
                    id: "file-1",
                    name: "東京.yaml",
                    modifiedTime: "2026-09-05T00:00:00.000Z",
                    md5Checksum: "md5-1",
                    appProperties: { contentHash: yamlFingerprint(YAML_A), ...oldRemoteOrigin },
                },
            ],
        });

        await sync.refreshFiles({ force: true });

        expect(
            calls.some((c) => c.method === "PATCH" && c.body?.includes('"originLink":"untracked"')),
        ).toBe(true);
        expect(tripOrigins.isShared(TRIP)).toBe(false);
        expect(tripOrigins.pendingPushIds()).toEqual([]);
    });

    it("ignores and clears a self-referential origin on Drive when shareLink owns the same id", async () => {
        gdrive.saveTripSyncMap({
            [TRIP]: {
                fileId: "file-1",
                remoteMd5: "md5-1",
                localHash: yamlFingerprint(YAML_A),
                remoteHash: yamlFingerprint(YAML_A),
            },
        });
        localStorage.setItem(
            "showmeway_trip_origins",
            JSON.stringify({
                [TRIP]: {
                    receivedAt: "2026-09-04T00:00:00.000Z",
                    updatedAt: "2026-09-04T00:00:00.000Z",
                    id: LINK.id,
                    key: LINK.key,
                    takenHash: "h-v1",
                },
            }),
        );
        await loadSync();
        const calls = createDriveStub({
            meta: {
                body: {
                    id: "file-1",
                    name: "東京.yaml",
                    md5Checksum: "md5-1",
                    appProperties: {
                        contentHash: yamlFingerprint(YAML_A),
                        shareLink: `${LINK.id}.${LINK.key}.${LINK.editToken}`,
                        shareLinkAt: "...",
                        originLink: `${LINK.id}.${LINK.key}`,
                        originState: "...",
                    },
                },
            },
        });

        await sync.sync(YAML_A, TRIP);

        const { tripOrigins } = await import("./trip-origin.svelte");
        expect(tripOrigins.isShared(TRIP)).toBe(false);
        expect(
            calls.some(
                (c) =>
                    c.method === "PATCH" &&
                    c.body === '{"appProperties":{"originLink":null,"originState":null}}',
            ),
        ).toBe(true);
    });

    it("replaces a newer local takenHash with the remote origin when committing a forced pull", async () => {
        gdrive.saveTripSyncMap({
            [TRIP]: {
                fileId: "file-1",
                remoteMd5: "md5-1",
                localHash: yamlFingerprint(YAML_A),
                remoteHash: yamlFingerprint(YAML_A),
            },
        });
        localStorage.setItem(
            "showmeway_trip_origins",
            JSON.stringify({
                [TRIP]: {
                    receivedAt: "2026-09-04T00:00:00.000Z",
                    updatedAt: "2026-09-10T00:00:00.000Z",
                    id: LINK.id,
                    key: LINK.key,
                    takenHash: "h-newer-local",
                },
            }),
        );
        await loadSync();
        const { encodeTripOriginProperties } = await import("$lib/infra/storage/trip-origins");
        const cloudOrigin = encodeTripOriginProperties({
            receivedAt: "2026-09-04T00:00:00.000Z",
            updatedAt: "2026-09-05T00:00:00.000Z",
            id: LINK.id,
            key: LINK.key,
            takenHash: "h-cloud-v1",
        })!;
        createDriveStub({
            meta: {
                body: {
                    id: "file-1",
                    name: "東京.yaml",
                    md5Checksum: "md5-2",
                    appProperties: { contentHash: yamlFingerprint(YAML_B), ...cloudOrigin },
                },
            },
            download: YAML_B,
        });

        const res = await sync.sync(YAML_A, TRIP, { force: "remote" });
        res?.commit?.();

        const { tripOrigins } = await import("./trip-origin.svelte");
        expect(tripOrigins.takenHash(TRIP)).toBe("h-cloud-v1");
    });

    it("adopts tripOrigin on pull commit, not before pulling when remote YAML moved ahead", async () => {
        gdrive.saveTripSyncMap({
            [TRIP]: {
                fileId: "file-1",
                remoteMd5: "md5-1",
                localHash: yamlFingerprint(YAML_A),
                remoteHash: yamlFingerprint(YAML_A),
            },
        });
        localStorage.setItem(
            "showmeway_trip_origins",
            JSON.stringify({
                [TRIP]: {
                    receivedAt: "2026-09-04T00:00:00.000Z",
                    updatedAt: "2026-09-04T00:00:00.000Z",
                    id: LINK.id,
                    key: LINK.key,
                    takenHash: "h-v1",
                },
            }),
        );
        await loadSync();
        const { encodeTripOriginProperties } = await import("$lib/infra/storage/trip-origins");
        const newerOrigin = encodeTripOriginProperties({
            receivedAt: "2026-09-04T00:00:00.000Z",
            updatedAt: "2026-09-06T00:00:00.000Z",
            id: LINK.id,
            key: LINK.key,
            takenHash: "h-v2",
        })!;
        createDriveStub({
            meta: {
                body: {
                    id: "file-1",
                    name: "東京.yaml",
                    md5Checksum: "md5-2",
                    appProperties: { contentHash: yamlFingerprint(YAML_B), ...newerOrigin },
                },
            },
            download: YAML_B,
        });

        const res = await sync.sync(YAML_A, TRIP);
        const { tripOrigins } = await import("./trip-origin.svelte");
        // Not committed yet: takenHash stays at h-v1 so this device does not claim v2 before landing it.
        expect(tripOrigins.takenHash(TRIP)).toBe("h-v1");

        res?.commit?.();
        expect(tripOrigins.takenHash(TRIP)).toBe("h-v2");
    });

    it("preserves a pending local untracked tombstone when pulling a Drive copy with an older active origin", async () => {
        gdrive.saveTripSyncMap({
            [TRIP]: {
                fileId: "file-1",
                remoteMd5: "md5-1",
                localHash: yamlFingerprint(YAML_A),
                remoteHash: yamlFingerprint(YAML_A),
            },
        });
        localStorage.setItem(
            "showmeway_trip_origins",
            JSON.stringify({
                [TRIP]: {
                    receivedAt: "2026-09-01T00:00:00.000Z",
                    updatedAt: "2026-09-10T00:00:00.000Z",
                    untracked: true,
                    pendingPush: true,
                },
            }),
        );
        await loadSync();
        const { encodeTripOriginProperties } = await import("$lib/infra/storage/trip-origins");
        const olderActiveOrigin = encodeTripOriginProperties({
            receivedAt: "2026-09-01T00:00:00.000Z",
            updatedAt: "2026-09-02T00:00:00.000Z",
            id: LINK.id,
            key: LINK.key,
            takenHash: "h-v1",
        })!;
        createDriveStub({
            meta: {
                body: {
                    id: "file-1",
                    name: "東京.yaml",
                    md5Checksum: "md5-2",
                    appProperties: { contentHash: yamlFingerprint(YAML_B), ...olderActiveOrigin },
                },
            },
            download: YAML_B,
        });

        const res = await sync.sync(YAML_A, TRIP);
        res?.commit?.();

        const { tripOrigins } = await import("./trip-origin.svelte");
        expect(tripOrigins.isShared(TRIP)).toBe(false);
        expect(tripOrigins.pendingPushIds()).toEqual([TRIP]);
    });

    it("skips flushing a stale pending origin push when Drive already carries a newer origin", async () => {
        gdrive.saveTripSyncMap({
            [TRIP]: {
                fileId: "file-1",
                remoteMd5: "md5-1",
                localHash: yamlFingerprint(YAML_A),
                remoteHash: yamlFingerprint(YAML_A),
            },
        });
        localStorage.setItem(
            "showmeway_trip_origins",
            JSON.stringify({
                [TRIP]: {
                    receivedAt: "2026-09-01T00:00:00.000Z",
                    updatedAt: "2026-09-02T00:00:00.000Z",
                    id: LINK.id,
                    key: LINK.key,
                    takenHash: "h-stale-local",
                    pendingPush: true,
                },
            }),
        );
        await loadSync();
        const { encodeTripOriginProperties } = await import("$lib/infra/storage/trip-origins");
        const newerDriveOrigin = encodeTripOriginProperties({
            receivedAt: "2026-09-01T00:00:00.000Z",
            updatedAt: "2026-09-05T00:00:00.000Z",
            id: LINK.id,
            key: LINK.key,
            takenHash: "h-newer-drive",
        })!;
        const calls = createDriveStub({
            list: [
                {
                    id: "file-1",
                    name: "東京.yaml",
                    modifiedTime: "2026-09-05T00:00:00.000Z",
                    md5Checksum: "md5-1",
                    appProperties: { contentHash: yamlFingerprint(YAML_A), ...newerDriveOrigin },
                },
            ],
        });

        await sync.refreshFiles({ force: true });

        expect(calls.some((c) => c.method === "PATCH")).toBe(false);
        const { tripOrigins } = await import("./trip-origin.svelte");
        expect(tripOrigins.takenHash(TRIP)).toBe("h-newer-drive");
        expect(tripOrigins.pendingPushIds()).toEqual([]);
    });

    it("keeps pendingPush if the local origin changes while pushTripOrigin is in flight", async () => {
        gdrive.saveTripSyncMap({
            [TRIP]: {
                fileId: "file-1",
                remoteMd5: "md5-1",
                localHash: yamlFingerprint(YAML_A),
                remoteHash: yamlFingerprint(YAML_A),
            },
        });
        localStorage.setItem(
            "showmeway_trip_origins",
            JSON.stringify({
                [TRIP]: {
                    receivedAt: "2026-09-01T00:00:00.000Z",
                    updatedAt: "2026-09-02T00:00:00.000Z",
                    id: LINK.id,
                    key: LINK.key,
                    takenHash: "h-v1",
                },
            }),
        );
        await loadSync();
        let releasePatch!: () => void;
        vi.stubGlobal(
            "fetch",
            vi.fn(
                () =>
                    new Promise((resolve) => {
                        releasePatch = () =>
                            resolve({
                                ok: true,
                                status: 200,
                                json: () => Promise.resolve({ id: "file-1" }),
                            });
                    }),
            ),
        );

        const { tripOrigins } = await import("./trip-origin.svelte");
        const inFlight = sync.pushTripOrigin(TRIP);
        await vi.waitFor(() => expect(releasePatch).toBeTypeOf("function"));
        // While PATCH is still in flight, user untracks the trip (writing a newer timestamp).
        tripOrigins.untrack(TRIP);
        releasePatch();
        await inFlight;

        expect(tripOrigins.isShared(TRIP)).toBe(false);
        expect(tripOrigins.pendingPushIds()).toEqual([TRIP]);
    });
});
