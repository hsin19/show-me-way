<script lang="ts">
    import { formatBackupTime } from "$lib/domain/utils";
    import { fetchDefaultYamlText } from "$lib/infra/http/itinerary-loader";
    import { appStorage } from "$lib/infra/storage/app-storage";
    import {
        ensureActiveProfileId,
        isActiveProfile,
        type ProfileInfo,
        tripNameFromYaml,
        tripStartDateFromYaml,
    } from "$lib/infra/storage/profiles";
    import {
        listYamlBackups,
        USER_YAML_KEY,
        type YamlBackup,
    } from "$lib/infra/storage/yaml-storage";
    import { gdriveSync } from "$lib/stores/gdrive.svelte";
    import { settingsDraft } from "$lib/stores/settings-draft.svelte";
    import { copyToClipboard, showErrorToast, showToast } from "$lib/stores/toast.svelte";
    import { type LandOutcome, tripStore } from "$lib/stores/trip.svelte";
    import ConfirmBar from "$lib/ui/shared/ConfirmBar.svelte";
    import Copy from "@lucide/svelte/icons/copy";
    import History from "@lucide/svelte/icons/history";
    import Lightbulb from "@lucide/svelte/icons/lightbulb";
    import Sliders from "@lucide/svelte/icons/sliders";
    import TriangleAlert from "@lucide/svelte/icons/triangle-alert";
    import { onMount } from "svelte";
    import ProfileManager from "./ProfileManager.svelte";
    import TripRemotesCard from "./TripRemotesCard.svelte";
    import VersionChoiceStrip from "./VersionChoiceStrip.svelte";

    // Data flows go straight to `tripStore`; only navigation comes in as props, because the
    // host owns the active tab.
    interface Props {
        /** Null while the YAML fails to load — this page has to work in exactly that case. */
        activeTripName: string | null;
        /** The parked trips only; the active one is not in this list. */
        profiles: ProfileInfo[];
        /** Leave this page for the itinerary. Every action that lands a trip ends here. */
        onDone: () => void;
        /** Come back to this page, for a notice raised here and tapped from another. */
        onOpen: () => void;
        onSwitchProfile: (id: string) => void;
        onCreateProfile: () => void;
        onDeleteProfile: (id: string, name: string) => void;
    }

    let {
        activeTripName,
        profiles,
        onDone,
        onOpen,
        onSwitchProfile,
        onCreateProfile,
        onDeleteProfile,
    }: Props = $props();

    let yamlInput = $state("");
    let validationError = $state<string | null>(null);
    // A pasted short link makes save() a network round trip; this keeps a second tap
    // from placing it twice and stacking two confirm dialogs.
    let saving = $state(false);
    let yamlBackups = $state<YamlBackup[]>([]);
    // What the editor is compared against to spot unsaved edits.
    let yamlSnapshot = $state("");

    // This is a page, not a modal, so leaving the tab unmounts it — an in-session
    // draft outranks the persisted YAML on the way back in.
    onMount(async () => {
        yamlBackups = listYamlBackups();
        if (gdriveSync.isConnected) {
            void gdriveSync.refreshFiles();
        }
        let persisted = appStorage.get(USER_YAML_KEY);
        if (persisted === null) {
            try {
                persisted = await fetchDefaultYamlText();
            } catch {
                persisted = "";
            }
        }
        yamlSnapshot = persisted;
        yamlInput = settingsDraft.yaml ?? persisted;
    });

    function markDraft() {
        settingsDraft.yaml = yamlInput;
    }

    // ensureActiveProfileId, matching writeActiveTrip: this id keys the trip's Drive binding
    // and merge base, so a `?? "default"` fallback here would bind a second trip to the
    // first one's cloud file. A plain const, not `$derived`: it mints the id on first call,
    // and a reactive computation has no business writing storage. Switching profiles
    // navigates back to `行程`, which destroys this panel, so it cannot go stale.
    const activeTripId = ensureActiveProfileId();
    // From the persisted copy, not the live editor value: this is a full js-yaml parse, and
    // binding it to the textarea ran one per keystroke to move a year-month label.
    let activeTripStartDate = $derived(tripStartDateFromYaml(yamlSnapshot) ?? undefined);

    /** The editor after a successful write: showing exactly what storage holds, with no draft, no error, and the backup list the write just grew. */
    function adoptSaved(yaml: string) {
        yamlInput = yaml;
        yamlSnapshot = yaml;
        settingsDraft.yaml = null;
        validationError = null;
        yamlBackups = listYamlBackups();
    }

    /** YAML the store refused, put where the user can fix it. The store has already seeded the draft; this is the mounted editor catching up. */
    function showInvalid(yaml: string, error: string) {
        yamlInput = yaml;
        validationError = error;
    }

    /** Mirrors a store outcome into the editor. True exactly when a trip landed. */
    function applyLanding(outcome: LandOutcome | null): boolean {
        if (outcome?.kind === "landed") adoptSaved(outcome.yaml);
        else if (outcome?.kind === "invalid") showInvalid(outcome.yaml, outcome.error);
        return outcome?.kind === "landed";
    }

    /** `儲存並解析` — also the import path for a pasted share link. */
    async function save() {
        if (saving) return;
        saving = true;
        try {
            if (applyLanding(await tripStore.saveFromEditor(activeTripId, yamlInput))) onDone();
        } finally {
            saving = false;
        }
    }

    /**
     * Saves an unsaved editor draft before anything uploads it, as `儲存並解析` would — so what
     * goes to Drive is canonical and carries a `trip.id`. False when there is nothing to go on
     * with: the draft does not parse (the error is in the editor), was turned down, or landed
     * as a trip other than the one whose cloud state this panel is showing, which closes it.
     */
    async function landDraft(): Promise<boolean> {
        // An empty slot shows the template without having stored it, so it is saved like any draft.
        if (yamlInput === yamlSnapshot && appStorage.get(USER_YAML_KEY) !== null) return true;
        const outcome = await tripStore.saveFromEditor(activeTripId, yamlInput);
        if (outcome.kind === "invalid") showErrorToast("請先修正編輯器中的 YAML 格式錯誤");
        if (!applyLanding(outcome)) return false;
        if (isActiveProfile(activeTripId)) return true;
        onDone();
        return false;
    }

    /** Login is this tap's whole job — whatever the button turns into next is a separate, explicit tap once connected. */
    async function loginToCloud() {
        await gdriveSync.connect();
    }

    /** Only asks Drive and updates the button (or the conflict strip below) — never transfers anything itself. */
    async function checkCloudStatus() {
        if (!(await landDraft())) return;
        await gdriveSync.sync(yamlInput, activeTripId, { checkOnly: true });
    }

    /**
     * What "上傳" and "下載" both actually do: the same plain `sync()`. It re-decides from
     * scratch and acts, so a still-safe push/pull goes through, and anything that moved out
     * from under it (e.g. an edit typed while "下載" was on offer) turns into a `conflict`
     * instead of blindly transferring — one reconcile covers both directions.
     */
    async function reconcileCloudTrip() {
        if (!(await landDraft())) return;
        applyLanding(await tripStore.syncWithCloud(activeTripId, yamlInput));
    }

    async function handleShareTrip() {
        if (yamlInput !== yamlSnapshot && !(await landDraft())) return;
        await tripStore.shareCurrentTrip();
    }

    async function handleSyncAll() {
        if (!(await landDraft())) return;
        await tripStore.publishPendingChanges(activeTripId);
    }

    async function keepLocalVersion() {
        // Through landDraft, so what overwrites the cloud copy is the trip the app is
        // actually running rather than an unvalidated editor buffer.
        if (!(await landDraft())) return;
        await tripStore.syncWithCloud(activeTripId, yamlInput, { force: "local" });
    }

    async function takeCloudVersion() {
        applyLanding(await tripStore.syncWithCloud(activeTripId, yamlInput, { force: "remote" }));
    }

    async function keepBothVersions() {
        // Through landDraft, so the copy being preserved is the trip the app is running.
        if (!(await landDraft())) return;
        // The editor would otherwise keep showing the copy that just became the parked one.
        if (applyLanding(await tripStore.keepBothVersions(activeTripId, yamlInput))) onDone();
    }

    async function handleLoadFromCloud(fileId: string, cloudName: string) {
        if (applyLanding(await tripStore.loadCloudTrip(fileId, cloudName))) onDone();
    }

    let activeConflict = $derived(gdriveSync.conflictFor(activeTripId, yamlInput));
    // A cloud conflict outranks it in the markup: that one holds the trip's sync, this one only
    // offers someone else's newer copy.
    let sharedUpdate = $derived(tripStore.sharedUpdate);
    let sharedUpdateConflicts = $derived(tripStore.sharedUpdateConflicts);
    let sharedUpdateDiff = $derived(
        sharedUpdate && yamlSnapshot
            ? {
                  base: yamlSnapshot,
                  proposed: tripStore.mergedSharedYaml(sharedUpdate, yamlSnapshot),
              }
            : undefined,
    );

    /** Both land YAML, so both close the panel the same way an editor save does. */
    async function handleTakeSharedUpdate() {
        if (applyLanding(await tripStore.takeSharedUpdate())) onDone();
    }

    async function handleKeepBothShared() {
        // Through landDraft, like the Drive strip's `兩份都留`, so the copy kept is the trip the app is running.
        if (!(await landDraft())) return;
        if (applyLanding(await tripStore.keepBothOverSharedUpdate())) onDone();
    }

    let confirmingBackupSavedAt = $state<string | null>(null);

    async function executeRestore(savedAt: string) {
        confirmingBackupSavedAt = null;
        const outcome = await tripStore.restoreBackup(activeTripId, savedAt);
        // A missing entry means the ring moved on; the list is stale either way.
        yamlBackups = listYamlBackups();
        if (applyLanding(outcome)) onDone();
    }

    let confirmingReset = $state(false);

    async function handleReset() {
        confirmingReset = false;
        if (!(await tripStore.resetToDefault(activeTripId))) return;
        validationError = null;
        onDone();
    }

    function selectAll() {
        const textarea = document.getElementById("yaml-editor") as HTMLTextAreaElement | null;
        if (textarea) {
            textarea.focus();
            textarea.select();
            showToast("已全選編輯器內容");
        }
    }

    function discardDraft() {
        yamlInput = yamlSnapshot;
        settingsDraft.yaml = null;
        validationError = null;
        showToast("已還原為目前儲存的行程內容");
    }
</script>

<div class="mb-4">
    <h2 class="text-xl font-extrabold text-text-primary tracking-tight flex items-center gap-2">
        <Sliders size={22} class="text-accent" aria-hidden="true" />行程管理
    </h2>
    <p class="text-xs text-text-secondary mt-0.5">切換行程、管理同步與分享，或直接編輯行程資料</p>
</div>

{#if activeConflict}
    <div class="mb-2.5">
        <!-- Both sides diverged from the last synced copy. Nothing was changed on either
             side, and every path that could transfer checks `conflictFor` first — including
             the publish prompt — so nothing decides this but a tap here. -->
        <VersionChoiceStrip
            message={`「${activeConflict.fileName}」在雲端和這台裝置上都改過，請選擇要保留哪一份。`}
            takeRemote={{
                label: "採用雲端版本",
                confirmLabel: "採用雲端",
                confirmMessage: `確定改用雲端的「${activeConflict.fileName}」嗎？本機尚未同步的修改會被取代，還原前會先存一份備份。`,
                run: () => void takeCloudVersion(),
            }}
            keepLocal={{
                label: "保留本機版本",
                confirmLabel: "覆蓋雲端",
                confirmMessage: `確定以本機版本覆蓋雲端的「${activeConflict.fileName}」嗎？其他裝置寫入雲端的修改會被取代。`,
                run: () => void keepLocalVersion(),
            }}
            keepBoth={{
                label: "兩份都留（本機版另存為新行程）",
                confirmLabel: "兩份都留",
                confirmMessage: `確定兩份都留嗎？這台裝置的版本會另存成一個新行程，雲端的「${activeConflict.fileName}」則成為這趟行程的內容。`,
                run: () => void keepBothVersions(),
            }}
            disabled={gdriveSync.isSyncing}
        />
    </div>
{:else if sharedUpdate}
    <div class="mb-2.5">
        <!-- A received link has no second side to write back to, so `保留本機` settles the
             offer by recording what the sender published as seen: only their next change
             asks again. -->
        <VersionChoiceStrip
            message={
                sharedUpdateConflicts
                    ? `「${sharedUpdate.tripName}」的分享連結有新版本，這台裝置也改過，請選擇要保留哪一份。`
                    : `「${sharedUpdate.tripName}」的分享連結有新版本，要更新成對方的版本嗎？`
            }
            diff={sharedUpdateDiff}
            takeRemote={{
                label: "採用對方版本",
                confirmLabel: "採用對方",
                confirmMessage: sharedUpdateConflicts
                    ? `確定改用分享連結的「${sharedUpdate.tripName}」嗎？這台裝置的行程修改會被取代（清單勾選與打卡會保留），覆蓋前會先存一份備份。`
                    : `確定更新成分享連結的「${sharedUpdate.tripName}」嗎？清單勾選與打卡會保留，覆蓋前會先存一份備份。`,
                run: () => void handleTakeSharedUpdate(),
            }}
            keepLocal={{
                label: "保留本機版本",
                confirmLabel: "保留本機",
                confirmMessage:
                    "確定保留這台裝置的版本嗎？對方這次的修改不會套用，等他們下次再更新時會再問一次。",
                run: () => tripStore.keepLocalOverSharedUpdate(),
            }}
            keepBoth={
                sharedUpdateConflicts
                    ? {
                          label: "兩份都留（本機版另存為新行程）",
                          confirmLabel: "兩份都留",
                          confirmMessage: `確定兩份都留嗎？這台裝置的版本會另存成一個新行程，分享連結的「${sharedUpdate.tripName}」則成為這趟行程的內容。`,
                          run: () => void handleKeepBothShared(),
                      }
                    : undefined
            }
        />
    </div>
{/if}

<div class="mb-2.5">
    <ProfileManager
        activeTripName={activeTripName ?? "（尚未載入）"}
        {activeTripStartDate}
        {profiles}
        {onSwitchProfile}
        {onCreateProfile}
        {onDeleteProfile}
        onLoadCloudTrip={handleLoadFromCloud}
        onDeleteCloudTrip={(fileId) => tripStore.deleteCloudTrip(fileId)}
    />
</div>

<div class="mb-3">
    <TripRemotesCard
        tripId={activeTripId}
        {yamlInput}
        {yamlSnapshot}
        linkStale={yamlSnapshot ? tripStore.isLinkStale(activeTripId, yamlSnapshot) : false}
        isSharing={tripStore.isSharing}
        checkingSharedUpdate={tripStore.checkingSharedUpdate}
        sharedUpdate={
            sharedUpdate?.profileId === activeTripId ? { conflicts: sharedUpdateConflicts } : null
        }
        onLoginCloud={loginToCloud}
        onCheckCloud={checkCloudStatus}
        onReconcileCloud={reconcileCloudTrip}
        onShare={handleShareTrip}
        onRevokeShare={() => tripStore.revokeShareLink()}
        onSyncAll={handleSyncAll}
        onCheckSharedUpdate={() => tripStore.checkSharedTripForUpdates(onOpen, { manual: true })}
        onUntrackOrigin={() => tripStore.untrackSharedTrip(activeTripId)}
    />
</div>

<div class="flex flex-col gap-2.5 text-xs">
    <div class="flex flex-col gap-1.5">
        <div class="flex justify-between items-center">
            <label for="yaml-editor" class="font-bold text-text-primary">行程資料 (YAML)</label>
            <!-- 44px hot zones grown in-flow (no -mx), so adjacent ones cannot
                 overlap; the -mb is capped at the 6px gap so they stop short of
                 the textarea. -->
            <div class="flex gap-2 -mb-1.5">
                <button
                    onclick={selectAll}
                    class="text-[11px] font-bold text-accent min-w-[44px] min-h-[44px] flex items-center justify-center hover:underline cursor-pointer"
                >
                    全選
                </button>
                <button
                    onclick={() => copyToClipboard(yamlInput, "已複製編輯器中的 YAML")}
                    class="text-[11px] font-bold text-text-muted min-w-[44px] min-h-[44px] flex items-center justify-center gap-1 hover:text-accent cursor-pointer"
                >
                    <Copy size={12} aria-hidden="true" /> 複製
                </button>
            </div>
        </div>

        <!-- spellcheck/autocapitalize off because every YAML key is lower case: a phone
             keyboard would otherwise capitalise each line and red-underline every
             identifier. overscroll-contain stops a scroll that reaches the end of the
             textarea from chaining to the page and triggering pull-to-refresh. Height is
             viewport-relative so a small phone still gets a usable editor. -->
        <textarea
            id="yaml-editor"
            bind:value={yamlInput}
            oninput={markDraft}
            spellcheck="false"
            autocapitalize="off"
            class="w-full h-[45dvh] min-h-[240px] bg-well-deep border border-card-border rounded-xl p-3 font-mono text-xs text-text-primary outline-none focus:border-accent transition resize-none overflow-y-auto overscroll-contain leading-relaxed shadow-inner"
            placeholder="貼上你的 YAML 行程，或直接貼上分享連結…"
        ></textarea>

        {#if validationError}
            <div
                role="alert"
                class="p-3 bg-danger/10 border border-danger/30 rounded-xl text-danger text-xs flex items-start gap-2"
            >
                <TriangleAlert size={14} class="shrink-0 mt-0.5" aria-hidden="true" />
                <div class="flex-1 whitespace-pre-wrap">{validationError}</div>
            </div>
        {/if}

        <div class="flex items-center gap-2 mt-1">
            <button
                onclick={() => void save()}
                disabled={saving}
                aria-busy={saving}
                class="btn-primary flex-1 disabled:opacity-40 disabled:cursor-wait"
            >
                {saving ? "解析中…" : "儲存並解析"}
            </button>
            {#if yamlInput !== yamlSnapshot}
                <button onclick={discardDraft} class="btn-secondary active:scale-[0.98]">
                    放棄變更
                </button>
            {/if}
        </div>
    </div>

    <!-- The editor's share-link sniffing, the clear-to-default behaviour, and where the
         data goes. That last line, the share toasts and PrivacyPolicy.svelte are the
         places that say the itinerary leaves the device — keep them agreeing with what
         sync and the short link actually upload. -->
    <div
        class="text-[10px] text-text-muted leading-normal bg-well p-3 rounded-lg border border-line-faint"
    >
        <p class="flex items-center gap-1 font-bold text-text-primary text-xs">
            <Lightbulb size={12} class="shrink-0 text-accent" aria-hidden="true" />編輯器與匯入說明
        </p>
        <ul class="list-disc pl-4 mt-1.5 space-y-1.5">
            <li>
                貼上 YAML
                行程內容，或他人的分享連結，按「儲存並解析」即可匯入；原本的行程會留在下方的備份紀錄。
            </li>
            <li>
                要回到預設的
                <a
                    href="./itinerary.yaml"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="text-accent underline hover:text-text-primary transition"
                >
                    itinerary.yaml
                </a>，用最下方的「回復預設行程」。
            </li>
            <li>
                行程存在這台裝置上。產生分享連結時，行程會先在瀏覽器加密，只有密文上傳到短連結服務（不含個人勾選與打卡進度）；連線
                Google 雲端硬碟後，同步會把整份行程複製到你自己的 Drive。
            </li>
        </ul>
    </div>

    <div
        class="text-[10px] text-text-muted leading-normal bg-well p-3 rounded-lg border border-line-faint"
    >
        <p class="flex items-center gap-1 font-bold text-text-primary text-xs">
            <History size={12} class="shrink-0 text-accent" aria-hidden="true" />還原備份
        </p>
        {#if yamlBackups.length === 0}
            <p class="mt-1.5">尚無自動備份。覆蓋行程前會自動保留最近 5 份。</p>
        {:else}
            <ul class="mt-1.5 space-y-1.5">
                {#each yamlBackups as backup (backup.savedAt)}
                    {const tripName = $derived(tripNameFromYaml(backup.yaml))}
                    <li>
                        {#if confirmingBackupSavedAt === backup.savedAt}
                            <ConfirmBar
                                message={
                                    yamlInput !== yamlSnapshot
                                        ? `尚有未儲存的變更，還原備份將捨棄這些變更。確定還原「${tripName}」的備份嗎？`
                                        : `確定要還原「${tripName}」的備份嗎？`
                                }
                                confirmLabel="確定還原"
                                variant="accent"
                                onconfirm={() => executeRestore(backup.savedAt)}
                                oncancel={() => (confirmingBackupSavedAt = null)}
                            />
                        {:else}
                            <button
                                onclick={() => (confirmingBackupSavedAt = backup.savedAt)}
                                class="w-full min-h-[44px] flex items-center justify-between gap-2 px-3 rounded-lg bg-tint-1 border border-card-border text-[11px] text-text-secondary hover:text-accent hover:bg-tint-2 transition cursor-pointer"
                            >
                                <span class="flex items-center gap-2 min-w-0">
                                    <span class="font-mono text-text-muted shrink-0">
                                        {formatBackupTime(backup.savedAt)}
                                    </span>
                                    <span class="font-semibold text-text-primary truncate">
                                        {tripName}
                                    </span>
                                </span>
                                <span class="text-[10px] font-bold shrink-0">還原</span>
                            </button>
                        {/if}
                    </li>
                {/each}
            </ul>
        {/if}
    </div>

    {#if confirmingReset}
        <ConfirmBar
            message={
                yamlInput !== yamlSnapshot
                    ? "尚有未儲存的變更，回復預設將捨棄這些變更。確定清除自訂 YAML 並恢復為預設行程嗎？"
                    : "將清除自訂 YAML，並恢復為專案預設的行程。確定回復？"
            }
            confirmLabel="確定回復"
            onconfirm={handleReset}
            oncancel={() => (confirmingReset = false)}
        />
    {:else}
        <button
            type="button"
            onclick={() => (confirmingReset = true)}
            disabled={tripStore.isSharing || gdriveSync.isSyncing}
            class="w-full min-h-[44px] bg-tint-1 border border-card-border text-text-muted text-xs font-bold py-2.5 px-4 rounded-xl hover:text-danger hover:border-danger/40 hover:bg-danger/10 transition cursor-pointer disabled:opacity-40 disabled:cursor-wait"
        >
            回復預設行程
        </button>
    {/if}
</div>
