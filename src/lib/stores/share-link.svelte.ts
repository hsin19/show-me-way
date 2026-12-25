// Publishing a trip's share link: mint it the first time, replace the ciphertext behind
// the same id every time after. This sits between the pure sealing in domain/share-crypto,
// the hop client and the per-trip record in infra/storage/share-links because the
// decision — update, recreate, fall back, or refuse — needs all three at once, and
// TripStore is already the orchestration seam most likely to be stretched.

import { buildShareUrl, buildShortShareUrl } from "$lib/domain/share";
import {
    isEncryptedShareSupported,
    resealShareToken,
    sealShareToken,
} from "$lib/domain/share-crypto";
import { yamlFingerprint } from "$lib/domain/utils";
import {
    createHopBlob,
    deleteHopBlob,
    PERSISTENT_LINK_TTL_SECONDS,
    updateHopBlob,
} from "$lib/infra/http/hop";
import {
    loadShareLinkMap,
    saveShareLinkMap,
    type ShareLinkMap,
    type ShareLinkRecord,
} from "$lib/infra/storage/share-links";

type PublishOutcome =
    /** First link for this trip. */
    | { kind: "created"; url: string }
    /** Same id and key as before; whoever holds the old link now gets this version. */
    | { kind: "updated"; url: string }
    /** The old link had expired or been revoked, so a new one was minted — the old QR is dead. */
    | { kind: "recreated"; url: string }
    /**
     * No crypto, or hop unreachable with nothing to update: the inline `#s=` link, which
     * reaches no server. `deadLinkId` names a link hop refused on the way here when no
     * replacement could be minted — the trip's Drive file still offers it to other devices.
     */
    | { kind: "inline"; url: string; deadLinkId?: string }
    /**
     * A link exists but hop could not be reached to update it. Nothing was minted: a
     * fresh link here would fork the audience across two ids, and the inline fallback
     * would hand the user a different URL than the one they already sent around.
     */
    | { kind: "unreachable" };

type RevokeOutcome = "revoked" | "unreachable";

function isoOrNull(epochMs: number | null): string | null {
    return epochMs === null ? null : new Date(epochMs).toISOString();
}

class ShareLinkStore {
    // Loaded at construction like the Drive bindings are; the loader swallows a blocked
    // localStorage, so import stays safe under vitest.
    links = $state<ShareLinkMap>(loadShareLinkMap());

    /** The persistent link this profile slot already has, or null. */
    forTrip(profileId: string): ShareLinkRecord | null {
        return this.links[profileId] ?? null;
    }

    /**
     * Take the link a trip's Drive file carries as this slot's own, so the link a user
     * minted on one device is updated from the next instead of forking into a second id.
     * While the secrets match it only moves forward — a newer `updatedAt`, a `publishedHash`
     * it lacked, a `localBasisHash` the local copy has caught up to — so a listing that
     * brings nothing new never rewrites storage.
     *
     * Never reaches hop, and never clears — a file written by a device that did not know
     * about the link carries no properties, and that is not a revoke. Never goes back either:
     * a different link minted no later than this slot's own is one this device has already
     * replaced, still on the file only because the push that would have said so was skipped.
     */
    adopt(profileId: string, record: ShareLinkRecord, currentLocalSharedHash?: string) {
        const existing = this.forTrip(profileId);
        if (
            existing?.id === record.id &&
            existing.key === record.key &&
            existing.editToken === record.editToken
        ) {
            const incomingNewer = Date.parse(record.updatedAt) > Date.parse(existing.updatedAt);
            const nextPublishedHash = incomingNewer
                ? (record.publishedHash ?? existing.publishedHash)
                : (existing.publishedHash ?? record.publishedHash);
            // Advance `localBasisHash` when local matches the previous link version before the
            // remote moved ahead (or already matches the current link), so subsequent cycles
            // after pulling from Drive never mistake our older synced copy for a local edit.
            let nextBasis = existing.localBasisHash;
            if (nextBasis === undefined) {
                nextBasis = currentLocalSharedHash ?? nextPublishedHash;
            } else if (
                currentLocalSharedHash !== undefined &&
                ((incomingNewer &&
                    existing.publishedHash !== undefined &&
                    currentLocalSharedHash === existing.publishedHash) ||
                    (nextPublishedHash !== undefined &&
                        currentLocalSharedHash === nextPublishedHash))
            ) {
                nextBasis = currentLocalSharedHash;
            }
            const updatesHash = existing.publishedHash !== nextPublishedHash;
            const updatesBasis = existing.localBasisHash !== nextBasis;
            if (!incomingNewer && !updatesHash && !updatesBasis) return;
            try {
                this.remember(profileId, {
                    ...existing,
                    updatedAt: incomingNewer ? record.updatedAt : existing.updatedAt,
                    expiresAt: incomingNewer
                        ? (record.expiresAt ?? existing.expiresAt)
                        : (existing.expiresAt ?? record.expiresAt),
                    publishedHash: nextPublishedHash,
                    localBasisHash: nextBasis,
                });
            } catch (err) {
                console.error("Failed to adopt the cloud share link:", err);
            }
            return;
        }
        if (
            existing &&
            existing.id !== record.id &&
            Date.parse(record.createdAt) <= Date.parse(existing.createdAt)
        )
            return;
        try {
            const basis = currentLocalSharedHash ?? record.publishedHash;
            this.remember(profileId, { ...record, ...(basis ? { localBasisHash: basis } : {}) });
        } catch (err) {
            // Adoption rides along with a sync; a refused write costs this device the
            // shared link, not the trip that was being synced.
            console.error("Failed to adopt the cloud share link:", err);
        }
    }

    /** Record `localBasisHash` if not yet set (e.g. legacy record from before `localBasisHash` existed). */
    ensureLocalBasis(profileId: string, sharedHash: string) {
        const existing = this.forTrip(profileId);
        if (!existing || existing.localBasisHash !== undefined) return;
        try {
            this.remember(profileId, { ...existing, localBasisHash: sharedHash });
        } catch {
            // Best effort.
        }
    }

    private remember(profileId: string, record: ShareLinkRecord | null) {
        const next = { ...this.links };
        if (record) next[profileId] = record;
        else delete next[profileId];
        this.links = next;
        saveShareLinkMap(next);
    }

    /**
     * Publish `yaml` under this trip's link, minting one if it has none. See
     * `PublishOutcome` for what each result means for the URL the user already holds.
     */
    async publish(profileId: string, yaml: string): Promise<PublishOutcome> {
        if (!isEncryptedShareSupported()) return { kind: "inline", url: await buildShareUrl(yaml) };

        const publishedHash = yamlFingerprint(yaml);
        const existing = this.forTrip(profileId);
        let recreated = false;
        let deadLinkId: string | undefined;
        if (existing) {
            const payload = await resealShareToken(yaml, existing.key);
            const updated = await updateHopBlob(
                existing.id,
                existing.editToken,
                payload,
                PERSISTENT_LINK_TTL_SECONDS,
            );
            if (updated.ok) {
                const url = buildShortShareUrl(existing.id, existing.key);
                if (url) {
                    this.remember(profileId, {
                        ...existing,
                        updatedAt: new Date().toISOString(),
                        expiresAt: isoOrNull(updated.expiresAt),
                        publishedHash,
                        localBasisHash: publishedHash,
                    });
                    return { kind: "updated", url };
                }
            } else if (updated.reason === "network") {
                return { kind: "unreachable" };
            } else {
                deadLinkId = existing.id;
            }
            // gone / unauthorized: that id will never take our updates again. Forget it and
            // mint a new one — telling the user, since their printed QR just died.
            this.remember(profileId, null);
            recreated = true;
        }

        const sealed = await sealShareToken(yaml);
        const created = await createHopBlob(sealed.payload, PERSISTENT_LINK_TTL_SECONDS);
        const url = created.ok ? buildShortShareUrl(created.id, sealed.key) : null;
        if (!created.ok || !url)
            return {
                kind: "inline",
                url: await buildShareUrl(yaml),
                ...(deadLinkId ? { deadLinkId } : {}),
            };

        const now = new Date().toISOString();
        // A link without an editToken can be minted but never updated: hop always returns
        // one, so an empty string means a hop this build does not understand. Do not
        // remember it — the next tap would find a record it cannot use and recreate anyway.
        if (created.editToken) {
            this.remember(profileId, {
                id: created.id,
                key: sealed.key,
                editToken: created.editToken,
                createdAt: now,
                updatedAt: now,
                expiresAt: isoOrNull(created.expiresAt),
                publishedHash,
                localBasisHash: publishedHash,
            });
        }
        return { kind: recreated ? "recreated" : "created", url };
    }

    /**
     * Delete the ciphertext behind this trip's link and forget the link. An already-gone
     * blob counts as revoked; a token hop rejects does too, since we could never use it
     * anyway. Only an unreachable hop keeps the record, so a retry stays possible.
     */
    async revoke(profileId: string): Promise<RevokeOutcome> {
        const existing = this.forTrip(profileId);
        if (!existing) return "revoked";
        const res = await deleteHopBlob(existing.id, existing.editToken);
        if (!res.ok && res.reason === "network") return "unreachable";
        this.remember(profileId, null);
        return "revoked";
    }

    /** Drop the record without touching hop — for a slot whose trip is gone, deleted or reset; the blob is left to expire. */
    forget(profileId: string) {
        if (this.forTrip(profileId)) this.remember(profileId, null);
    }
}

export const shareLinks = new ShareLinkStore();
