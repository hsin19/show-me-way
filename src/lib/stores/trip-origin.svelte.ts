// Reactive state for which trips on this device arrived from someone else's share link
// (`upstream` remote), backed by `infra/storage/trip-origins.ts`.
//
// A slot is marked when a link's trip lands in a slot of its own, keeping the link's own
// identity, or when its Drive file carries an origin another of the user's devices recorded.
// Reopening a persistent link for a trip this device already holds is taking an update to
// your own trip rather than being handed someone else's, and a copy that had to be
// re-identified to sit beside it (`placeTrip`'s `copy`) deliberately forked away from the link.
// 停止追蹤 leaves a tombstone rather than nothing, because an empty slot is exactly what Drive
// adoption fills in.
//
// A rune rather than a plain module read, because an import or Drive adoption lands while
// 行程管理 is already on screen and the badge / remote card have to update without a remount.

import { sharedYamlFingerprint } from "$lib/domain/trip-progress";
import {
    loadTripOriginMap,
    saveTripOriginMap,
    TRIP_ORIGINS_KEY,
    type TripOrigin,
    type TripOriginMap,
} from "$lib/infra/storage/trip-origins";
import { shareLinks } from "./share-link.svelte";

export { TRIP_ORIGINS_KEY, type TripOrigin };

export function originStamp(origin: TripOrigin): number {
    const ms = Date.parse(origin.updatedAt ?? origin.receivedAt);
    return Number.isNaN(ms) ? 0 : ms;
}

function withoutPendingPush(origin: TripOrigin): TripOrigin {
    if (!origin.pendingPush) return origin;
    const copy = { ...origin };
    delete copy.pendingPush;
    return copy;
}

class TripOriginStore {
    // Read at construction like the share links are; the loader swallows a blocked
    // localStorage, so import stays safe under vitest.
    private origins = $state<TripOriginMap>(loadTripOriginMap());

    /** The active upstream share record for this slot (null when untracked or absent). */
    forTrip(profileId: string): TripOrigin | null {
        const origin = this.origins[profileId];
        return origin && !origin.untracked ? origin : null;
    }

    /** Raw record including untracked tombstones and pendingPush flags, for Drive sync. */
    rawForTrip(profileId: string): TripOrigin | null {
        return this.origins[profileId] ?? null;
    }

    /** Whether the trip in this slot is actively tracking someone else's share link. */
    isShared(profileId: string): boolean {
        return this.forTrip(profileId) !== null;
    }

    /** The link to re-read for updates, or null for a slot that has none to re-read. */
    linkFor(profileId: string): { id: string; key: string } | null {
        const origin = this.forTrip(profileId);
        return origin?.id && origin.key ? { id: origin.id, key: origin.key } : null;
    }

    /** The shared-content fingerprint last taken from this slot's link, or null. */
    takenHash(profileId: string): string | null {
        return this.forTrip(profileId)?.takenHash ?? null;
    }

    /** Slots whose local origin state (e.g. 保留本機版本, 停止追蹤) still needs a Drive metadata patch. */
    pendingPushIds(): string[] {
        return Object.entries(this.origins)
            .filter(([, origin]) => origin.pendingPush === true)
            .map(([profileId]) => profileId);
    }

    /** Mark a slot's local origin state as needing a Drive metadata push. */
    markPendingPush(profileId: string): void {
        const origin = this.origins[profileId];
        if (!origin || origin.pendingPush) return;
        this.write({ ...this.origins, [profileId]: { ...origin, pendingPush: true } });
    }

    /** Whether `linkId` belongs to this slot's own published share link (self-origin guard). */
    isOwnLink(profileId: string, linkId: string | undefined, extraOwnShareId?: string): boolean {
        if (!linkId) return false;
        const localOwnId = shareLinks.forTrip(profileId)?.id;
        return linkId === localOwnId || (!!extraOwnShareId && linkId === extraOwnShareId);
    }

    /** Clear the pendingPush flag only if the local origin is still the exact revision pushed. */
    markSynced(profileId: string, expectedUpdatedAt: string | undefined): void {
        const origin = this.origins[profileId];
        if (!origin?.pendingPush) return;
        if (origin.updatedAt !== expectedUpdatedAt) return;
        this.write({ ...this.origins, [profileId]: withoutPendingPush(origin) });
    }

    /**
     * Record that this slot's trip arrived from `link`, holding `yaml`'s shared content as
     * what was taken. Personal progress (`checked` / `status`) is stripped before hashing so
     * ticking checklists locally never reads as a divergence from the sender.
     */
    markShared(profileId: string, link: { id: string; key: string } | null, yaml: string): void {
        if (this.isOwnLink(profileId, link?.id)) return;
        const now = new Date().toISOString();
        this.write({
            ...this.origins,
            [profileId]: {
                receivedAt: now,
                updatedAt: now,
                ...(link ?? {}),
                takenHash: sharedYamlFingerprint(yaml),
            },
        });
    }

    /**
     * Record `yaml`'s shared content as the version this slot has now taken (or declined)
     * from its link. A no-op for a slot that is not actively tracking a link. `link`, when
     * given, replaces the one being watched: a reopened link may be one the sender recreated
     * under a new id.
     */
    recordTaken(profileId: string, yaml: string, link?: { id: string; key: string }): void {
        this.recordTakenHash(profileId, sharedYamlFingerprint(yaml), link);
    }

    /** Like `recordTaken`, when the caller already computed the shared-content fingerprint. */
    recordTakenHash(
        profileId: string,
        takenHash: string,
        link?: { id: string; key: string },
        options?: { pendingPush?: boolean },
    ): void {
        if (this.isOwnLink(profileId, link?.id)) {
            this.forget(profileId);
            return;
        }
        const origin = this.forTrip(profileId);
        if (!origin) return;
        if (this.isOwnLink(profileId, origin.id)) {
            this.forget(profileId);
            return;
        }
        this.write({
            ...this.origins,
            [profileId]: {
                ...origin,
                ...(link ?? {}),
                takenHash,
                updatedAt: new Date().toISOString(),
                ...(options?.pendingPush ? { pendingPush: true } : {}),
            },
        });
    }

    /**
     * Stop watching the upstream link while keeping a tombstone so Drive listings cannot
     * re-adopt an older origin onto this slot. Returns whether there was an active origin.
     */
    untrack(profileId: string): boolean {
        const origin = this.forTrip(profileId);
        if (!origin) return false;
        this.write({
            ...this.origins,
            [profileId]: {
                receivedAt: origin.receivedAt,
                updatedAt: new Date().toISOString(),
                untracked: true,
                pendingPush: true,
            },
        });
        return true;
    }

    /**
     * Adopt an upstream origin carried on the recipient's own Drive file so another device
     * (or an installed iOS PWA) keeps watching the sender's link. Respects local untracked
     * tombstones and pending local pushes unless Drive already carries a strictly newer revision.
     */
    adopt(profileId: string, incoming: TripOrigin, extraOwnShareId?: string): void {
        if (this.isOwnLink(profileId, incoming.id, extraOwnShareId)) return;
        const existing = this.origins[profileId];
        if (!existing) {
            this.write({ ...this.origins, [profileId]: withoutPendingPush(incoming) });
            return;
        }
        const incomingNewer = originStamp(incoming) > originStamp(existing);
        if (existing.pendingPush && !incomingNewer) return;
        if (existing.untracked) {
            // Only a newer active origin revives an untracked slot; a newer remote tombstone
            // satisfies our pending push.
            if (!incomingNewer) return;
            if (!incoming.untracked || existing.pendingPush) {
                this.write({ ...this.origins, [profileId]: withoutPendingPush(incoming) });
            }
            return;
        }
        if (incoming.untracked) {
            if (!incomingNewer) return;
            this.write({
                ...this.origins,
                [profileId]: {
                    receivedAt: existing.receivedAt,
                    updatedAt: incoming.updatedAt ?? incoming.receivedAt,
                    untracked: true,
                },
            });
            return;
        }
        const sameLink = existing.id === incoming.id && existing.key === incoming.key;
        const sameHash = existing.takenHash === incoming.takenHash;
        if (sameLink && sameHash && !existing.pendingPush) return;
        const fillsLink = !(existing.id && existing.key) && !!(incoming.id && incoming.key);
        const fillsHash = !existing.takenHash && !!incoming.takenHash;
        if (!incomingNewer && !fillsLink && !fillsHash) return;
        this.write({
            ...this.origins,
            [profileId]: {
                receivedAt: existing.receivedAt,
                updatedAt: incomingNewer
                    ? (incoming.updatedAt ?? incoming.receivedAt)
                    : (existing.updatedAt ?? existing.receivedAt),
                ...(incoming.id && incoming.key
                    ? { id: incoming.id, key: incoming.key }
                    : existing.id && existing.key
                      ? { id: existing.id, key: existing.key }
                      : {}),
                takenHash: incomingNewer
                    ? (incoming.takenHash ?? existing.takenHash)
                    : (existing.takenHash ?? incoming.takenHash),
            },
        });
    }

    /**
     * Reconcile the slot's origin after a Drive pull overwrote local YAML, so an active slot's
     * `takenHash` describes the YAML that actually landed rather than a discarded local choice.
     * Leaves the slot untouched when Drive carried no origin, and preserves a local untracked
     * tombstone unless Drive carries a strictly newer active origin and no untrack push is pending.
     */
    replaceFromRemote(
        profileId: string,
        remoteOrigin: TripOrigin | undefined,
        extraOwnShareId?: string,
    ): void {
        if (!remoteOrigin || this.isOwnLink(profileId, remoteOrigin.id, extraOwnShareId)) return;
        const existing = this.origins[profileId];
        if (existing?.untracked) {
            if (remoteOrigin.untracked) {
                if (originStamp(remoteOrigin) >= originStamp(existing)) {
                    this.write({ ...this.origins, [profileId]: withoutPendingPush(remoteOrigin) });
                }
                return;
            }
            if (existing.pendingPush || originStamp(remoteOrigin) <= originStamp(existing)) return;
        }
        this.write({ ...this.origins, [profileId]: withoutPendingPush(remoteOrigin) });
    }

    /** For a slot that is being deleted or reset — drops the entry (including any tombstone). */
    forget(profileId: string): void {
        if (!(profileId in this.origins)) return;
        const next = { ...this.origins };
        delete next[profileId];
        this.write(next);
    }

    // Losing this costs the badge and the update check, not the trip, so a refused write is
    // reported and swallowed rather than failing the import that was landing.
    private write(next: TripOriginMap): void {
        this.origins = next;
        try {
            saveTripOriginMap(next);
        } catch (err) {
            console.error("Failed to record trip origin:", err);
        }
    }
}

export const tripOrigins = new TripOriginStore();
