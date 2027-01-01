// The active trip and everything that replaces it wholesale. Despite the name this is
// mostly orchestration: profile switching, share-link landing, cloud pulls, backup
// restore, AI edits. Trip bytes reach storage only through `services/save-trip.ts`, so
// storage holds nothing but the canonical form; a whole document is either an arriving
// trip handed to `placeTrip`, which picks its slot by `trip.id`, or the slot's own trip
// replaced in place through `replaceActiveTrip` — backed up, kept on the slot's id — and UI
// only mirrors the returned outcome.

import {
    clearShareHash,
    isShareSupported,
    parseShareLink,
    readShareLinkFromHash,
    type ShareLink,
    ShareLinkError,
} from "$lib/domain/share";
import { buildDayReport } from "$lib/domain/timeline";
import {
    asSameTrip,
    carryRuntimeIds,
    createRuntimeId,
    type DayItinerary,
    genTripId,
    serializeToYaml,
    type TripData,
    validateYaml,
} from "$lib/domain/trip";
import {
    carryPersonalProgress,
    serializeSharedYaml,
    sharedYamlFingerprint,
} from "$lib/domain/trip-progress";
import { getTodayIsoString, insertAtClamped, yamlFingerprint } from "$lib/domain/utils";
import { fetchDefaultYamlText, fetchItinerary } from "$lib/infra/http/itinerary-loader";
import { resolveShareLink } from "$lib/infra/http/share-link";
import { appStorage } from "$lib/infra/storage/app-storage";
import {
    deleteProfile,
    ensureActiveProfileId,
    getActiveProfileId,
    isActiveProfile,
    listProfiles,
    type ProfileInfo,
    switchToProfile,
    tripNameFromYaml,
} from "$lib/infra/storage/profiles";
import { backupCurrentYaml, getYamlBackup, USER_YAML_KEY } from "$lib/infra/storage/yaml-storage";
import { type Placement, type PlaceQuestion, placeTrip } from "$lib/services/place-trip";
import { addTrip, writeActiveTrip, type Written } from "$lib/services/save-trip";
import { SvelteMap } from "svelte/reactivity";
import { gdriveSync, type SyncOptions } from "./gdrive.svelte";
import { settingsDraft } from "./settings-draft.svelte";
import { shareLinks } from "./share-link.svelte";
import {
    clearToastByKey,
    copyToClipboard,
    shareOrCopyToClipboard,
    showErrorToast,
    showToast,
} from "./toast.svelte";
import { tripOrigins } from "./trip-origin.svelte";
import { weatherStore } from "./weather.svelte";

/** Say the upload happened, on both the clipboard and the share-sheet path — the privacy policy promises the user is told when data leaves the device. */
const UPLOADED_NOTE = "行程已加密上傳，連結一年內有效";

// How long editing has to stay quiet before the publish prompt goes up. A trip page is a
// burst of checklist taps, so asking per edit would only teach the user to dismiss it;
// long enough to collapse the burst, short enough that the answer still feels like it
// belongs to what was just typed.
const PUBLISH_PROMPT_QUIET_MS = 12_000;
// One prompt at a time: a later edit restates the same offer rather than stacking.
const PUBLISH_PROMPT_KEY = "publish-pending";
// The inbound half, kept separate so the two notices replace themselves and not each other.
const CLOUD_UPDATE_PROMPT_KEY = "cloud-update";
const SHARED_UPDATE_PROMPT_KEY = "shared-update";
// The local date the expired-login notice last showed. Kept in storage, not memory: an
// installed iOS PWA often comes back from Maps as a cold start, and a snooze held in memory
// asked again on every one of them. A calendar day rather than a span, so it is the first
// open of each travel day that asks, in whatever time zone the phone is in.
const RECONNECT_PROMPT_SHOWN_KEY = "reconnect_prompt_shown";
// Re-reading a received link means downloading and decrypting the whole trip — hop exposes
// no cheap "has this changed" — so it is worth one check per visit, not one per tab switch.
const SHARED_CHECK_TTL_MS = 10 * 60_000;

/** What became of YAML handed to the active slot. */
export type LandOutcome =
    /** Written and reloaded; `yaml` is exactly what storage now holds. */
    | { kind: "landed"; yaml: string }
    /** Failed validation, so nothing was written. `yaml` is what to put in front of the user to fix. */
    | { kind: "invalid"; yaml: string; error: string }
    /** Nothing was written — the user declined, the trip switched underneath, or storage refused — and whatever needed saying was toasted. */
    | { kind: "aborted" };

/** A newer version of a received trip, waiting on the user. What `行程管理`'s strip renders. */
export interface SharedUpdate {
    profileId: string;
    /** The canonical YAML the link now carries — already validated and matched to this trip's id. */
    yaml: string;
    /** `sharedYamlFingerprint` of `yaml`, recorded as `takenHash` once taken or declined. */
    sharedHash: string;
    tripName: string;
}

/** The words a share link puts to `placeTrip`'s questions. */
function askAboutLink(question: PlaceQuestion): boolean {
    switch (question.kind) {
        case "replace":
            return confirm(
                `「${question.name}」你已經有這趟行程了。要用連結裡的版本覆蓋原本那份嗎？（可以復原）`,
            );
        case "copy":
            return confirm("那要另外匯入成一份副本嗎？原本那份會保留。");
        case "add":
            return confirm("偵測到分享的行程，要匯入為新行程嗎？（目前行程會保留，可隨時切回）");
    }
}

/**
 * The editor's words. Its save button already answers the one question it would otherwise
 * ask — replacing the trip on screen — so only a trip other than that one gets asked about.
 */
function askAboutEditorYaml(question: PlaceQuestion): boolean {
    switch (question.kind) {
        case "replace":
            return (
                question.active ||
                confirm(
                    `「${question.name}」是這台裝置上已存的另一趟行程。要用編輯器裡的內容覆蓋那份嗎？（可以復原）`,
                )
            );
        case "copy":
            return confirm("那要另存成一份副本嗎？原本那份會保留。");
        case "add":
            return confirm(
                "這份 YAML 和目前的行程不是同一趟（trip.id 不同或沒有），要另存成新行程嗎？目前行程會保留，可隨時切回。要改的是目前這趟的話，請保留它原本的 trip.id。",
            );
    }
}

/**
 * A Drive file's words. `確定載入` has already agreed to add it; only replacing a copy this
 * device holds is left to ask — a file the `雲端行程` list offers is one nothing here is bound
 * to, so a trip it matches is bound to another file and may carry edits that file lacks.
 */
function askAboutCloudFile(question: PlaceQuestion): boolean {
    switch (question.kind) {
        case "replace":
            return confirm(
                `「${question.name}」你已經有這趟行程了。要用雲端的這份覆蓋原本那份嗎？（可以復原）`,
            );
        case "copy":
            return confirm("那要另外載入成一份副本嗎？原本那份會保留。");
        case "add":
            return true;
    }
}

function reconnectPromptShownToday(): boolean {
    try {
        return appStorage.get(RECONNECT_PROMPT_SHOWN_KEY) === getTodayIsoString();
    } catch {
        return false;
    }
}

function stampReconnectPrompt(day: string | null): void {
    try {
        if (day === null) appStorage.remove(RECONNECT_PROMPT_SHOWN_KEY);
        else appStorage.set(RECONNECT_PROMPT_SHOWN_KEY, day);
    } catch {
        // Only costs the once-a-day limit; the notice itself still works.
    }
}

/** A placement, or storage refused a write — no trip lost, though the active slot may have moved, so reload either way. */
type PlaceOutcome = Placement | { kind: "failed" };

export class TripStore {
    private shown = $state<TripData | null>(null);
    isLoading = $state(true);
    loadError = $state<string | null>(null);
    profiles = $state<ProfileInfo[]>([]);
    /** Drives the loading copy: a scanned QR spends this time on the app's first screen. */
    sharedLinkLoading = $state(false);
    /** True while a share link is being built — a hop round trip, so the buttons disable on it. */
    isSharing = $state(false);
    /** True while the user manually asked to check a received share link for updates. */
    checkingSharedUpdate = $state(false);

    private publishTimer: ReturnType<typeof setTimeout> | null = null;
    /**
     * In-memory fallback baseline for legacy `ShareLinkRecord`s written before `publishedHash`
     * was persisted: once a link is published or adopted with `publishedHash`, staleness is
     * measured from storage instead and survives reloads and cross-device pulls.
     */
    private linkBaselines = new SvelteMap<string, string>();
    /**
     * The update a received share link is offering, once a background check has fetched and
     * decrypted it. Null whenever there is nothing to decide.
     */
    sharedUpdate = $state<SharedUpdate | null>(null);
    /**
     * Whether taking `sharedUpdate` would overwrite something done on this device: itinerary
     * content edited since the version last taken from the link, or a draft still in the YAML
     * editor. Read live, because the offer stands for as long as the user leaves it and an edit
     * made meanwhile turns `更新` into a choice.
     */
    sharedUpdateConflicts = $derived.by(() => {
        if (!this.sharedUpdate || !this.data) return false;
        return (
            settingsDraft.yaml !== null ||
            sharedYamlFingerprint(serializeToYaml(this.data)) !==
                tripOrigins.takenHash(this.sharedUpdate.profileId)
        );
    });
    private lastSharedCheckAt = 0;
    /** Set by dismissing the prompt, cleared by the next foreground or explicit save. */
    private publishPromptDeclined = false;

    /** The trip on screen. Putting another trip or version here drops the YAML editor's draft: it was written against the one replaced, and saving it would quietly undo the change. */
    get data(): TripData | null {
        return this.shown;
    }

    set data(next: TripData | null) {
        this.shown = next;
        settingsDraft.yaml = null;
    }

    prepDone = $derived(
        this.data ? [...this.data.todo, ...this.data.packing].filter((i) => i.checked).length : 0,
    );
    prepTotal = $derived(this.data ? this.data.todo.length + this.data.packing.length : 0);

    /**
     * Remove `id` from a `_id`-keyed list, persist, and offer an undo toast that
     * reinserts it — reading the list fresh via `getList` both times.
     */
    private deleteWithUndo<T extends { _id?: string }>(
        getList: () => T[] | null,
        setList: (next: T[]) => void,
        id: string,
        toastMessage: (removed: T) => string,
    ) {
        const list = getList();
        if (!list) return;
        const index = list.findIndex((i) => i._id === id);
        const target = list[index];
        if (!target) return;
        const removed = { ...target };
        setList(list.filter((i) => i._id !== id));
        this.persist();
        const profileIdAtDelete = ensureActiveProfileId();
        showToast({
            message: toastMessage(removed),
            actionLabel: "復原",
            onAction: () => {
                if (!isActiveProfile(profileIdAtDelete)) {
                    showErrorToast("行程已切換，無法復原");
                    return;
                }
                const current = getList();
                if (!current) return;
                setList(insertAtClamped(current, index, removed));
                this.persist();
            },
        });
    }

    async load(): Promise<void> {
        this.isLoading = true;
        this.loadError = null;
        try {
            const data = await fetchItinerary();
            this.data = data;
            ensureActiveProfileId();
            this.profiles = listProfiles();
            weatherStore.loadTrip(data.days, data.trip.city);

            const profileId = ensureActiveProfileId();
            if (!this.linkBaselines.has(profileId)) this.linkCarriesStored(profileId);
            const stored = this.storedYaml();
            if (stored !== null)
                shareLinks.ensureLocalBasis(profileId, sharedYamlFingerprint(stored));
        } catch (err) {
            console.error("Failed to load trip data:", err);
            // Drop the previous trip too: with it still here, the tools tab keeps rendering it and the
            // next `persist()` would write it over whatever slot just failed to load, with no backup taken.
            this.data = null;
            this.loadError = "無法載入或解析行程資料。請開啟設定確認 YAML 語法。";
        } finally {
            this.isLoading = false;
        }
    }

    persist(): boolean {
        if (!this.data) return false;
        try {
            this.notePendingPublish(writeActiveTrip(this.data, { backup: false }).profileId);
            return true;
        } catch (err) {
            console.error("Failed to persist trip data:", err);
            showErrorToast("儲存失敗，請稍後再試");
            return false;
        }
    }

    async maybeImportSharedItinerary(): Promise<void> {
        const link = readShareLinkFromHash();
        if (!link) return;

        let yaml: string;
        try {
            this.sharedLinkLoading = link.kind === "short";
            yaml = await resolveShareLink(link);
        } catch (err) {
            if (err instanceof ShareLinkError && err.retryable) {
                // The address bar holds the only copy of the decryption key on this
                // device, so a retryable failure must leave the hash alone. Clearing
                // it here would destroy the link the user just scanned.
                showErrorToast(err.message);
                return;
            }
            console.error("Failed to read shared itinerary:", err);
            showErrorToast(
                err instanceof ShareLinkError ? err.message : "分享連結內容無效，已略過",
            );
            clearShareHash();
            return;
        } finally {
            this.sharedLinkLoading = false;
        }

        const outcome = this.landSharedTrip(yaml, link);
        // Nothing stored the trip, so the address bar still holds the only copy of the key.
        if (outcome.kind === "failed") return;
        if (outcome.kind === "invalid") showErrorToast("分享連結內容無效，已略過");
        clearShareHash();
    }

    toggleChecklistItem(list: "todo" | "packing", id: string) {
        if (!this.data) return;
        const item = this.data[list].find((i) => i._id === id);
        if (!item) return;
        item.checked = !item.checked;
        this.persist();
    }

    addChecklistItem(list: "todo" | "packing", text: string) {
        if (!this.data) return;
        this.data[list].push({
            _id: createRuntimeId(list === "todo" ? "todo" : "pack"),
            text,
            checked: false,
        });
        this.persist();
    }

    deleteChecklistItem(list: "todo" | "packing", id: string) {
        this.deleteWithUndo(
            () => this.data?.[list] ?? null,
            (next) => {
                if (this.data) this.data[list] = next;
            },
            id,
            (removed) => {
                const text = removed.text ?? "";
                const label = text.length > 10 ? `${text.slice(0, 10)}…` : text;
                return `已刪除「${label}」`;
            },
        );
    }

    setEventStatus(id: string, nextStatus: "done" | "skipped" | undefined) {
        if (!this.data) return;
        for (const day of this.data.days) {
            const event = day.timeline.find((e) => e._id === id);
            if (!event) continue;
            if (nextStatus === undefined) delete event.status;
            else event.status = nextStatus;
            this.persist();
            return;
        }
    }

    /**
     * Save `draft`, edit mode's copy of the whole trip, and offer to undo it. The trip goes
     * back through `validateYaml` rather than being patched in place as a check-in is, so
     * what derives from it (the countdown's departure) follows; every `_id` survives unless
     * entries were added or removed. Null once it landed or when it changes nothing,
     * otherwise the zh-TW reason it did not.
     */
    saveEditedTrip(draft: TripData): string | null {
        if (!this.data) return "行程還沒載入完成";
        let edited: TripData;
        try {
            edited = carryRuntimeIds(draft, validateYaml(serializeToYaml(draft)));
        } catch (err) {
            return err instanceof Error ? err.message : "修改後的行程無效";
        }
        // The trip on screen, not storage: undo returns to what the user was looking at,
        // which is ahead of storage after a refused write and absent from it on first launch.
        const before = serializeToYaml(this.data);
        if (serializeToYaml(edited) === before) return null;
        const profileId = this.commitEdit(edited);
        if (!profileId) return "儲存失敗，請稍後再試";

        showToast({
            message: "已儲存修改",
            actionLabel: "復原",
            onAction: () => {
                if (!isActiveProfile(profileId)) {
                    showErrorToast("行程已切換，無法復原");
                    return;
                }
                if (this.commitEdit(validateYaml(before))) showToast("已復原");
                else showErrorToast("儲存失敗，請稍後再試");
            },
        });
        return null;
    }

    /** Write `data` over the active slot as a per-field edit — no backup — and show it. The slot's id, or null when storage refused. */
    private commitEdit(data: TripData): string | null {
        let written: Written;
        try {
            written = writeActiveTrip(data, { backup: false });
        } catch (err) {
            console.error("Failed to persist trip data:", err);
            return null;
        }
        this.data = data;
        this.notePendingPublish(written.profileId);
        return written.profileId;
    }

    /**
     * Land the trip the AI's edits produced (`applyItineraryEdits`, run on the trip as it
     * stood). Assigns `this.data` in place rather than through `load()`, whose loading screen
     * would replace the AI tab under the user. Also a path that regenerates every `_id`
     * without remounting, as `saveEditedTrip` can, so anything keyed by `_id` goes stale in place.
     */
    applyAiEdit(yaml: string): boolean {
        let parsed: TripData;
        try {
            parsed = validateYaml(yaml);
        } catch (err) {
            console.error("Failed to apply AI edit:", err);
            showErrorToast("AI 的修改內容無效，已略過");
            return false;
        }
        const previousYaml = this.storedYaml();
        const written = this.replaceActiveTrip(parsed);
        if (!written) return false;
        const profileIdAtEdit = written.profileId;
        this.data = parsed;
        this.notePendingPublish(profileIdAtEdit);
        weatherStore.loadTrip(parsed.days, parsed.trip.city);
        if (previousYaml) {
            showToast({
                message: "已套用 AI 修改的行程",
                actionLabel: "復原",
                onAction: () => {
                    if (!isActiveProfile(profileIdAtEdit)) {
                        showErrorToast("行程已切換，無法復原");
                        return;
                    }
                    let restored: TripData;
                    try {
                        restored = validateYaml(previousYaml);
                    } catch (err) {
                        console.error("Failed to undo AI edit:", err);
                        showErrorToast("復原失敗，可到行程管理還原備份");
                        return;
                    }
                    if (!this.replaceActiveTrip(restored)) return;
                    this.data = restored;
                    this.notePendingPublish(profileIdAtEdit);
                    weatherStore.loadTrip(restored.days, restored.trip.city);
                    showToast("已復原為套用前的行程");
                },
            });
        } else {
            showToast("已套用 AI 修改的行程");
        }
        return true;
    }

    async shareCurrentTrip() {
        if (!this.data || this.isSharing) return;
        if (!isShareSupported()) {
            showErrorToast("此瀏覽器不支援連結壓縮，無法產生分享連結");
            return;
        }
        this.isSharing = true;
        try {
            // Strip personal checklist ticks and check-ins so recipients start clean and the
            // sender's packing progress never leaks or marks the link stale.
            const yaml = serializeSharedYaml(this.data);
            // Keyed by profile slot, like the Drive binding: a second tap must update the
            // link this trip already has rather than mint one the printed QR does not know.
            const profileId = ensureActiveProfileId();
            const outcome = await shareLinks.publish(profileId, yaml);
            if (outcome.kind === "unreachable") {
                showErrorToast("目前無法更新分享連結，請檢查網路後再試一次（原本的連結仍然有效）");
                return;
            }
            // Onto the Drive file's metadata, so this trip's other devices update the same
            // link instead of minting a second one. Never for the inline fallback, which
            // mints no record and would therefore clear a link another device does hold.
            // Metadata only: the key and editToken must never ride along to a recipient. An
            // inline fallback that followed a link hop refused does take that one off.
            if (outcome.kind !== "inline") void gdriveSync.pushShareLink(profileId);
            else if (outcome.deadLinkId)
                void gdriveSync.dropDeadShareLink(profileId, outcome.deadLinkId);
            this.linkBaselines.set(profileId, yamlFingerprint(yaml));
            const copyMsg =
                outcome.kind === "inline"
                    ? "分享連結已複製！這條網址含完整行程且較長，請直接傳送，不要貼到線上縮網址服務"
                    : outcome.kind === "updated"
                      ? `分享連結已更新並複製！${UPLOADED_NOTE}，原本的連結與 QR code 會顯示新版本`
                      : outcome.kind === "recreated"
                        ? `原本的分享連結已失效，已建立新連結並複製！${UPLOADED_NOTE}`
                        : `分享連結已複製！${UPLOADED_NOTE}，要做成 QR code 請用離線工具（別貼到線上產生器），之後再按一次就會更新同一條連結`;
            await shareOrCopyToClipboard(
                { url: outcome.url },
                outcome.url,
                copyMsg,
                outcome.kind === "inline" ? undefined : UPLOADED_NOTE,
            );
        } catch (err) {
            console.error("Failed to build share link:", err);
            showErrorToast("無法產生分享連結，請稍後再試");
        } finally {
            this.isSharing = false;
        }
    }

    /** Delete the ciphertext behind this trip's share link so it stops resolving, then forget it. */
    async revokeShareLink() {
        if (this.isSharing) return;
        this.isSharing = true;
        try {
            const profileId = ensureActiveProfileId();
            const outcome = await shareLinks.revoke(profileId);
            // Clears the Drive properties too, so the other devices stop offering a link
            // hop has already dropped.
            if (outcome === "revoked") void gdriveSync.pushShareLink(profileId);
            if (outcome === "revoked") showToast("已撤銷分享連結，原本的連結與 QR code 不再有效");
            else showErrorToast("目前無法連上短連結服務，請檢查網路後再試一次");
        } finally {
            this.isSharing = false;
        }
    }

    /**
     * Note that the active trip changed and, once editing has been quiet for
     * PUBLISH_PROMPT_QUIET_MS, ask whether to send it where it is already published. Cheap
     * to call from every write path — the prompt decides for itself whether this trip is
     * published anywhere at all.
     *
     * This is what replaced the automatic-upload setting: the same debounced round trip,
     * with the decision handed back to the user instead of taken on their behalf.
     */
    private notePendingPublish(profileId: string, { explicit = false } = {}) {
        // A deliberate save is fresh intent, so it outranks a dismissal that was about the
        // edits before it.
        if (explicit) this.publishPromptDeclined = false;
        if (this.publishTimer !== null) clearTimeout(this.publishTimer);
        this.publishTimer = setTimeout(() => {
            this.publishTimer = null;
            this.promptToPublish();
        }, PUBLISH_PROMPT_QUIET_MS);
    }

    /**
     * The bytes this device holds for the active trip — what a push uploads, and therefore
     * the only string a comparison against a sync record may use. Usually equal to
     * `serializeToYaml(this.data)`, since storage holds nothing else, but not after a write
     * storage refused: the trip on screen is then ahead of what any record describes.
     */
    private storedYaml(): string | null {
        try {
            return appStorage.get(USER_YAML_KEY);
        } catch {
            return null;
        }
    }

    private cancelPublishPrompt() {
        if (this.publishTimer !== null) clearTimeout(this.publishTimer);
        this.publishTimer = null;
        clearToastByKey(PUBLISH_PROMPT_KEY);
    }

    /** Both standing offers at once, for a sync that answers whichever one was up. */
    private clearSyncPrompts() {
        this.cancelPublishPrompt();
        clearToastByKey(CLOUD_UPDATE_PROMPT_KEY);
    }

    /**
     * Every standing offer about the trip on screen — a newer shared version, a cloud copy to
     * take, changes to publish — for whatever puts another trip or another version there: each
     * was measured against what it replaced, and a tap on one would act on the wrong trip.
     */
    private dropOffers() {
        this.clearSharedUpdate();
        this.clearSyncPrompts();
    }

    /**
     * The background check. Ask both places the active trip can have moved — its Drive file and, for a
     * trip received from someone else, the share link it came from — and say what each
     * found. Nothing is transferred and nothing is decided: the tap on the notice is what
     * acts, and the Drive half re-decides against a live read rather than this snapshot.
     *
     * `openTripManagement` is how a divergence reaches the only screen that can settle it;
     * this store has no navigation of its own, the way the install prompt does not either.
     */
    async checkForUpdates(openTripManagement: () => void): Promise<void> {
        await gdriveSync.refreshFiles();
        if (!(await this.promptCloudReconnect(openTripManagement))) {
            this.promptCloudUpdate(openTripManagement);
            // Asked again against the listing just fetched: a prompt raised from an older one
            // stands aside for a cloud change that may since have turned out to be this
            // device's own pull, and then neither notice would speak.
            this.promptToPublish();
        }
        await this.checkSharedTripForUpdates(openTripManagement);
    }

    /**
     * Say so when the Drive half of the check could not run. The token lasts an hour and GIS
     * has no silent refresh, so after that every foreground's listing fails without a word
     * and a newer cloud copy would go unnoticed; the tap on this notice is the user gesture
     * a popup needs. Only for a trip bound to Drive — an unbound one has nothing to check.
     *
     * Shown at most once a day. The day is stamped when it shows, not when it is let go: an
     * app killed on the way out fires neither the ✕ nor the expiry. A token found valid
     * clears the stamp, so the expiry after a reconnect is announced again.
     *
     * Raised only once GIS is in: its button is a sign-in tap, which cannot open the popup
     * while GIS is still on its way. Not raised if GIS cannot load — the switcher's row says why.
     */
    private async promptCloudReconnect(openTripManagement: () => void): Promise<boolean> {
        if (!gdriveSync.needsReconnect()) {
            stampReconnectPrompt(null);
            return false;
        }
        if (!this.data || !navigator.onLine || reconnectPromptShownToday()) return false;
        const profileId = ensureActiveProfileId();
        if (!gdriveSync.cloudFileId(profileId)) return false;
        await gdriveSync.prepareSignIn();
        if (gdriveSync.signInReadiness !== "ready") return false;
        showToast({
            message: "Google 雲端登入已過期，無法檢查行程更新",
            // Not `error`: the token lapses every hour, so this is routine upkeep, and red
            // on every morning's first open read as something having broken.
            kind: "update",
            actionLabel: "重新連線",
            onAction: () => void this.reconnectAndCheck(openTripManagement),
            showDismiss: true,
            dedupeKey: CLOUD_UPDATE_PROMPT_KEY,
        });
        stampReconnectPrompt(getTodayIsoString());
        return true;
    }

    private async reconnectAndCheck(openTripManagement: () => void) {
        if (!(await gdriveSync.connect())) return;
        // connect() has already started the listing; this joins that request.
        await gdriveSync.refreshFiles();
        this.promptCloudUpdate(openTripManagement);
    }

    /**
     * Offer what the last listing already knows: a newer cloud copy to take, or a
     * divergence to settle. Costs no request, which is what makes it safe on every
     * foreground.
     */
    private promptCloudUpdate(openTripManagement: () => void) {
        const yaml = this.storedYaml();
        if (!this.data || !yaml) return;
        const profileId = ensureActiveProfileId();
        const status = gdriveSync.remoteStatusFor(profileId, yaml);
        if (!status) return;
        // What the cloud holds outranks a standing offer to upload: answering this may
        // replace the very edits that offer was about.
        this.cancelPublishPrompt();
        showToast(
            status === "pull"
                ? {
                      message: "雲端有這趟行程的新版本",
                      actionLabel: "下載",
                      onAction: () => void this.downloadCloudUpdate(profileId),
                      kind: "download",
                      persist: true,
                      dedupeKey: CLOUD_UPDATE_PROMPT_KEY,
                  }
                : {
                      message: "雲端與本機都有修改，請選擇要保留哪一份",
                      actionLabel: "處理",
                      onAction: openTripManagement,
                      persist: true,
                      dedupeKey: CLOUD_UPDATE_PROMPT_KEY,
                  },
        );
    }

    /**
     * Ask this trip's share link whether the sender has published a newer version, and put
     * the answer in front of the user. Only for a trip that arrived from someone else's
     * link and kept that link's identity; a trip of the user's own is Drive's business.
     *
     * Background checks are rate-limited and silent on failure; a `manual` check from `行程管理`
     * bypasses the cooldown and reports whether the trip is up to date or why the check failed.
     */
    async checkSharedTripForUpdates(
        openTripManagement: () => void,
        options: { manual?: boolean } = {},
    ): Promise<void> {
        const manual = options.manual ?? false;
        const stored = this.storedYaml();
        if (!stored || (!manual && this.sharedUpdate)) return;
        if (manual && this.checkingSharedUpdate) return;
        const profileId = ensureActiveProfileId();
        const link = tripOrigins.linkFor(profileId);
        const taken = tripOrigins.takenHash(profileId);
        if (!link || taken === null) return;
        if (tripOrigins.isOwnLink(profileId, link.id)) {
            tripOrigins.forget(profileId);
            return;
        }
        if (!manual && Date.now() - this.lastSharedCheckAt < SHARED_CHECK_TTL_MS) return;
        this.lastSharedCheckAt = Date.now();
        if (manual) this.checkingSharedUpdate = true;

        let parsed: TripData;
        try {
            parsed = validateYaml(await resolveShareLink({ kind: "short", ...link }));
        } catch (err) {
            console.warn("Failed to re-read the shared trip link:", err);
            if (manual)
                showErrorToast(
                    err instanceof ShareLinkError
                        ? err.message
                        : "無法檢查分享連結更新，請稍後再試",
                );
            return;
        } finally {
            if (manual) this.checkingSharedUpdate = false;
        }
        // The user may have switched trips across the round trip, or reset / untracked this one.
        if (
            !this.data ||
            !isActiveProfile(profileId) ||
            tripOrigins.linkFor(profileId)?.id !== link.id
        )
            return;
        if (!manual && this.sharedUpdate) return;
        // Measured as the slot's own trip, with personal progress stripped, so ticking
        // checklists on either side never reads as a change or a divergence.
        const canonical = asSameTrip(parsed, this.data.trip.id);
        const yaml = serializeToYaml(canonical);
        const sharedHash = yamlFingerprint(serializeSharedYaml(canonical));
        const tripName = canonical.trip.name;
        if (sharedHash === taken) {
            if (manual) {
                this.clearSharedUpdate();
                showToast("目前已經是分享連結的最新版本");
            }
            return;
        }

        this.sharedUpdate = {
            profileId,
            yaml,
            sharedHash,
            tripName,
        };
        showToast(
            this.sharedUpdateConflicts
                ? {
                      message: `「${tripName}」的分享連結有新版本，這台裝置也改過`,
                      actionLabel: "處理",
                      onAction: openTripManagement,
                      persist: true,
                      dedupeKey: SHARED_UPDATE_PROMPT_KEY,
                  }
                : {
                      message: `「${tripName}」的分享連結有新版本`,
                      actionLabel: "更新",
                      onAction: () => {
                          if (!this.sharedUpdateConflicts) {
                              void this.takeSharedUpdate();
                              return;
                          }
                          openTripManagement();
                          showToast("這台裝置也改過這趟行程，請選擇要保留哪一份");
                      },
                      kind: "download",
                      persist: true,
                      dedupeKey: SHARED_UPDATE_PROMPT_KEY,
                  },
        );
    }

    /** What taking `update` will actually store: the sender's itinerary with this device's personal ticks carried over. */
    mergedSharedYaml(update: SharedUpdate, localYaml = this.storedYaml()): string {
        if (!localYaml) return update.yaml;
        try {
            return serializeToYaml(
                carryPersonalProgress(validateYaml(localYaml), validateYaml(update.yaml)),
            );
        } catch {
            return update.yaml;
        }
    }

    /** `採用對方版本` — land what the link now carries over this device's copy, keeping local checklist ticks and check-ins. */
    async takeSharedUpdate(): Promise<LandOutcome | null> {
        const update = this.sharedUpdate;
        if (!update || !this.guardActive(update.profileId)) return null;
        const outcome = await this.landYaml(update.profileId, this.mergedSharedYaml(update));
        if (outcome.kind !== "landed") return outcome;
        tripOrigins.recordTakenHash(update.profileId, update.sharedHash);
        return outcome;
    }

    /**
     * `保留本機版本`. Records the sender's version as taken without applying it, which settles
     * this offer rather than suppressing it: the local copy has knowingly diverged, so only
     * the sender moving *again* is worth asking about.
     */
    keepLocalOverSharedUpdate(): void {
        const update = this.sharedUpdate;
        if (!update) return;
        tripOrigins.recordTakenHash(update.profileId, update.sharedHash, undefined, {
            pendingPush: true,
        });
        this.clearSharedUpdate();
        // Local YAML did not change, so push (or queue if busy/offline) the settled hash to
        // the user's own Drive so their other devices do not re-offer this same version.
        void gdriveSync.pushTripOrigin(update.profileId);
        showToast("已保留這台裝置的版本");
    }

    /** Stop watching the sender's link for updates while keeping the trip on this device. */
    untrackSharedTrip(profileId: string): void {
        if (!this.guardActive(profileId) || !tripOrigins.untrack(profileId)) return;
        if (this.sharedUpdate?.profileId === profileId) this.clearSharedUpdate();
        void gdriveSync.pushTripOrigin(profileId);
        showToast("已停止追蹤分享連結的更新");
    }

    /**
     * `兩份都留` — the sender's version takes this slot, keeping its identity and its link, and
     * is parked there; what was here comes back as a trip of its own and is the one on
     * screen. The local copy is read out before the update overwrites it, and the branch
     * happens only once the new version has landed.
     */
    async keepBothOverSharedUpdate(): Promise<LandOutcome | null> {
        const localYaml = this.storedYaml();
        if (localYaml === null) return null;
        const outcome = await this.takeSharedUpdate();
        if (outcome?.kind === "landed") await this.branchLocalCopy(localYaml);
        return outcome;
    }

    private clearSharedUpdate() {
        this.sharedUpdate = null;
        clearToastByKey(SHARED_UPDATE_PROMPT_KEY);
    }

    private async downloadCloudUpdate(profileId: string) {
        const yaml = this.storedYaml();
        if (!yaml || !this.guardActive(profileId)) return;
        // Through the full sync, not a bare download: the listing this offer came from may
        // be a minute old, and anything that moved since turns into a conflict here instead
        // of overwriting the newer side.
        await this.syncWithCloud(profileId, yaml);
    }

    /**
     * Let the prompt speak again after it was turned down. Coming back to the foreground is
     * the boundary that resets it — declining is about the edit in front of you, not about
     * this trip for the rest of the session.
     */
    resumePublishPrompts() {
        this.publishPromptDeclined = false;
        this.promptToPublish();
    }

    /**
     * Offer to send the active trip's changes wherever it is already published. Silent when
     * the trip is published nowhere, when neither side is behind, or when this prompt has
     * already been turned down since the app last came to the foreground.
     *
     * Always the active trip, never one captured when the timer was armed: a trip switched
     * inside the window leaves its own dirtiness on its sync record, which is what raises
     * this again the next time that trip is on screen.
     */
    private promptToPublish() {
        const yaml = this.storedYaml();
        if (!this.data || !yaml || this.publishPromptDeclined) return;
        const profileId = ensureActiveProfileId();
        // A cloud copy that has moved owns this trip's notice; offering an upload beside it
        // would put two persistent toasts on screen asking opposite things.
        if (gdriveSync.remoteStatusFor(profileId, yaml)) return;
        const drive = gdriveSync.hasUnpushedEdits(profileId, yaml);
        const share = this.isLinkStale(profileId, yaml);
        if (!drive && !share) return;
        showToast({
            message:
                drive && share
                    ? "行程有改動還沒同步到雲端與分享連結"
                    : drive
                      ? "行程有改動還沒上傳到 Google Drive"
                      : "行程有改動，分享連結還是舊版本",
            actionLabel: drive && share ? "同步" : drive ? "上傳" : "更新連結",
            onAction: () => void this.publishPendingChanges(profileId),
            // The offer is the whole feature now that nothing uploads on its own, so it must
            // not expire unseen; the ✕ is how it gets turned down.
            persist: true,
            dedupeKey: PUBLISH_PROMPT_KEY,
            onDismiss: () => {
                this.publishPromptDeclined = true;
            },
        });
    }

    /**
     * The prompt's tap. Both halves read the slot as it stands at that moment rather than
     * what was on screen when the prompt went up, and Drive goes first because it can
     * replace the local copy — a pull that lands is what the link should then carry.
     */
    async publishPendingChanges(profileId: string): Promise<void> {
        this.cancelPublishPrompt();
        const yaml = this.storedYaml();
        if (!this.data || !yaml || !this.guardActive(profileId)) return;
        if (gdriveSync.hasUnpushedEdits(profileId, yaml)) {
            await this.syncWithCloud(profileId, yaml);
            // The pull may have landed a different trip, or the user may have switched away
            // across the round trip. The cast: TypeScript still trusts the check above the await.
            if (!(this.data as TripData | null) || !isActiveProfile(profileId)) return;
        }
        const current = this.storedYaml();
        if (current !== null && this.isLinkStale(profileId, current))
            await this.republishShareLink(profileId);
    }

    /** Whether `profileId`'s share link is behind `yaml`'s shared itinerary content. */
    isLinkStale(profileId: string, yaml: string): boolean {
        const link = shareLinks.forTrip(profileId);
        if (!link) return false;
        const currentSharedHash = sharedYamlFingerprint(yaml);
        if (link.publishedHash !== undefined) {
            if (link.publishedHash === currentSharedHash) return false;
            // If local still matches what this device last aligned with, another device moved
            // the link ahead — never prompt to overwrite it with our older local copy.
            if (link.localBasisHash !== undefined && currentSharedHash === link.localBasisHash)
                return false;
            return true;
        }
        const baseline = this.linkBaselines.get(profileId);
        return baseline !== undefined && baseline !== currentSharedHash;
    }

    /** Take what the active slot now holds as what `profileId`'s link carries (fallback for legacy records without `publishedHash`). */
    private linkCarriesStored(profileId: string) {
        const stored = this.storedYaml();
        if (stored !== null) this.linkBaselines.set(profileId, sharedYamlFingerprint(stored));
    }

    /**
     * Replace the ciphertext behind this trip's existing link so the holders of that URL see
     * the current version — the quiet half of `分享行程`, with no share sheet and no clipboard,
     * because nobody asked for the URL again.
     */
    private async republishShareLink(profileId: string) {
        if (!this.data || this.isSharing || !shareLinks.forTrip(profileId)) return;
        this.isSharing = true;
        try {
            const yaml = serializeSharedYaml(this.data);
            const outcome = await shareLinks.publish(profileId, yaml);
            if (outcome.kind === "unreachable") {
                showErrorToast("目前無法更新分享連結，請稍後再試一次（原本的連結仍然有效）");
                return;
            }
            this.linkBaselines.set(profileId, yamlFingerprint(yaml));
            if (outcome.kind !== "inline") void gdriveSync.pushShareLink(profileId);
            else if (outcome.deadLinkId)
                void gdriveSync.dropDeadShareLink(profileId, outcome.deadLinkId);
            if (outcome.kind === "inline") {
                // The link hop refused could not be replaced, so nothing holds this version.
                showErrorToast("原本的分享連結已失效，暫時無法建立新連結，請稍後再按「分享行程」");
            } else if (outcome.kind === "recreated") {
                // A recreated link is a different URL and the one already handed out is dead,
                // so the new one has to be reachable from the notice that says so.
                showToast({
                    message: "原本的分享連結已失效，已建立新的連結",
                    actionLabel: "複製",
                    onAction: () => void copyToClipboard(outcome.url),
                    persist: true,
                });
            } else {
                showToast("分享連結已更新為最新版本");
            }
        } catch (err) {
            console.error("Failed to republish the share link:", err);
            showErrorToast("無法更新分享連結，請稍後再試");
        } finally {
            this.isSharing = false;
        }
    }

    async shareDayReport(dayData: DayItinerary) {
        if (!this.data) return;
        const text = buildDayReport(dayData, this.data.trip.hotels, this.data.trip.name);
        await shareOrCopyToClipboard({ text }, text, "已複製今日行程，可直接貼上分享");
    }

    async createProfile(onSuccess?: () => void) {
        if (!this.data) return;
        let template: TripData;
        try {
            template = validateYaml(await fetchDefaultYamlText());
        } catch (err) {
            console.error("Failed to prepare new profile:", err);
            showErrorToast("無法建立新行程，請稍後再試");
            return;
        }
        // A trip of its own whatever id the template carries: the bundled one has none, but
        // itinerary.local.yaml can be a trip:sync working copy of a trip already here.
        template.trip.id = genTripId();
        if (!this.flushUnsaved()) return;
        try {
            addTrip(template);
        } catch (err) {
            console.error("Failed to create profile:", err);
            showErrorToast("建立新行程失敗，請稍後再試");
            return;
        }
        this.dropOffers();
        await this.load();
        showToast("已建立新行程，請填入行程內容");
        onSuccess?.();
    }

    async switchProfile(id: string, onSuccess?: () => void) {
        if (!this.flushUnsaved()) return;
        try {
            switchToProfile(id);
        } catch (err) {
            console.error("Failed to switch profile:", err);
            showErrorToast(err instanceof Error ? err.message : "切換行程失敗，請稍後再試");
            this.profiles = listProfiles();
            return;
        }
        this.dropOffers();
        showToast("已切換行程");
        await this.load();
        onSuccess?.();
    }

    deleteProfile(id: string) {
        deleteProfile(id);
        this.forgetSlot(id);
        this.profiles = listProfiles();
        showToast("已刪除行程");
    }

    /**
     * Drops everything kept about a slot besides its YAML — the Drive binding, the share link,
     * the link it came from, an offer from that link — for a slot whose trip is gone. Kept,
     * the binding and the link would publish whatever lands there to the old trip's audience,
     * and the origin would offer the sender's trip over it. Forgotten, not revoked: whoever
     * holds the link keeps the last version until it expires; dropping a trip on one phone is
     * not a decision about their copy.
     */
    private forgetSlot(profileId: string) {
        gdriveSync.unbindTrip(profileId);
        shareLinks.forget(profileId);
        this.linkBaselines.delete(profileId);
        tripOrigins.forget(profileId);
        if (this.sharedUpdate?.profileId === profileId) this.clearSharedUpdate();
    }

    /**
     * `載入` from the `雲端行程` list: the file is placed by its `trip.id` like any arrival. Only an
     * addition that kept the file's identity is that file's trip and takes its binding and
     * share link; a copy was split away from it, and a trip already here keeps the file it is
     * bound to. Null when the download failed, which has already been toasted. On invalid
     * YAML the download is left in the editor's draft for repair.
     */
    async loadCloudTrip(fileId: string, fileName: string): Promise<LandOutcome | null> {
        const pulled = await gdriveSync.loadTripYaml(fileId);
        if (!pulled) return null;
        const outcome = this.place(pulled.yaml, askAboutCloudFile);
        if (outcome.kind === "invalid") {
            console.error("Cloud YAML validation failed:", outcome.error);
            settingsDraft.yaml = pulled.yaml;
            showErrorToast("此雲端行程格式有誤，已載入編輯器，請修正後再儲存");
            return { kind: "invalid", yaml: pulled.yaml, error: outcome.error };
        }
        if (outcome.kind === "declined") return { kind: "aborted" };
        // The bytes just downloaded, not the cached listing's checksum: a stale entry would
        // record an agreement matching no version and report a conflict nobody caused. Not
        // what was stored — a file this app did not write should read as a local edit.
        if (outcome.kind === "replaced" || outcome.kind === "added" || outcome.kind === "unchanged")
            this.linkCarriesStored(outcome.profileId);
        if (outcome.kind === "added" && !outcome.copy) {
            gdriveSync.adoptCloudTrip(
                outcome.profileId,
                fileId,
                pulled.yaml,
                pulled.md5,
                pulled.shareLink,
                pulled.tripOrigin,
            );
            // The listing may predate this version of the file, and a file this app did not
            // write — stored canonical, so a local edit — would read against it as a conflict.
            void gdriveSync.refreshFiles({ force: true });
        }
        await this.load();
        if (outcome.kind === "failed") return { kind: "aborted" };
        showToast(
            outcome.kind === "added"
                ? `已從 Google Drive 載入「${fileName}」為新行程`
                : outcome.kind === "replaced"
                  ? `已用 Google Drive 上的「${fileName}」更新行程，可在行程管理還原前一版`
                  : "這趟行程已經是雲端上的版本",
        );
        return {
            kind: "landed",
            yaml: outcome.kind === "unchanged" ? (this.storedYaml() ?? pulled.yaml) : outcome.yaml,
        };
    }

    async deleteCloudTrip(fileId: string) {
        await gdriveSync.deleteTrip(fileId);
    }

    private guardActive(profileId: string): boolean {
        if (isActiveProfile(profileId)) return true;
        showErrorToast("行程已切換，此操作已取消");
        return false;
    }

    /**
     * The whole-document replacement of the active slot's own trip (`asSameTrip`), backed up
     * first. Null when storage refused, which has been toasted.
     */
    private replaceActiveTrip(data: TripData): Written | null {
        if (this.data) asSameTrip(data, this.data.trip.id);
        try {
            return writeActiveTrip(data, { backup: true });
        } catch (err) {
            console.error("Failed to persist YAML:", err);
            showErrorToast("儲存失敗，請稍後再試");
            return null;
        }
    }

    /**
     * Validate `yaml`, write it into `profileId`'s slot and reload — the slot's own trip, updated
     * in place, as a cloud pull or a taken update is; an arriving trip goes to `placeTrip`
     * instead. Re-checks that the slot is still the active one right before writing: callers
     * reach here across awaits, and a profile switch in that gap must not land bytes meant for
     * the previous trip. `landed.yaml` is what storage now holds, canonical, which is not
     * `yaml` for a document this app did not write.
     */
    async landYaml(profileId: string, yaml: string): Promise<LandOutcome> {
        let parsed: TripData;
        try {
            parsed = validateYaml(yaml);
        } catch (err) {
            console.error("YAML validation failed:", err);
            return {
                kind: "invalid",
                yaml,
                error: err instanceof Error ? err.message : "YAML 格式錯誤，請檢查縮排！",
            };
        }
        if (!this.guardActive(profileId)) return { kind: "aborted" };
        const written = this.replaceActiveTrip(parsed);
        if (!written) return { kind: "aborted" };
        // Answered by a taken update, and possibly by a cloud pull too: the device that wrote
        // that copy may already have taken this version. The next check asks again if not.
        this.clearSharedUpdate();
        // A version received from elsewhere, not an edit made here.
        this.linkCarriesStored(profileId);
        await this.load();
        return { kind: "landed", yaml: written.yaml };
    }

    /**
     * `儲存並解析` — typed YAML and a pasted share link alike: each is a whole trip with an
     * identity of its own, so both are placed by `trip.id` instead of being written over the
     * active trip, which would leave another trip wearing this one's Drive binding. `landed`
     * reports what the slot the trip is now in holds, which may not be `profileId`'s.
     */
    async saveFromEditor(profileId: string, text: string): Promise<LandOutcome> {
        const link = parseShareLink(text);
        let yaml = text;
        if (link) {
            try {
                yaml = await resolveShareLink(link);
            } catch (err) {
                console.error("Share link import failed:", err);
                return {
                    kind: "invalid",
                    yaml: text,
                    error: err instanceof Error ? err.message : "分享連結內容無效",
                };
            }
        }
        if (!this.guardActive(profileId)) return { kind: "aborted" };
        const outcome = link
            ? this.landSharedTrip(yaml, link)
            : this.landEditorYaml(yaml, profileId);
        if (outcome.kind === "invalid")
            return { kind: "invalid", yaml: text, error: outcome.error };
        if (outcome.kind === "declined") return { kind: "aborted" };
        await this.load();
        if (outcome.kind === "failed") return { kind: "aborted" };
        return {
            kind: "landed",
            yaml: outcome.kind === "unchanged" ? (this.storedYaml() ?? yaml) : outcome.yaml,
        };
    }

    private landEditorYaml(yaml: string, profileId: string): PlaceOutcome {
        const outcome = this.place(yaml, askAboutEditorYaml);
        // An empty slot takes the trip in place, and then nothing was kept beside it.
        if (outcome.kind === "added" && outcome.profileId !== profileId)
            showToast(`已另存為新行程「${tripNameFromYaml(outcome.yaml)}」，原本的行程已保留`);
        else if (
            outcome.kind === "added" ||
            outcome.kind === "replaced" ||
            outcome.kind === "unchanged"
        )
            showToast("自訂 YAML 行程儲存成功！");
        return outcome;
    }

    /**
     * Writes the trip on screen back to its slot when storage missed its last edit, so what
     * gets parked or replaced is the trip the user was looking at. False when that write
     * fails too, and nothing should move. A no-op in the usual case, where storage already
     * holds what is on screen — and it has to stay one, since a write marks the trip due for
     * publishing although nothing changed. A slot that failed to load has nothing on screen
     * and is parked as stored, so the user can switch to a trip that works and repair this
     * one from the editor later.
     */
    private flushUnsaved(): boolean {
        const stored = this.storedYaml();
        if (!this.data || stored === null || stored === serializeToYaml(this.data)) return true;
        return this.persist();
    }

    /**
     * `placeTrip`, plus what every arrival owes the rest of this store: offers about the
     * outgoing trip or version go, and a written trip is due wherever its slot is published.
     * The caller reloads unless the outcome is `declined` or `invalid`, and keys anything by
     * trip on the `profileId` reported here.
     */
    private place(
        yaml: string,
        ask: (question: PlaceQuestion) => boolean,
        options?: { mergeIntoExisting?: (existing: TripData, incoming: TripData) => TripData },
    ): PlaceOutcome {
        if (!this.flushUnsaved()) return { kind: "failed" };
        const outgoing = getActiveProfileId();
        const empty = this.storedYaml() === null;
        let outcome: Placement;
        try {
            outcome = placeTrip(yaml, ask, options);
        } catch (err) {
            console.error("Failed to place trip:", err);
            showErrorToast("儲存失敗，請稍後再試");
            return { kind: "failed" };
        }
        if (outcome.kind === "declined" || outcome.kind === "invalid") return outcome;
        // An empty slot can still carry a link shared from the template on screen, which the
        // trip taking the slot must not inherit.
        if (empty && outcome.profileId === outgoing) this.forgetSlot(outcome.profileId);
        // The same trip in another version keeps the share link's offer, which is measured
        // against whatever is on screen when it is answered.
        if (outcome.profileId !== outgoing) this.dropOffers();
        else if (outcome.kind !== "unchanged") this.clearSyncPrompts();
        if (outcome.kind !== "unchanged")
            this.notePendingPublish(outcome.profileId, { explicit: true });
        return outcome;
    }

    /**
     * Places a resolved share link and says what it did. The launch hash and a pasted link
     * both come through here, so they cannot drift on the wording — or on which imports get
     * marked as someone else's and watched for updates.
     *
     * Only an addition that kept the link's own `trip.id` is that link's trip. A copy was
     * split away from it deliberately, and watching the link from there would offer to
     * overwrite the fork with the original.
     */
    private landSharedTrip(yaml: string, link: ShareLink): PlaceOutcome {
        const credentials = link.kind === "short" ? { id: link.id, key: link.key } : null;
        const outcome = this.place(yaml, askAboutLink, {
            mergeIntoExisting: carryPersonalProgress,
        });
        // Received, not edited here: like a pull, it is its sender's to put behind a link.
        if (outcome.kind === "replaced" || outcome.kind === "added" || outcome.kind === "unchanged")
            this.linkCarriesStored(outcome.profileId);
        if (outcome.kind === "replaced") {
            // The reopened link is now the version this slot has taken. Without this the
            // next background check would find the very bytes just landed "newer" than what
            // was recorded, and raise a divergence nobody caused.
            tripOrigins.recordTaken(outcome.profileId, outcome.yaml, credentials ?? undefined);
            showToast("已用分享連結更新行程，可在行程管理還原前一版");
        } else if (outcome.kind === "added") {
            if (!outcome.copy) tripOrigins.markShared(outcome.profileId, credentials, outcome.yaml);
            showToast("已匯入分享的行程");
        } else if (outcome.kind === "unchanged") {
            // Still worth recording: a link the sender recreated carries the same trip under a
            // new id, and a watch left on the old one would fail quietly from here on.
            const previousLink = tripOrigins.linkFor(outcome.profileId);
            const stored = this.storedYaml();
            if (stored !== null)
                tripOrigins.recordTaken(outcome.profileId, stored, credentials ?? undefined);
            const currentLink = tripOrigins.linkFor(outcome.profileId);
            if (
                currentLink &&
                (previousLink?.id !== currentLink.id || previousLink.key !== currentLink.key)
            ) {
                void gdriveSync.pushTripOrigin(outcome.profileId);
            }
            showToast("這趟行程已經是連結裡的版本");
        }
        // What is here now came straight from the link, so an earlier offer from it is out of date.
        if (
            (outcome.kind === "replaced" || outcome.kind === "unchanged") &&
            this.sharedUpdate?.profileId === outcome.profileId
        )
            this.clearSharedUpdate();
        return outcome;
    }

    /**
     * Reconcile `profileId` with Drive and land whatever it pulled. Null when nothing was pulled
     * — pushed, already up to date, a conflict raised, or not connected. The pulled bytes are
     * recorded only once they have landed: `commit` runs on `landed` and on nothing else, or the
     * record would claim a version this device never took.
     */
    async syncWithCloud(
        profileId: string,
        yaml: string,
        options?: SyncOptions,
    ): Promise<LandOutcome | null> {
        // Whatever route got here answers the standing offer, so it stops standing.
        this.clearSyncPrompts();
        const res = await gdriveSync.sync(yaml, profileId, options);
        if (res?.action !== "pulled" || !res.yaml) return null;
        const outcome = await this.landYaml(profileId, res.yaml);
        if (outcome.kind === "landed") res.commit?.();
        else if (outcome.kind === "invalid") {
            settingsDraft.yaml = outcome.yaml;
            showErrorToast("下載的雲端行程格式有誤，已載入編輯器，請修正後再儲存");
        }
        return outcome;
    }

    /**
     * `兩份都留` — the conflict resolution that discards neither side. The cloud copy takes this
     * trip's slot, keeping its id and Drive binding, and is parked there; what was here comes
     * back as a trip of its own and is the one on screen. The local YAML is read out before
     * the pull overwrites it, and the branch happens only once the cloud bytes have actually
     * landed — a pull that failed validation, or a trip switched out from under the round
     * trip, must leave one copy rather than fork off a second.
     */
    async keepBothVersions(profileId: string, yaml: string): Promise<LandOutcome | null> {
        const localYaml = this.storedYaml();
        if (localYaml === null) return null;
        const outcome = await this.syncWithCloud(profileId, yaml, { force: "remote" });
        if (outcome?.kind === "landed") await this.branchLocalCopy(localYaml);
        return outcome;
    }

    private async branchLocalCopy(localYaml: string) {
        let forked: TripData;
        try {
            forked = validateYaml(localYaml);
        } catch (err) {
            console.error("Failed to branch the local copy:", err);
            showErrorToast("保留本機版本失敗：內容無法解析");
            return;
        }
        forked.trip.id = genTripId();
        forked.trip.name = `${forked.trip.name}（本機版）`;
        try {
            addTrip(forked);
        } catch (err) {
            console.error("Failed to branch the local copy:", err);
            showErrorToast("保留本機版本失敗，請稍後再試");
            return;
        }
        this.dropOffers();
        await this.load();
        showToast(`已保留兩份，這台裝置的版本另存為「${forked.trip.name}」`);
    }

    /**
     * Restores a backup. The ring holds every trip's backups, so a backup is placed by its `trip.id` like
     * any arrival: its own trip goes back to that version wherever it is parked, and a trip no
     * longer on this device comes back as one of its own — never written over whichever trip
     * happens to be active. `確定還原` has already answered every question placing could ask.
     *
     * The entry is read out before anything is written, or a full ring could evict the very
     * backup being restored; validation runs before the pre-restore snapshot, so a failed
     * restore leaves the ring untouched and the bad copy in the editor's draft instead.
     */
    async restoreBackup(profileId: string, savedAt: string): Promise<LandOutcome | null> {
        const yaml = getYamlBackup(savedAt);
        if (!yaml) {
            showErrorToast("找不到此備份");
            return null;
        }
        if (!this.guardActive(profileId)) return { kind: "aborted" };
        const outcome = this.place(yaml, () => true);
        if (outcome.kind === "invalid") {
            settingsDraft.yaml = yaml;
            showErrorToast("此備份內容無效，已載入編輯器，請修正後再儲存");
            return { kind: "invalid", yaml, error: outcome.error };
        }
        if (outcome.kind === "declined") return { kind: "aborted" };
        await this.load();
        if (outcome.kind === "failed") return { kind: "aborted" };
        showToast(
            outcome.kind === "added" && outcome.profileId !== profileId
                ? `已將備份還原為新行程「${tripNameFromYaml(outcome.yaml)}」，原本的行程已保留`
                : "已還原備份的行程",
        );
        return {
            kind: "landed",
            yaml: outcome.kind === "unchanged" ? (this.storedYaml() ?? yaml) : outcome.yaml,
        };
    }

    /** Back to the default trip: drop the active slot's YAML so the bundled template loads. False when nothing changed. */
    async resetToDefault(profileId: string): Promise<boolean> {
        if (!this.guardActive(profileId)) return false;
        // A share or sync still in flight records its result on this slot when it lands, which
        // would tie the template straight back to the old trip's link or Drive file.
        if (this.isSharing || gdriveSync.isSyncing) {
            showErrorToast("正在同步或分享，完成後再回復預設");
            return false;
        }
        try {
            backupCurrentYaml();
            appStorage.remove(USER_YAML_KEY);
        } catch (err) {
            console.error("Failed to reset trip data:", err);
            showErrorToast("重設失敗，請稍後再試");
            return false;
        }
        // The slot stays and the template lands in it, so the old trip's ties have to go:
        // left bound, the first edit would offer to push the template over the cloud copy,
        // and the share link would reseal it for everyone holding that URL. The Drive copy
        // survives and reappears in the `雲端行程` list.
        this.forgetSlot(profileId);
        // A standing `下載` offer was about the old trip's file; with the binding gone its tap
        // would upload the template as a new one.
        this.dropOffers();
        showToast("已恢復為預設行程…");
        await this.load();
        return true;
    }
}

export const tripStore = new TripStore();
