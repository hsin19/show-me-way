export const GDRIVE_USER_STORAGE = "gdrive_user";
const GDRIVE_TOKEN_STORAGE = "gdrive_token";
const GDRIVE_FOLDER_ID_STORAGE = "gdrive_folder_id";
export const GDRIVE_TRIPS_STORAGE = "gdrive_trips";

import { yamlFingerprint } from "$lib/domain/utils";
import { appStorage } from "$lib/infra/storage/app-storage";
import { tripStartDateFromYaml } from "$lib/infra/storage/profiles";
import {
    decodeShareLinkProperties,
    encodeShareLinkProperties,
    SHARE_LINK_PROPERTY,
    SHARE_LINK_TIMES_PROPERTY,
    type ShareLinkRecord,
} from "$lib/infra/storage/share-links";
import {
    readCachedJson,
    removeCachedKeys,
    writeCachedJson,
} from "$lib/infra/storage/storage-cache";
import {
    decodeTripOriginProperties,
    encodeTripOriginProperties,
    ORIGIN_LINK_PROPERTY,
    ORIGIN_STATE_PROPERTY,
    type TripOrigin,
} from "$lib/infra/storage/trip-origins";

export const GDRIVE_FOLDER_NAME = "ShowMeWay";
const FOLDER_MIME_TYPE = "application/vnd.google-apps.folder";
/** What this app labels a trip with. Versions already installed list only this label, so it stays although RFC 9512 prefers application/yaml. */
const TRIP_MIME_TYPE = "text/yaml";
/**
 * Every label a trip may carry once another tool has written it: RFC 9512's application/yaml
 * and the three aliases it records as in use. Exact matches, because Drive documents
 * `contains` as prefix matching for names and not at all for mimeType.
 */
const TRIP_MIME_TYPES = [TRIP_MIME_TYPE, "application/yaml", "text/x-yaml", "application/x-yaml"];
/** Checked explicitly after consent; the userinfo scopes fail loudly in `connect()` instead. */
const GDRIVE_SCOPE_DRIVE_FILE = "https://www.googleapis.com/auth/drive.file";

const GDRIVE_OAUTH_SCOPES = [
    GDRIVE_SCOPE_DRIVE_FILE,
    "https://www.googleapis.com/auth/userinfo.email",
    "https://www.googleapis.com/auth/userinfo.profile",
].join(" ");

export interface GoogleUser {
    email: string;
    name: string;
    picture?: string;
}

export interface CloudTripFile {
    id: string;
    name: string;
    modifiedTime: string;
    size?: number;
    /** The trip's own `trip.id`, carried in `appProperties` so any device can recognise it. */
    tripId?: string;
    startDate?: string;
    md5Checksum?: string;
    /**
     * `yamlFingerprint` of the content this app last wrote, carried in `appProperties`.
     * Unlike `md5Checksum` it is a claim rather than a measurement — an edit made outside
     * this app leaves it stale — so `decideSyncAction` only trusts it where md5 cannot
     * contradict it. What it buys is the one question md5 cannot answer: whether the
     * remote copy is byte-identical to the local one, without downloading it.
     */
    contentHash?: string;
    /**
     * The share link this trip's sender-side record holds, carried in `appProperties` so
     * every device of the owner's updates one link instead of minting its own. Absent for
     * a trip that has never been shared, and for one shared from a device that has not
     * uploaded since.
     */
    shareLink?: ShareLinkRecord;
    /**
     * The upstream share link this trip arrived from (recipient side, never an `editToken`),
     * carried in the recipient's own Drive `appProperties` so their other devices keep
     * checking the sender for updates.
     */
    tripOrigin?: TripOrigin;
}

/**
 * What both sides looked like at this trip's last successful sync — one record per trip,
 * so a binding can never exist without the checksums that make it safe to write through.
 */
export interface TripSyncRecord {
    fileId: string;
    /** Drive's md5 for that agreed copy. Absent until a sync records one. */
    remoteMd5?: string;
    /** `yamlFingerprint` of the local YAML at that same moment. */
    localHash?: string;
    /**
     * `yamlFingerprint` of the remote copy at that same moment. Equal to `localHash` by
     * construction — an agreement is only ever recorded from bytes both sides hold — and
     * kept separately anyway so a remote-side comparison never has to assume that.
     */
    remoteHash?: string;
    /**
     * A rebind bound this file to a trip whose contents differ from it, and the user has
     * not picked a side yet. Persisted rather than held as UI state because the record it
     * sits on is persisted: it has no `localHash`, which on its own decides `push`, and a
     * conflict that lives only in memory stops holding the trip the moment the app
     * reloads. `decideSyncAction` reads it, so nothing can push past it by accident.
     */
    diverged?: boolean;
}

export type TripSyncMap = Record<string, TripSyncRecord>;

function isValidGoogleUser(value: unknown): value is GoogleUser {
    return (
        !!value &&
        typeof value === "object" &&
        typeof (value as GoogleUser).email === "string" &&
        typeof (value as GoogleUser).name === "string"
    );
}

export function loadGdriveUser(): GoogleUser | null {
    return readCachedJson(GDRIVE_USER_STORAGE, isValidGoogleUser);
}

export function saveGdriveUser(user: GoogleUser): void {
    writeCachedJson(GDRIVE_USER_STORAGE, user);
}

export function clearGdriveUser(): void {
    removeCachedKeys([GDRIVE_USER_STORAGE]);
}

function loadGdriveFolderId(): string | null {
    try {
        return appStorage.get(GDRIVE_FOLDER_ID_STORAGE);
    } catch {
        return null;
    }
}

function saveGdriveFolderId(folderId: string): void {
    try {
        appStorage.set(GDRIVE_FOLDER_ID_STORAGE, folderId);
    } catch (e) {
        console.warn("Failed to save Google Drive Folder ID", e);
    }
}

export function loadTripSyncMap(): TripSyncMap {
    try {
        const raw = appStorage.get(GDRIVE_TRIPS_STORAGE);
        if (!raw) return {};
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
        const out: TripSyncMap = {};
        for (const [tripId, value] of Object.entries(parsed as Record<string, unknown>)) {
            // A record without a fileId names no Drive file, so it can only mislead.
            if (
                value &&
                typeof value === "object" &&
                typeof (value as TripSyncRecord).fileId === "string"
            ) {
                out[tripId] = value as TripSyncRecord;
            }
        }
        return out;
    } catch {
        return {};
    }
}

export function saveTripSyncMap(map: TripSyncMap): void {
    try {
        appStorage.set(GDRIVE_TRIPS_STORAGE, JSON.stringify(map));
    } catch (e) {
        console.warn("Failed to save Google Drive sync state", e);
    }
}

/**
 * Throws on a non-ok Drive response, dropping the cached token when Google rejected it.
 *
 * 401 only, deliberately: a Drive 403 is usually `rateLimitExceeded`, and clearing a
 * perfectly good token for that would trade a retryable error for a consent popup. A
 * 403 from a missing scope is caught at connect time instead.
 */
function assertDriveOk(res: Response, message: string): void {
    if (res.ok) return;
    if (res.status === 401) clearCachedAccessToken();
    throw new Error(`${message} (${res.status})`);
}

interface CachedTokenData {
    token: string;
    expiresAt: number;
}

export function getCachedAccessToken(): string | null {
    try {
        const raw = appStorage.get(GDRIVE_TOKEN_STORAGE);
        if (!raw) return null;
        const data: unknown = JSON.parse(raw);
        if (
            data &&
            typeof data === "object" &&
            "token" in data &&
            "expiresAt" in data &&
            typeof (data as CachedTokenData).token === "string" &&
            typeof (data as CachedTokenData).expiresAt === "number"
        ) {
            const cached = data as CachedTokenData;
            // 60-second buffer before actual token expiration
            if (Date.now() < cached.expiresAt - 60000) {
                return cached.token;
            }
        }
        return null;
    } catch {
        return null;
    }
}

export function setCachedAccessToken(token: string, expiresInSeconds: number): void {
    try {
        const data: CachedTokenData = {
            token,
            expiresAt: Date.now() + expiresInSeconds * 1000,
        };
        appStorage.set(GDRIVE_TOKEN_STORAGE, JSON.stringify(data));
    } catch (e) {
        console.warn("Failed to cache Google Drive Token", e);
    }
}

export function clearCachedAccessToken(): void {
    try {
        appStorage.remove(GDRIVE_TOKEN_STORAGE);
    } catch (e) {
        console.warn("Failed to clear Google Drive Token", e);
    }
}

const GIS_SCRIPT_SRC = "https://accounts.google.com/gsi/client";

// One shared attempt per page, rather than re-querying the DOM for an existing tag.
// `load`/`error` do not replay, so listeners attached to a <script> that already failed
// never fire — and since that dead tag stayed in the head, the next call found it and
// returned a promise that could never settle, latching every caller's loading flag on.
let gisLoadPromise: Promise<void> | null = null;

/** Whether GIS is in, which a sign-in popup needs before the tap that opens it (see `loadGoogleSignIn`). */
export function isGoogleSignInLoaded(): boolean {
    return (
        typeof window !== "undefined" &&
        typeof (window as unknown as { google?: { accounts?: { oauth2?: unknown } } }).google
            ?.accounts?.oauth2 !== "undefined"
    );
}

/**
 * Loads the Google Identity Services SDK, ahead of the tap that signs in — never on it.
 * A popup opens only while the tap's user activation lasts, and a download spends it:
 * the popup was then blocked (`popup_failed_to_open`). Rejects (rather than hanging)
 * when offline.
 */
export function loadGoogleSignIn(): Promise<void> {
    if (typeof window === "undefined" || isGoogleSignInLoaded()) return Promise.resolve();
    if (gisLoadPromise) return gisLoadPromise;

    const attempt = new Promise<void>((resolve, reject) => {
        const script = document.createElement("script");
        script.src = GIS_SCRIPT_SRC;
        script.async = true;
        script.defer = true;
        script.onload = () => resolve();
        script.onerror = () => {
            script.remove();
            reject(new Error("無法載入 Google 登入模組，請檢查網路連線"));
        };
        document.head.appendChild(script);
    });
    // A failure must not poison later calls: forget it so a retry once the network is
    // back injects the script again instead of replaying the rejection forever.
    attempt.catch(() => {
        if (gisLoadPromise === attempt) gisLoadPromise = null;
    });
    gisLoadPromise = attempt;
    return attempt;
}

interface TokenResponse {
    access_token?: string;
    expires_in?: number;
    scope?: string;
    error?: string;
    error_description?: string;
}

/**
 * The prompts this app asks GIS for.
 *
 * `"none"` is deliberately absent. It reads like a silent refresh and is not one: the
 * token model supports only the dialog UX, so GIS still calls `window.open` — measured,
 * one open and zero iframes — and the user sees the same flash. Worse, it then failed
 * with `Popup window closed` and returned no token, so it costs the flash and buys
 * nothing. Anything that must not open a window has to stop at the cached token.
 */
export type GoogleAuthPrompt = "" | "consent" | "select_account";

/** The prompts whose whole purpose is to re-ask, so a cached token would defeat them. */
const CACHE_BYPASSING_PROMPTS: GoogleAuthPrompt[] = ["consent", "select_account"];

/** Whether `requestGoogleAccessToken` with this prompt opens a popup rather than answering from the cache. */
export function signInNeedsPopup(prompt: GoogleAuthPrompt): boolean {
    return CACHE_BYPASSING_PROMPTS.includes(prompt) || !getCachedAccessToken();
}

/**
 * How long a `popup_closed` waits for the token before it counts. GIS polls the popup's
 * `closed` every 500 ms and leaves the request open when it reports it, so a popup that
 * posts its token and closes itself can be seen closed before the message is handled —
 * on an iOS home-screen app, which resumes with both queued, this happens in practice.
 * The token still arrives, after the error, and rejecting at once showed `連線失敗` over a
 * sign-in that had succeeded.
 */
const POPUP_CLOSED_GRACE_MS = 2000;

/** Request OAuth access token using Google Identity Services */
export async function requestGoogleAccessToken(
    clientId: string,
    prompt: GoogleAuthPrompt = "",
): Promise<{ token: string; expiresIn: number }> {
    const cached = getCachedAccessToken();
    if (cached && !CACHE_BYPASSING_PROMPTS.includes(prompt)) {
        return { token: cached, expiresIn: 3600 };
    }

    const google = (
        window as unknown as {
            google?: {
                accounts?: {
                    oauth2?: {
                        initTokenClient: (config: {
                            client_id: string;
                            scope: string;
                            prompt?: string;
                            callback: (resp: TokenResponse) => void;
                            error_callback?: (err: unknown) => void;
                        }) => { requestAccessToken: (opts?: { prompt?: string }) => void };
                    };
                };
            };
        }
    ).google;

    // Not loaded here: from this point to the popup has to stay inside the caller's tap.
    const oauth2 = google?.accounts?.oauth2;
    if (!oauth2) {
        throw new Error("Google 登入模組尚未載入");
    }

    return new Promise((resolve, reject) => {
        try {
            const client = oauth2.initTokenClient({
                client_id: clientId,
                scope: GDRIVE_OAUTH_SCOPES,
                prompt,
                callback: (resp: TokenResponse) => {
                    if (resp.error) {
                        reject(
                            new Error(`Google 登入失敗: ${resp.error_description || resp.error}`),
                        );
                        return;
                    }
                    if (!resp.access_token) {
                        reject(new Error("Google 登入未回傳有效 Token"));
                        return;
                    }
                    // Granular consent lets the user approve sign-in and still decline
                    // the Drive checkbox. Without this the token caches for an hour and
                    // the UI reports `已連線` while every Drive call comes back 403.
                    if (resp.scope && !resp.scope.split(" ").includes(GDRIVE_SCOPE_DRIVE_FILE)) {
                        reject(
                            new Error("未取得 Google 雲端硬碟權限，請在授權畫面允許存取雲端硬碟"),
                        );
                        return;
                    }
                    const expiresIn = resp.expires_in ?? 3599;
                    setCachedAccessToken(resp.access_token, expiresIn);
                    resolve({ token: resp.access_token, expiresIn });
                },
                error_callback: (err: unknown) => {
                    const error = new Error(`Google 登入發生錯誤: ${String(err)}`);
                    if ((err as { type?: unknown } | null)?.type === "popup_closed") {
                        setTimeout(() => reject(error), POPUP_CLOSED_GRACE_MS);
                        return;
                    }
                    reject(error);
                },
            });

            client.requestAccessToken({ prompt });
        } catch (e) {
            reject(e instanceof Error ? e : new Error(String(e)));
        }
    });
}

/** Fetch user profile info using the access token */
export async function fetchGoogleUserInfo(token: string): Promise<GoogleUser> {
    const res = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
        headers: { Authorization: `Bearer ${token}` },
    });
    assertDriveOk(res, "無法取得 Google 使用者資訊");
    const data = (await res.json()) as { email?: string; name?: string; picture?: string };
    if (!data.email) {
        throw new Error("取得 Google 帳號失敗：未包含 Email 資訊");
    }
    return {
        email: data.email,
        name: data.name || data.email.split("@")[0] || data.email,
        picture: data.picture,
    };
}

/** Find or create the dedicated ShowMeWay folder in Google Drive */
export async function findOrCreateAppFolder(token: string): Promise<string> {
    const cachedFolderId = loadGdriveFolderId();
    if (cachedFolderId) {
        // Verify it exists
        try {
            const checkRes = await fetch(
                `https://www.googleapis.com/drive/v3/files/${cachedFolderId}?fields=id,trashed`,
                {
                    headers: { Authorization: `Bearer ${token}` },
                },
            );
            if (checkRes.ok) {
                const folderData = (await checkRes.json()) as { id?: string; trashed?: boolean };
                if (folderData.id && !folderData.trashed) {
                    return folderData.id;
                }
            }
        } catch {
            // Re-search below
        }
    }

    // Query folder
    const query = `name = '${GDRIVE_FOLDER_NAME}' and mimeType = '${FOLDER_MIME_TYPE}' and trashed = false`;
    const searchRes = await fetch(
        `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(query)}&fields=files(id,name)&spaces=drive`,
        { headers: { Authorization: `Bearer ${token}` } },
    );

    // A failed search must not fall through to the create below: a transient 5xx or
    // rateLimitExceeded would mint a second ShowMeWay folder and cache its id, and every
    // trip created from then on would land in a tree beside the user's existing ones.
    assertDriveOk(searchRes, "無法搜尋 Google Drive 資料夾");

    const searchData = (await searchRes.json()) as { files?: { id: string }[] };
    const found = Array.isArray(searchData.files) ? searchData.files[0] : undefined;
    if (found) {
        saveGdriveFolderId(found.id);
        return found.id;
    }

    // Create folder
    const createRes = await fetch("https://www.googleapis.com/drive/v3/files", {
        method: "POST",
        headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            name: GDRIVE_FOLDER_NAME,
            mimeType: FOLDER_MIME_TYPE,
        }),
    });

    assertDriveOk(createRes, `無法在 Google Drive 建立 ${GDRIVE_FOLDER_NAME} 資料夾`);

    const created = (await createRes.json()) as { id: string };
    saveGdriveFolderId(created.id);
    return created.id;
}

interface RawDriveFile {
    id?: string;
    name?: string;
    modifiedTime?: string;
    size?: string;
    md5Checksum?: string;
    trashed?: boolean;
    appProperties?: {
        showmewayTripId?: string;
        startDate?: string;
        contentHash?: string;
        shareLink?: string;
        shareLinkAt?: string;
        originLink?: string;
        originState?: string;
    };
}

/** Fetch metadata of a single Google Drive file */
export async function fetchCloudTripMeta(
    token: string,
    fileId: string,
): Promise<CloudTripFile | null> {
    const url = `https://www.googleapis.com/drive/v3/files/${fileId}?fields=id,name,modifiedTime,size,md5Checksum,trashed,appProperties`;
    const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
    });
    // 404 is the "remote copy is gone" signal `planCloudSync` re-creates the file from.
    if (res.status === 404) return null;
    assertDriveOk(res, "無法讀取雲端檔案資訊");
    const f = (await res.json()) as RawDriveFile;
    if (!f.id || !f.name) return null;
    // A binned file still answers files.get with 200, but listCloudTrips filters it out
    // and Drive accepts writes to it — so reporting it as live would keep syncing a trip
    // into the user's trash, invisibly.
    if (f.trashed) return null;
    return {
        id: f.id,
        name: f.name.replace(/\.ya?ml$/i, ""),
        modifiedTime: f.modifiedTime || new Date().toISOString(),
        size: f.size ? parseInt(f.size, 10) : undefined,
        tripId: f.appProperties?.showmewayTripId,
        startDate: f.appProperties?.startDate,
        md5Checksum: f.md5Checksum,
        contentHash: f.appProperties?.contentHash,
        shareLink:
            decodeShareLinkProperties(f.appProperties?.shareLink, f.appProperties?.shareLinkAt) ??
            undefined,
        tripOrigin:
            decodeTripOriginProperties(f.appProperties?.originLink, f.appProperties?.originState) ??
            undefined,
    };
}

/*
 * Each trip has a folder of its own under ShowMeWay holding its YAML and its attachments.
 * The app names it `YYYYMM 行程名` when it creates it and never again, so a name the user
 * gives it in Drive stays; it is found by the `showmewayTripId` it carries, never by name.
 * Two devices creating one at once can leave a twin: everything inside is addressed by
 * file id, so a twin costs tidiness rather than data, and the oldest is the one every
 * device picks.
 */

/**
 * Every trip: the YAML in each trip folder. One sitting anywhere else — written before
 * trips had folders — is not read, which is also why `uploadAttachment` refuses a YAML file.
 */
export async function listCloudTrips(token: string): Promise<CloudTripFile[]> {
    const rootId = await findOrCreateAppFolder(token);
    const foldersQuery = `${queryLiteral(rootId)} in parents and mimeType = '${FOLDER_MIME_TYPE}' and trashed = false`;
    const foldersRes = await fetch(
        `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(foldersQuery)}&fields=files(id)&pageSize=1000`,
        {
            headers: { Authorization: `Bearer ${token}` },
        },
    );
    assertDriveOk(foldersRes, "無法讀取 Google Drive 行程列表");
    const folders = ((await foldersRes.json()) as { files?: { id: string }[] }).files ?? [];
    if (folders.length === 0) return [];

    const mimeTypes = TRIP_MIME_TYPES.map((type) => `mimeType = '${type}'`).join(" or ");
    const query = `(${folders.map((folder) => `${queryLiteral(folder.id)} in parents`).join(" or ")}) and (${mimeTypes}) and trashed = false`;
    const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(query)}&fields=files(id,name,modifiedTime,size,md5Checksum,appProperties)&orderBy=modifiedTime+desc&pageSize=1000`;

    const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
    });

    assertDriveOk(res, "無法讀取 Google Drive 行程列表");

    const data = (await res.json()) as { files?: RawDriveFile[] };
    if (!Array.isArray(data.files)) return [];

    return data.files
        .filter(
            (f): f is RawDriveFile & { id: string; name: string; modifiedTime: string } =>
                typeof f.id === "string" &&
                typeof f.name === "string" &&
                typeof f.modifiedTime === "string",
        )
        .map((f) => ({
            id: f.id,
            name: f.name.replace(/\.ya?ml$/i, ""),
            modifiedTime: f.modifiedTime,
            size: f.size ? parseInt(f.size, 10) : undefined,
            tripId: f.appProperties?.showmewayTripId,
            startDate: f.appProperties?.startDate,
            md5Checksum: f.md5Checksum,
            contentHash: f.appProperties?.contentHash,
            shareLink:
                decodeShareLinkProperties(
                    f.appProperties?.shareLink,
                    f.appProperties?.shareLinkAt,
                ) ?? undefined,
            tripOrigin:
                decodeTripOriginProperties(
                    f.appProperties?.originLink,
                    f.appProperties?.originState,
                ) ?? undefined,
        }));
}

function tripFolderName(tripName: string, startDate: string | null): string {
    const name = tripName.trim() || "未命名行程";
    return startDate ? `${startDate.slice(0, 4)}${startDate.slice(5, 7)} ${name}` : name;
}

/** A Drive query string literal; trip ids come from YAML other people wrote. */
function queryLiteral(value: string): string {
    return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

async function tripFolderFor(token: string, tripId: string, name: string): Promise<string> {
    const query = `mimeType = '${FOLDER_MIME_TYPE}' and trashed = false and appProperties has { key='showmewayTripId' and value=${queryLiteral(tripId)} }`;
    const searchRes = await fetch(
        `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(query)}&fields=files(id)&orderBy=createdTime`,
        {
            headers: { Authorization: `Bearer ${token}` },
        },
    );
    assertDriveOk(searchRes, "無法搜尋行程的雲端資料夾");
    const found = ((await searchRes.json()) as { files?: { id: string }[] }).files?.[0];
    if (found) return found.id;

    const res = await fetch("https://www.googleapis.com/drive/v3/files", {
        method: "POST",
        headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            name,
            mimeType: FOLDER_MIME_TYPE,
            parents: [await findOrCreateAppFolder(token)],
            appProperties: { showmewayTripId: tripId },
        }),
    });
    assertDriveOk(res, "無法建立行程的雲端資料夾");
    const created = (await res.json()) as { id: string };
    return created.id;
}

/** The two properties as Drive wants them: the pair, or a pair of nulls that clears it. */
function shareLinkProperties(record: ShareLinkRecord | null): Record<string, string | null> {
    const encoded = record && encodeShareLinkProperties(record);
    return {
        [SHARE_LINK_PROPERTY]: encoded?.shareLink ?? null,
        [SHARE_LINK_TIMES_PROPERTY]: encoded?.shareLinkAt ?? null,
    };
}

function tripOriginProperties(origin: TripOrigin | null): Record<string, string | null> {
    const encoded = origin && encodeTripOriginProperties(origin);
    return {
        [ORIGIN_LINK_PROPERTY]: encoded?.originLink ?? null,
        [ORIGIN_STATE_PROPERTY]: encoded?.originState ?? null,
    };
}

function buildMultipartBody(
    boundary: string,
    metadata: Record<string, unknown>,
    content: string,
): string {
    return [
        `--${boundary}`,
        "Content-Type: application/json; charset=UTF-8",
        "",
        JSON.stringify(metadata),
        `--${boundary}`,
        "Content-Type: text/yaml; charset=UTF-8",
        "",
        content,
        `--${boundary}--`,
    ].join("\r\n");
}

/**
 * Upload a new trip into its own folder, or update an existing one in place.
 *
 * Pure API client: it writes no local sync state. The caller owns the file-map binding
 * and the md5 merge base, because only the caller knows whether the copy it just sent
 * is the one the user is looking at.
 */
export async function uploadOrUpdateCloudTrip(
    token: string,
    tripName: string,
    yamlContent: string,
    options: {
        fileId?: string;
        tripId?: string;
        shareLink?: ShareLinkRecord | null;
        tripOrigin?: TripOrigin | null;
    } = {},
): Promise<CloudTripFile> {
    const boundary = `-------ShowMeWayBoundary${Date.now()}`;
    const fileName = `${tripName.trim() || "未命名行程"}.yaml`;
    const startDate = tripStartDateFromYaml(yamlContent);

    const contentHash = yamlFingerprint(yamlContent);
    const appProperties: Record<string, string | null> = {
        updatedAt: new Date().toISOString(),
        // Rides in the same multipart request as the bytes it describes, so this app can
        // never publish a hash that disagrees with the content it just wrote. Anything
        // that writes the file without going through here leaves it stale on purpose —
        // that mismatch against Drive's md5 is what tells decideSyncAction not to trust it.
        contentHash,
    };
    if (options.tripId) {
        appProperties.showmewayTripId = options.tripId;
    }
    if (startDate) {
        appProperties.startDate = startDate;
    }
    // `undefined` leaves whatever the file already carries — Drive merges appProperties,
    // and a device that has not learned this trip's link yet must not erase it for the one
    // that minted it. Only an explicit null (a revoke) clears it.
    if (options.shareLink !== undefined) {
        Object.assign(appProperties, shareLinkProperties(options.shareLink));
    }
    if (options.tripOrigin !== undefined) {
        Object.assign(appProperties, tripOriginProperties(options.tripOrigin));
    }

    let method: string;
    let url: string;
    let metadata: Record<string, unknown>;
    let errorMessage: string;

    if (options.fileId) {
        method = "PATCH";
        url = `https://www.googleapis.com/upload/drive/v3/files/${options.fileId}?uploadType=multipart&fields=id,name,modifiedTime,size,md5Checksum,appProperties`;
        metadata = { name: fileName, appProperties };
        errorMessage = "無法更新 Google Drive 行程檔案";
    } else {
        const parentFolderId = options.tripId
            ? await tripFolderFor(token, options.tripId, tripFolderName(tripName, startDate))
            : await findOrCreateAppFolder(token);
        method = "POST";
        url =
            "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,modifiedTime,size,md5Checksum,appProperties";
        metadata = {
            name: fileName,
            parents: [parentFolderId],
            mimeType: TRIP_MIME_TYPE,
            appProperties,
        };
        errorMessage = "無法上傳行程至 Google Drive";
    }

    const body = buildMultipartBody(boundary, metadata, yamlContent);
    const res = await fetch(url, {
        method,
        headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": `multipart/related; boundary=${boundary}`,
        },
        body,
    });

    assertDriveOk(res, errorMessage);

    const data = (await res.json()) as RawDriveFile;
    if (!data.id) throw new Error(`${errorMessage}：沒有拿到檔案 ID`);
    return {
        id: data.id,
        name: (data.name || fileName).replace(/\.ya?ml$/i, ""),
        modifiedTime: data.modifiedTime || new Date().toISOString(),
        tripId: options.tripId,
        startDate: startDate ?? undefined,
        md5Checksum: data.md5Checksum,
        contentHash,
    };
}

/**
 * Uploads `content` into the trip's folder as `YYMMDD 名稱.ext`, `date` being the day it
 * belongs to, and reports what the YAML keeps of it. `label` defaults to the source file's
 * name without its extension. Resumable rather than multipart, which Drive caps at 5 MB —
 * less than a photographed ticket can be.
 */
export async function uploadAttachment(
    token: string,
    trip: { id: string; name: string; start: string },
    attachment: { date: string; sourceName: string; content: Blob; label?: string },
): Promise<{ fileId: string; label: string; fileName: string }> {
    const extension = /\.[^./]+$/.exec(attachment.sourceName)?.[0] ?? "";
    if (/^\.ya?ml$/i.test(extension)) throw new Error("YAML 檔不能當附件：雲端會把它當成一份行程");
    const label =
        attachment.label?.trim() ||
        attachment.sourceName.slice(0, attachment.sourceName.length - extension.length);
    const fileName = `${attachment.date.slice(2).replaceAll("-", "")} ${label}${extension}`;
    const folderId = await tripFolderFor(token, trip.id, tripFolderName(trip.name, trip.start));

    const session = await fetch(
        "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable",
        {
            method: "POST",
            headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json; charset=UTF-8",
                ...(attachment.content.type
                    ? { "X-Upload-Content-Type": attachment.content.type }
                    : {}),
            },
            body: JSON.stringify({ name: fileName, parents: [folderId] }),
        },
    );
    assertDriveOk(session, "無法上傳附件到 Google Drive");
    const location = session.headers.get("Location");
    if (!location) throw new Error("無法上傳附件到 Google Drive：沒有拿到上傳位址");
    const res = await fetch(location, { method: "PUT", body: attachment.content });
    assertDriveOk(res, "無法上傳附件到 Google Drive");
    const data = (await res.json()) as { id?: string };
    if (!data.id) throw new Error("無法上傳附件到 Google Drive：沒有拿到檔案 ID");
    return { fileId: data.id, label, fileName };
}

async function patchAppProperties(
    token: string,
    fileId: string,
    appProperties: Record<string, string | null>,
    errorLabel: string,
): Promise<void> {
    const res = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}`, {
        method: "PATCH",
        headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({ appProperties }),
    });
    assertDriveOk(res, errorLabel);
}

/**
 * Writes just this trip's share-link properties onto its Drive file — minting or revoking
 * a link changes nothing in the YAML, so it must not cost an upload of the whole trip (or
 * disturb the content hash the sync decision is read from).
 */
export async function updateCloudShareLink(
    token: string,
    fileId: string,
    record: ShareLinkRecord | null,
): Promise<void> {
    await patchAppProperties(token, fileId, shareLinkProperties(record), "無法更新雲端的分享連結");
}

/**
 * Writes or clears the upstream share-link origin on the recipient's own Drive file without
 * touching the YAML — used when settling an offer without changing content, or untracking.
 */
export async function updateCloudTripOrigin(
    token: string,
    fileId: string,
    origin: TripOrigin | null,
): Promise<void> {
    await patchAppProperties(token, fileId, tripOriginProperties(origin), "無法更新雲端的分享來源");
}

/**
 * Clears the share-link properties on `fileId` while they still name `linkId`, for a link hop
 * answered 404/410 or 401 (`gone` / `unauthorized`) — never for any other answer or none,
 * since the properties are how the owner's other devices find a link that may well still
 * work. Left in place, every device reading the file would adopt a link nothing can update
 * or revoke.
 * Another device may already have put a replacement there, which the id check leaves alone.
 * Reports whether it cleared.
 */
export async function clearDeadShareLink(
    token: string,
    fileId: string,
    linkId: string,
): Promise<boolean> {
    const current = await fetchCloudTripMeta(token, fileId);
    if (current?.shareLink?.id !== linkId) return false;
    await updateCloudShareLink(token, fileId, null);
    return true;
}

/** Download YAML content from a Google Drive file */
export async function downloadCloudTripYaml(token: string, fileId: string): Promise<string> {
    const res = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`, {
        headers: { Authorization: `Bearer ${token}` },
    });

    assertDriveOk(res, "無法下載 Google Drive 檔案");

    return await res.text();
}

/**
 * A Drive copy together with its metadata, for adopting a file nothing is bound to yet. The
 * metadata may be older than the bytes, never newer.
 */
export async function fetchCloudTrip(
    token: string,
    fileId: string,
): Promise<{ yaml: string; remoteFile: CloudTripFile | null }> {
    // Metadata first, not in parallel: a write landing in between then pairs new bytes with
    // an older md5, which at worst raises a pull or a conflict nobody needed. The other way
    // round pairs old bytes with the new md5, and the record would call that write taken.
    const remoteFile = await fetchCloudTripMeta(token, fileId);
    const yaml = await downloadCloudTripYaml(token, fileId);
    return { yaml, remoteFile };
}

/**
 * Moves a file — a trip, or an attachment — to Drive's trash rather than deleting it, so a
 * mistaken delete stays recoverable for the 30 days Drive keeps it, version history
 * included. A trip's folder stays: it may hold files the user put there, which
 * `drive.file` cannot even see.
 */
export async function trashDriveFile(token: string, fileId: string): Promise<void> {
    const res = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}`, {
        method: "PATCH",
        headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({ trashed: true }),
    });

    // 404 means someone already removed it, which is the outcome the caller wanted.
    if (res.status !== 404) assertDriveOk(res, "無法刪除 Google Drive 檔案");
}
