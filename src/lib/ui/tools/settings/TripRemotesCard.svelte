<script lang="ts">
    // Unified remote-sync card for the active trip (git-style two remotes: personal Google Drive
    // as `origin`, plus either the published share link `share` or the received `upstream` link).
    // Keeping both remotes together in 行程管理 makes "where does this trip live outside this
    // device, and which side is behind?" answerable at a glance.

    import { buildShortShareUrl } from "$lib/domain/share";
    import { formatBackupTime } from "$lib/domain/utils";
    import { gdriveSync } from "$lib/stores/gdrive.svelte";
    import { shareLinks } from "$lib/stores/share-link.svelte";
    import { copyToClipboard } from "$lib/stores/toast.svelte";
    import { tripOrigins } from "$lib/stores/trip-origin.svelte";
    import ConfirmBar from "$lib/ui/shared/ConfirmBar.svelte";
    import ArrowLeftRight from "@lucide/svelte/icons/arrow-left-right";
    import Ban from "@lucide/svelte/icons/ban";
    import CloudAlert from "@lucide/svelte/icons/cloud-alert";
    import CloudDownload from "@lucide/svelte/icons/cloud-download";
    import CloudOff from "@lucide/svelte/icons/cloud-off";
    import CloudSync from "@lucide/svelte/icons/cloud-sync";
    import CloudUpload from "@lucide/svelte/icons/cloud-upload";
    import Copy from "@lucide/svelte/icons/copy";
    import RefreshCw from "@lucide/svelte/icons/refresh-cw";
    import Share2 from "@lucide/svelte/icons/share-2";
    import Unlink from "@lucide/svelte/icons/unlink";
    import UsersRound from "@lucide/svelte/icons/users-round";
    import { signInButton } from "./sign-in-button";

    interface Props {
        tripId: string;
        /** Live editor YAML, used to evaluate Drive actions (including unsaved editor edits). */
        yamlInput: string;
        /** Persisted canonical YAML, used to check whether Drive has unpushed edits. */
        yamlSnapshot: string;
        linkStale: boolean;
        isSharing: boolean;
        checkingSharedUpdate: boolean;
        sharedUpdate: { conflicts: boolean } | null;
        onLoginCloud: () => void | Promise<void>;
        onCheckCloud: () => void | Promise<void>;
        onReconcileCloud: () => void | Promise<void>;
        onShare: () => void | Promise<void>;
        onRevokeShare: () => void | Promise<void>;
        onSyncAll: () => void | Promise<void>;
        onCheckSharedUpdate: () => void | Promise<void>;
        onUntrackOrigin: () => void;
    }

    let {
        tripId,
        yamlInput,
        yamlSnapshot,
        linkStale,
        isSharing,
        checkingSharedUpdate,
        sharedUpdate,
        onLoginCloud,
        onCheckCloud,
        onReconcileCloud,
        onShare,
        onRevokeShare,
        onSyncAll,
        onCheckSharedUpdate,
        onUntrackOrigin,
    }: Props = $props();

    let confirmingRevoke = $state(false);
    let confirmingUntrack = $state(false);

    let cloudAction = $derived(gdriveSync.cloudActionFor(tripId, yamlInput));

    let cloudRow = $derived.by(() => {
        const action = cloudAction;
        switch (action.kind) {
            case "connecting":
                return {
                    icon: CloudSync,
                    iconClass: "animate-spin text-accent",
                    status: "正在連線 Google 雲端硬碟…",
                    statusClass: "text-text-muted",
                    btnText: "連線中",
                    label: "連線 Google 雲端硬碟中…",
                    disabled: true,
                    primary: false,
                    run: null,
                };
            case "busy": {
                const icon =
                    action.phase === "pushing"
                        ? CloudUpload
                        : action.phase === "pulling"
                          ? CloudDownload
                          : CloudSync;
                const label =
                    action.phase === "pushing"
                        ? "正在上傳到 Google Drive…"
                        : action.phase === "pulling"
                          ? "正在從 Google Drive 下載…"
                          : "正在比對雲端版本…";
                const btnText =
                    action.phase === "pushing"
                        ? "上傳中"
                        : action.phase === "pulling"
                          ? "下載中"
                          : "比對中";
                return {
                    icon,
                    iconClass: "animate-spin text-accent",
                    status: label,
                    statusClass: "text-text-muted",
                    btnText,
                    label,
                    disabled: true,
                    primary: false,
                    run: null,
                };
            }
            case "conflict":
                return {
                    icon: CloudAlert,
                    iconClass: "text-danger",
                    status: "雲端與本機都有修改，請先在上方處理",
                    statusClass: "text-danger font-semibold",
                    btnText: "待處理",
                    label: "請先在上方解決雲端衝突",
                    disabled: true,
                    primary: false,
                    run: null,
                };
            case "login": {
                const signIn = signInButton("登入 Google 雲端硬碟");
                return {
                    icon: signIn.busy ? CloudSync : CloudOff,
                    iconClass: signIn.busy ? "animate-spin text-accent" : "text-text-muted",
                    status: signIn.disabled ? signIn.label : "登入後可跨裝置備份與同步",
                    statusClass: "text-text-muted",
                    btnText: signIn.busy ? "準備中" : signIn.disabled ? "離線" : "登入",
                    label: signIn.label,
                    disabled: signIn.disabled,
                    primary: false,
                    run: signIn.disabled ? null : onLoginCloud,
                };
            }
            case "upload":
                return {
                    icon: CloudUpload,
                    iconClass: action.overwrite ? "text-accent" : "text-text-muted",
                    status: action.overwrite ? "有本機修改尚未上傳" : "尚未備份到雲端",
                    statusClass: action.overwrite ? "text-accent font-semibold" : "text-text-muted",
                    btnText: action.overwrite ? "上傳" : "上傳備份",
                    label: action.overwrite
                        ? "上傳本機異動到 Google Drive (覆蓋雲端版本)"
                        : "上傳此行程至 Google Drive (建立新檔案)",
                    disabled: false,
                    primary: action.overwrite,
                    run: onReconcileCloud,
                };
            case "download":
                return {
                    icon: CloudDownload,
                    iconClass: "text-accent",
                    status: "雲端有新版本可下載",
                    statusClass: "text-accent font-semibold",
                    btnText: "下載",
                    label: "下載雲端最新版本 (覆蓋本機)",
                    disabled: false,
                    primary: true,
                    run: onReconcileCloud,
                };
            case "check": {
                const listState = gdriveSync.cloudListState;
                const confirmedSynced =
                    listState === "ready" && gdriveSync.boundFileIdsFor([tripId]).size > 0;
                const status =
                    listState === "loading"
                        ? "正在檢查雲端狀態…"
                        : confirmedSynced
                          ? "已與雲端同步"
                          : listState === "ready"
                            ? "雲端找不到對應檔案，點比對確認"
                            : "尚未確認雲端最新狀態";
                return {
                    icon: CloudSync,
                    iconClass:
                        listState === "loading"
                            ? "animate-spin text-accent"
                            : confirmedSynced
                              ? "text-accent"
                              : "text-text-muted",
                    status,
                    statusClass: "text-text-muted",
                    btnText: "比對",
                    label: "同步行程 (比對本地與雲端內容差異)",
                    disabled: false,
                    primary: false,
                    run: onCheckCloud,
                };
            }
        }
    });

    let origin = $derived(tripOrigins.forTrip(tripId));
    let originLink = $derived(tripOrigins.linkFor(tripId));

    let shareLink = $derived(shareLinks.forTrip(tripId));
    let shareLinkUrl = $derived(shareLink ? buildShortShareUrl(shareLink.id, shareLink.key) : null);

    // Offer a single tap when both remotes have pending outbound edits and neither is blocked.
    let canSyncAll = $derived(
        linkStale &&
            !!yamlSnapshot &&
            gdriveSync.hasUnpushedEdits(tripId, yamlSnapshot) &&
            !gdriveSync.isSyncing &&
            !isSharing,
    );

    function confirmRevoke() {
        confirmingRevoke = false;
        void onRevokeShare();
    }

    function confirmUntrack() {
        confirmingUntrack = false;
        onUntrackOrigin();
    }
</script>

<section class="panel rounded-xl p-3.5 text-xs">
    <div class="flex items-center justify-between gap-2 mb-2.5">
        <h3 class="text-xs font-bold text-text-primary flex items-center gap-1.5">
            <ArrowLeftRight size={14} class="shrink-0 text-accent" aria-hidden="true" />同步與分享
        </h3>
        {#if canSyncAll}
            <button
                type="button"
                onclick={() => void onSyncAll()}
                class="min-h-[44px] -my-2.5 px-3 rounded-lg bg-accent text-accent-contrast text-[11px] font-bold hover:opacity-90 active:scale-[0.98] transition cursor-pointer"
            >
                全部同步
            </button>
        {/if}
    </div>

    <div class="space-y-2.5">
        <div
            class="rounded-lg bg-well border border-line-faint p-2.5 flex items-center justify-between gap-2"
        >
            <div class="min-w-0 flex items-start gap-2">
                <cloudRow.icon
                    size={15}
                    class="shrink-0 mt-0.5 {cloudRow.iconClass}"
                    aria-hidden="true"
                />
                <div class="min-w-0">
                    <div class="font-bold text-text-primary">Google Drive</div>
                    <p class="text-[11px] leading-snug mt-0.5 {cloudRow.statusClass}">
                        {cloudRow.status}
                    </p>
                </div>
            </div>
            <button
                type="button"
                disabled={cloudRow.disabled}
                onclick={() => void cloudRow.run?.()}
                aria-label={cloudRow.label}
                title={cloudRow.label}
                class="{cloudRow.primary
                    ? 'btn-primary'
                    : 'btn-secondary'} shrink-0 px-3 text-[11px] disabled:opacity-40"
            >
                {cloudRow.btnText}
            </button>
        </div>

        {#if origin}
            <div class="rounded-lg bg-well border border-line-faint p-2.5">
                <div class="flex items-start justify-between gap-2">
                    <div class="min-w-0 flex items-start gap-2">
                        <UsersRound
                            size={15}
                            class="shrink-0 mt-0.5 text-accent"
                            aria-hidden="true"
                        />
                        <div class="min-w-0">
                            <div class="font-bold text-text-primary">分享來源</div>
                            <p
                                class="
                                    text-[11px] leading-snug mt-0.5 {sharedUpdate
                                    ? sharedUpdate.conflicts
                                        ? 'text-danger font-semibold'
                                        : 'text-accent font-semibold'
                                    : 'text-text-muted'}
                                "
                            >
                                {#if sharedUpdate}
                                    {const nextStep = $derived(
                                        cloudAction.kind === "conflict"
                                            ? "請先處理雲端衝突"
                                            : "請先在上方處理",
                                    )}
                                    {sharedUpdate.conflicts
                                        ? `對方有新版本且本機也改過，${nextStep}`
                                        : `對方有新版本，${nextStep}`}
                                {:else if originLink}
                                    追蹤中・開啟或回前景會自動檢查更新
                                {:else}
                                    來自單次分享連結，無法自動檢查更新
                                {/if}
                            </p>
                        </div>
                    </div>
                    {#if originLink}
                        <button
                            type="button"
                            onclick={() => void onCheckSharedUpdate()}
                            disabled={checkingSharedUpdate}
                            aria-busy={checkingSharedUpdate}
                            class="btn-secondary shrink-0 px-3 text-[11px] disabled:opacity-40 disabled:cursor-wait"
                        >
                            <RefreshCw
                                size={12}
                                class={checkingSharedUpdate ? "animate-spin" : ""}
                                aria-hidden="true"
                            />
                            {checkingSharedUpdate ? "檢查中…" : "檢查更新"}
                        </button>
                    {/if}
                </div>

                {#if confirmingUntrack}
                    <div class="mt-2">
                        <ConfirmBar
                            message="停止追蹤後，這趟行程會保留在本機，但之後不會再收到對方的更新通知。確定停止追蹤？"
                            confirmLabel="確定停止"
                            onconfirm={confirmUntrack}
                            oncancel={() => (confirmingUntrack = false)}
                        />
                    </div>
                {:else}
                    <button
                        type="button"
                        onclick={() => (confirmingUntrack = true)}
                        class="w-full min-h-[44px] mt-2 flex items-center justify-center gap-1 rounded-lg text-[11px] font-bold text-text-muted hover:text-danger hover:bg-danger/10 transition cursor-pointer"
                    >
                        <Unlink size={12} class="shrink-0" aria-hidden="true" /> 停止追蹤
                    </button>
                {/if}
            </div>
        {/if}

        {#if !origin || (shareLink && shareLinkUrl)}
            <div class="rounded-lg bg-well border border-line-faint p-2.5">
                <div class="flex items-start gap-2">
                    <Share2
                        size={15}
                        class="shrink-0 mt-0.5 {shareLink ? 'text-accent' : 'text-text-muted'}"
                        aria-hidden="true"
                    />
                    <div class="min-w-0 flex-1">
                        <div class="flex items-center justify-between gap-2">
                            <span class="font-bold text-text-primary">分享連結</span>
                            {#if shareLink && shareLinkUrl}
                                <span
                                    class="text-[10px] font-bold {linkStale
                                        ? 'text-accent'
                                        : 'text-text-muted'}"
                                >
                                    {linkStale ? "尚未更新" : "已是最新"}
                                </span>
                            {/if}
                        </div>
                        {#if shareLink && shareLinkUrl}
                            <p class="text-[11px] text-text-muted leading-snug mt-0.5">
                                建立於 {formatBackupTime(shareLink.createdAt)}，最後更新 {formatBackupTime(
                                    shareLink.updatedAt,
                                )}{shareLink.expiresAt
                                    ? `，有效至 ${shareLink.expiresAt.slice(0, 10)}`
                                    : ""}。
                            </p>
                        {:else}
                            <p class="text-[11px] text-text-muted leading-snug mt-0.5">
                                尚未建立・建立後會得到一條加密短連結，之後每次分享都會更新同一條連結。
                            </p>
                        {/if}
                    </div>
                </div>

                {#if shareLink && shareLinkUrl}
                    <div class="grid grid-cols-2 gap-2 mt-2">
                        <button
                            type="button"
                            onclick={() => void onShare()}
                            disabled={isSharing}
                            aria-busy={isSharing}
                            class="
                                w-full min-h-[44px] flex items-center justify-center gap-1 px-1.5 rounded-lg text-[11px] font-bold transition cursor-pointer text-center disabled:opacity-40 disabled:cursor-wait {linkStale
                                ? 'bg-accent text-accent-contrast hover:opacity-90'
                                : 'bg-accent/10 text-accent hover:bg-accent/15'}
                            "
                        >
                            <RefreshCw size={12} class="shrink-0" aria-hidden="true" /> 更新分享連結
                        </button>
                        <button
                            type="button"
                            onclick={() => copyToClipboard(shareLinkUrl, "已複製分享連結")}
                            class="w-full min-h-[44px] flex items-center justify-center gap-1.5 px-2 rounded-lg bg-tint-1 border border-card-border text-[11px] font-bold text-text-secondary hover:text-accent hover:bg-tint-2 transition cursor-pointer text-center"
                        >
                            <Copy size={12} class="shrink-0" aria-hidden="true" /> 複製分享連結
                        </button>
                    </div>
                    {#if confirmingRevoke}
                        <div class="mt-2">
                            <ConfirmBar
                                message="撤銷後會刪除短連結服務上的加密內容，所有拿到這條連結或 QR code 的人都無法再開啟。確定撤銷？"
                                confirmLabel="確定撤銷"
                                onconfirm={confirmRevoke}
                                oncancel={() => (confirmingRevoke = false)}
                            />
                        </div>
                    {:else}
                        <button
                            type="button"
                            onclick={() => (confirmingRevoke = true)}
                            disabled={isSharing}
                            class="w-full min-h-[44px] mt-2 flex items-center justify-center gap-1 rounded-lg text-[11px] font-bold text-text-muted hover:text-danger hover:bg-danger/10 transition cursor-pointer disabled:opacity-40"
                        >
                            <Ban size={12} class="shrink-0" aria-hidden="true" /> 撤銷分享連結
                        </button>
                    {/if}
                {:else}
                    <button
                        type="button"
                        onclick={() => void onShare()}
                        disabled={isSharing}
                        aria-busy={isSharing}
                        class="w-full min-h-[44px] mt-2 flex items-center justify-center gap-1 px-1.5 rounded-lg bg-accent/10 text-[11px] font-bold text-accent hover:bg-accent/15 transition cursor-pointer text-center disabled:opacity-40 disabled:cursor-wait"
                    >
                        <Share2 size={12} class="shrink-0" aria-hidden="true" /> 建立分享連結
                    </button>
                {/if}
            </div>
        {/if}
    </div>
</section>
