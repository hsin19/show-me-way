// Persistent storage and Drive `appProperties` codec for received share links — the
// recipient counterpart of `share-links.ts`.
//
// Each entry remembers which sender link a profile slot came from (`id` + `key`, never an
// `editToken`) and the `sharedYamlFingerprint` last taken or declined from it. When the
// recipient also syncs that trip to their own Google Drive, the same pair rides along in
// `appProperties` (never file content) so their other devices — or an installed iOS PWA —
// keep watching the sender's updates without reopening the original URL. That Drive file
// already holds the trip in plaintext, so storing the pair there tells Google nothing it
// could not already read, and `appProperties` are private to this app.

import { appStorage } from "./app-storage";

export const TRIP_ORIGINS_KEY = "trip_origins";

/** What a slot remembers about the link its trip came from. */
export interface TripOrigin {
    /** ISO date-time the shared trip landed. */
    receivedAt: string;
    /**
     * hop blob id and its AES key. Absent for an inline `#s=` link, which no server holds
     * and which therefore can never be re-read — such a trip is marked, but not watched.
     */
    id?: string;
    key?: string;
    /**
     * `sharedYamlFingerprint` of the version last taken (or declined) from this link. Both
     * questions a check asks are measured against it: the sender moved when the link no
     * longer matches it, and this device made non-personal edits when the local copy does not.
     */
    takenHash?: string;
    /** ISO date-time `takenHash` or link credentials last changed, for cross-device adoption order. */
    updatedAt?: string;
    /** True once the user chose `停止追蹤` on this slot; kept as a tombstone so Drive never re-adopts an older origin. */
    untracked?: boolean;
    /** True when a local origin change (e.g. `保留本機版本` or `停止追蹤`) still needs to be patched onto Drive. */
    pendingPush?: boolean;
}

export type TripOriginMap = Record<string, TripOrigin>;

function isOrigin(value: unknown): value is TripOrigin {
    if (!value || typeof value !== "object") return false;
    const o = value as TripOrigin;
    return (
        typeof o.receivedAt === "string" &&
        (o.id === undefined || typeof o.id === "string") &&
        (o.key === undefined || typeof o.key === "string") &&
        (o.takenHash === undefined || typeof o.takenHash === "string") &&
        (o.updatedAt === undefined || typeof o.updatedAt === "string") &&
        (o.untracked === undefined || typeof o.untracked === "boolean") &&
        (o.pendingPush === undefined || typeof o.pendingPush === "boolean")
    );
}

/** Unreadable or malformed storage yields {}; a malformed entry is dropped, not the map. */
export function loadTripOriginMap(): TripOriginMap {
    try {
        const raw = appStorage.get(TRIP_ORIGINS_KEY);
        if (!raw) return {};
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
        const out: TripOriginMap = {};
        for (const [profileId, value] of Object.entries(parsed as Record<string, unknown>)) {
            if (isOrigin(value)) out[profileId] = value;
        }
        return out;
    } catch {
        return {};
    }
}

export function saveTripOriginMap(map: TripOriginMap): void {
    if (Object.keys(map).length === 0) {
        appStorage.remove(TRIP_ORIGINS_KEY);
        return;
    }
    appStorage.set(TRIP_ORIGINS_KEY, JSON.stringify(map));
}

export const ORIGIN_LINK_PROPERTY = "originLink";
export const ORIGIN_STATE_PROPERTY = "originState";
const INLINE_MARKER = "inline";
const UNTRACKED_MARKER = "untracked";
const DRIVE_PROPERTY_MAX_BYTES = 124;

function fitsDriveProperty(name: string, value: string): boolean {
    return new TextEncoder().encode(name + value).length <= DRIVE_PROPERTY_MAX_BYTES;
}

function toEpoch36(iso: string): string {
    const ms = Date.parse(iso);
    return Number.isNaN(ms) ? "" : Math.floor(ms / 1000).toString(36);
}

function fromEpoch36(value: string | undefined): string | null {
    if (!value) return null;
    const seconds = parseInt(value, 36);
    return Number.isNaN(seconds) ? null : new Date(seconds * 1000).toISOString();
}

/**
 * Encode `origin` into the pair of Drive `appProperties`, or null if it cannot fit Drive's
 * per-property cap or carries malformed characters. Only `id` and `key` travel — never an
 * `editToken`, which a recipient does not hold.
 */
export function encodeTripOriginProperties(
    origin: TripOrigin,
): { originLink: string; originState: string } | null {
    if (origin.untracked) {
        const originState = `${toEpoch36(origin.receivedAt)}.${toEpoch36(origin.updatedAt ?? origin.receivedAt)}.`;
        if (!fitsDriveProperty(ORIGIN_STATE_PROPERTY, originState)) return null;
        return { originLink: UNTRACKED_MARKER, originState };
    }
    const { id, key } = origin;
    const hasShort = !!(id && key);
    if (hasShort && (id.includes(".") || key.includes("."))) return null;
    const originLink = hasShort ? `${id}.${key}` : INLINE_MARKER;
    const takenHash = origin.takenHash && !origin.takenHash.includes(".") ? origin.takenHash : "";
    const originState = `${toEpoch36(origin.receivedAt)}.${toEpoch36(origin.updatedAt ?? origin.receivedAt)}.${takenHash}`;
    if (
        !fitsDriveProperty(ORIGIN_LINK_PROPERTY, originLink) ||
        !fitsDriveProperty(ORIGIN_STATE_PROPERTY, originState)
    )
        return null;
    return { originLink, originState };
}

/** Null unless `originLink` carries a valid short `id.key` pair, the inline marker, or an untracked tombstone. */
export function decodeTripOriginProperties(
    originLink?: string,
    originState?: string,
): TripOrigin | null {
    if (!originLink) return null;
    const [received, updated, takenHash] = (originState ?? "").split(".");
    const receivedAt = fromEpoch36(received) ?? new Date(0).toISOString();
    const updatedAt = fromEpoch36(updated) ?? receivedAt;
    if (originLink === UNTRACKED_MARKER) {
        return { receivedAt, updatedAt, untracked: true };
    }
    let id: string | undefined;
    let key: string | undefined;
    if (originLink !== INLINE_MARKER) {
        const parts = originLink.split(".");
        // Strictly two halves (id and key): reject anything carrying extra segments.
        if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
        [id, key] = parts;
    }
    return {
        receivedAt,
        ...(id && key ? { id, key } : {}),
        ...(takenHash ? { takenHash } : {}),
        updatedAt,
    };
}
