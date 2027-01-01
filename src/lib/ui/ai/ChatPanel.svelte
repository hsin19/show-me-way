<script lang="ts">
    import { applyItineraryEdits } from "$lib/domain/itinerary-edits";
    import type { TripData } from "$lib/domain/trip";
    import { buildItineraryContext, loadGeminiApiKey } from "$lib/infra/http/gemini";
    import { aiChat, type UiMessage } from "$lib/stores/ai-chat.svelte";
    import { createModelPicker } from "$lib/stores/gemini-models.svelte";
    import DiffView from "$lib/ui/shared/DiffView.svelte";
    import { edgeFade } from "$lib/ui/shared/edge-fade";
    import RichText from "$lib/ui/shared/RichText.svelte";
    import Check from "@lucide/svelte/icons/check";
    import ChevronDown from "@lucide/svelte/icons/chevron-down";
    import KeyRound from "@lucide/svelte/icons/key-round";
    import Loader2 from "@lucide/svelte/icons/loader-2";
    import RefreshCw from "@lucide/svelte/icons/refresh-cw";
    import Send from "@lucide/svelte/icons/send";
    import Settings from "@lucide/svelte/icons/settings";
    import Sparkles from "@lucide/svelte/icons/sparkles";
    import Square from "@lucide/svelte/icons/square";
    import SquarePen from "@lucide/svelte/icons/square-pen";
    import TriangleAlert from "@lucide/svelte/icons/triangle-alert";
    import WandSparkles from "@lucide/svelte/icons/wand-sparkles";
    import { tick } from "svelte";

    interface Props {
        tripData: TripData;
        /** Returns whether the edit actually took; false leaves the card unapplied. */
        onApplyEdit: (yaml: string) => boolean;
        onOpenAppSettings?: () => void;
    }

    let { tripData, onApplyEdit, onOpenAppSettings }: Props = $props();

    $effect.pre(() => {
        aiChat.bindTrip(tripData.trip.id);
    });

    // Mirrors the stored key as a rune, so saving or clearing it in `App 設定` is
    // reflected here without a reload.
    let apiKey = $state<string | null>(loadGeminiApiKey());

    // The same helper `App 設定`'s picker runs on, so the two cannot disagree about
    // which model is default.
    const modelPicker = createModelPicker(() => apiKey);

    let scrollEl = $state<HTMLDivElement>();
    let composerEl = $state<HTMLTextAreaElement>();

    // Grows with the text up to ~5 lines, then scrolls — Enter inserts a newline
    // here, so a multi-line question has to stay readable while it is typed.
    $effect(() => {
        const el = composerEl;
        if (!el) return;
        void aiChat.input;
        el.style.height = "auto";
        el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
    });

    // Ticks only while a turn is in flight, for the waiting bubble's count of seconds — the
    // one sign that a slow model is still being waited on rather than stuck.
    let now = $state(Date.now());
    $effect(() => {
        if (!aiChat.isSending) return;
        now = Date.now();
        const timer = setInterval(() => (now = Date.now()), 1000);
        return () => clearInterval(timer);
    });
    let waited = $derived(
        aiChat.sentAt === null ? 0 : Math.max(0, Math.floor((now - aiChat.sentAt) / 1000)),
    );

    const QUICK_PROMPTS = [
        { label: "在地美食推薦", icon: "🍽️", text: "推薦這趟行程當地的必吃美食與口袋名單" },
        { label: "檢查行程節奏", icon: "⏱️", text: "幫我檢查各天景點的時間安排是否過於緊湊" },
        { label: "整理住宿資訊", icon: "🏨", text: "整理這次旅程的所有飯店住宿點與退房時間" },
        { label: "雨天備案景點", icon: "🌧️", text: "提供幾項適合當作雨天備案的室內景點建議" },
    ];

    async function triggerSend(promptText: string) {
        if (!apiKey) return;
        // Snapshotted, not re-read later: this is what the model edits against, and
        // what its diff must keep being compared to once another edit is applied.
        const sending = aiChat.send(
            promptText,
            apiKey,
            modelPicker.activeModel,
            buildItineraryContext(tripData),
        );
        await scrollToBottom();
        await sending;
        await scrollToBottom();
    }

    async function send(e: SubmitEvent) {
        e.preventDefault();
        await triggerSend(aiChat.input);
    }

    // Enter inserts a newline, so desktop needs some way to send.
    function onComposerKeydown(e: KeyboardEvent) {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void triggerSend(aiChat.input);
        }
    }

    async function scrollToBottom() {
        await tick();
        scrollEl?.scrollTo({ top: scrollEl.scrollHeight, behavior: "smooth" });
    }

    // The card only turns `已套用` on App's `true` — it revalidates, and can refuse.
    function applyEdit(message: UiMessage) {
        if (!message.edits || message.editApplied) return;
        // Re-run on the trip as it is now, not the snapshot the diff was drawn from: a check-in,
        // a ticked item or another suggestion applied since then stays.
        let yaml: string;
        try {
            yaml = applyItineraryEdits(buildItineraryContext(tripData), message.edits);
        } catch (e) {
            message.applyError = `行程在這則建議之後改過，這些修改對不上了。${e instanceof Error ? e.message : ""}`;
            return;
        }
        message.applyError = undefined;
        if (onApplyEdit(yaml)) message.editApplied = true;
    }
</script>

<div class="h-full flex flex-col">
    {#if !apiKey}
        <div class="flex-1 overflow-y-auto overscroll-contain flex items-center justify-center p-5">
            <div class="max-w-md w-full panel rounded-2xl p-6 text-center space-y-4">
                <div
                    class="w-12 h-12 rounded-full bg-accent/15 text-accent flex items-center justify-center mx-auto"
                >
                    <KeyRound size={24} aria-hidden="true" />
                </div>
                <div class="space-y-1">
                    <h2 class="text-lg font-extrabold text-text-primary tracking-tight">
                        尚未設定 AI 金鑰
                    </h2>
                    <p class="text-xs text-text-secondary leading-relaxed">
                        使用 AI 行程小幫手查詢或編輯行程前，請先至 App 設定填寫你的 Google Gemini
                        API 金鑰。
                    </p>
                </div>
                {#if onOpenAppSettings}
                    <button
                        type="button"
                        onclick={onOpenAppSettings}
                        class="btn-primary w-full gap-2"
                    >
                        <Settings size={16} aria-hidden="true" />
                        前往 App 設定
                    </button>
                {/if}
            </div>
        </div>
    {:else if modelPicker.error}
        <!-- Blocking, not a banner over a live composer: the models call hits the
             same host as the chat, so if it failed, sending would fail too. `重試` is
             offered because the cause may be a network blip, which would otherwise
             dead-end on a settings page with nothing wrong to fix. -->
        <div
            role="alert"
            class="flex-1 overflow-y-auto overscroll-contain flex items-center justify-center p-5"
        >
            <div class="max-w-md w-full panel rounded-2xl p-6 text-center space-y-4">
                <div
                    class="w-12 h-12 rounded-full bg-danger/15 text-danger flex items-center justify-center mx-auto"
                >
                    <TriangleAlert size={24} aria-hidden="true" />
                </div>
                <div class="space-y-1">
                    <h2 class="text-lg font-extrabold text-text-primary tracking-tight">
                        AI 金鑰無法使用
                    </h2>
                    <p class="text-xs text-text-secondary leading-relaxed whitespace-pre-line">
                        {modelPicker.error}
                    </p>
                </div>
                <div class="space-y-2">
                    {#if onOpenAppSettings}
                        <button
                            type="button"
                            onclick={onOpenAppSettings}
                            class="btn-primary w-full gap-2"
                        >
                            <Settings size={16} aria-hidden="true" />
                            前往 App 設定
                        </button>
                    {/if}
                    <button
                        type="button"
                        onclick={() => modelPicker.retry()}
                        disabled={modelPicker.loading}
                        class="btn-secondary w-full gap-2 active:scale-[0.98] disabled:opacity-40"
                    >
                        {#if modelPicker.loading}
                            <Loader2 size={16} class="animate-spin" aria-hidden="true" />
                        {:else}
                            <RefreshCw size={16} aria-hidden="true" />
                        {/if}
                        重試
                    </button>
                </div>
            </div>
        </div>
    {:else}
        <div
            class="shrink-0 px-5 pt-[calc(16px+var(--safe-top))] pb-3 border-b border-line flex items-center justify-between gap-3"
        >
            <h2
                class="text-lg font-extrabold text-text-primary tracking-tight flex items-center gap-2 min-w-0"
            >
                <Sparkles size={20} class="text-accent shrink-0" aria-hidden="true" /><span
                    class="truncate"
                >
                    AI 助手
                </span>
            </h2>
            <div class="flex items-center gap-2 shrink-0">
                <!-- appearance-none because WebKit ignores min-height and vertical padding on a
                     native select: on the installed iOS PWA it stayed 20px tall. The chevron
                     the native control would draw is drawn here instead. A .btn-secondary, as
                     the overview's `切換行程` is; the list it opens is still the native one. -->
                <div class="relative max-w-[10rem]">
                    <select
                        bind:value={modelPicker.selected}
                        disabled={modelPicker.loading}
                        aria-label="選擇 AI 模型"
                        class="btn-secondary block appearance-none w-full pr-8 outline-none focus:border-accent disabled:opacity-50"
                    >
                        {#if modelPicker.list.length === 0}
                            <option value={modelPicker.selected}>
                                {modelPicker.selected ||
                                    (modelPicker.loading ? "載入模型中…" : "自動選擇")}
                            </option>
                        {:else}
                            {#each modelPicker.list as m (m.id)}
                                <option value={m.id}>{m.displayName}</option>
                            {/each}
                        {/if}
                    </select>
                    <ChevronDown
                        size={13}
                        class="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-text-muted"
                        aria-hidden="true"
                    />
                </div>
                <!-- 44px hot zones butted together and pulled into the header's padding: the
                     icons sit as close as the touch targets allow, and the last one lines up
                     with the edge the title starts from. -->
                <div class="flex items-center -mr-3">
                    <button
                        type="button"
                        onclick={() => aiChat.reset()}
                        disabled={aiChat.isSending || aiChat.messages.length === 0}
                        aria-label="開新對話"
                        title="開新對話"
                        class="text-text-muted hover:text-accent transition cursor-pointer flex items-center justify-center min-w-[44px] min-h-[44px] rounded-lg disabled:opacity-40 disabled:cursor-default"
                    >
                        <SquarePen size={18} aria-hidden="true" />
                    </button>
                    {#if onOpenAppSettings}
                        <button
                            onclick={onOpenAppSettings}
                            aria-label="前往 App 設定管理 AI 金鑰"
                            title="前往 App 設定管理 AI 金鑰"
                            class="text-text-muted hover:text-accent transition cursor-pointer flex items-center justify-center min-w-[44px] min-h-[44px] rounded-lg"
                        >
                            <Settings size={18} aria-hidden="true" />
                        </button>
                    {/if}
                </div>
            </div>
        </div>
        <!-- A thread kept from an earlier visit opens where it left off: at its latest message. -->
        <div
            bind:this={scrollEl}
            {@attach (node) => {
                node.scrollTop = node.scrollHeight;
            }}
            class="flex-1 min-h-0 overflow-y-auto overscroll-contain px-5 py-4"
        >
            <div class="max-w-3xl mx-auto w-full space-y-3">
                {#if aiChat.messages.length === 0}
                    <div class="text-center text-text-muted text-sm py-10">
                        <Sparkles
                            size={28}
                            class="text-text-muted mx-auto mb-3"
                            aria-hidden="true"
                        />
                        <p>試著問問看，或直接用說的編輯行程：</p>
                        <p class="mt-1 text-text-secondary">「第二天的行程是什麼？」</p>
                        <p class="text-text-secondary">「幫我在第三天下午加一個咖啡廳」</p>
                        <p class="text-text-secondary">「把待辦加上『換日幣』」</p>
                    </div>
                {/if}
                {#each aiChat.messages as message, i (i)}
                    <div class="flex {message.role === 'user' ? 'justify-end' : 'justify-start'}">
                        <!-- The model's reply is Markdown it wrote; the user's own text is shown as typed. -->
                        <div
                            class="
                                max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed break-words
                                {message.role === 'user'
                                ? 'bg-accent text-accent-contrast font-medium whitespace-pre-wrap'
                                : 'panel text-text-primary'}
                            "
                        >
                            {#if message.role === "user"}
                                {message.content}
                            {:else}
                                <RichText text={message.content} />
                            {/if}
                        </div>
                    </div>
                    {#if message.editError}
                        <div class="flex justify-start">
                            <div
                                class="max-w-[85%] flex items-start gap-1.5 text-xs text-danger bg-danger/10 border border-danger/20 p-2.5 rounded-lg"
                            >
                                <TriangleAlert
                                    size={14}
                                    class="shrink-0 mt-px"
                                    aria-hidden="true"
                                />
                                <span>AI 給的修改無法套用。{message.editError}</span>
                            </div>
                        </div>
                    {:else if message.editYaml}
                        <div class="flex justify-start">
                            <div
                                class="max-w-[85%] w-full rounded-2xl border border-accent/25 bg-accent/8 p-3 space-y-2.5"
                            >
                                <div
                                    class="flex items-center gap-1.5 text-xs font-semibold text-accent"
                                >
                                    <WandSparkles size={14} aria-hidden="true" />AI 建議修改行程
                                </div>
                                <DiffView
                                    base={message.baseYaml ?? ""}
                                    proposed={message.editYaml}
                                />
                                {#if message.editApplied}
                                    <div
                                        class="flex items-center gap-1.5 text-xs font-semibold text-positive"
                                    >
                                        <Check size={14} aria-hidden="true" />已套用變更
                                    </div>
                                {:else if message.applyError}
                                    <div
                                        role="alert"
                                        class="flex items-start gap-1.5 text-xs text-danger"
                                    >
                                        <TriangleAlert
                                            size={14}
                                            class="shrink-0 mt-px"
                                            aria-hidden="true"
                                        />
                                        <span>{message.applyError}</span>
                                    </div>
                                {:else}
                                    <button
                                        onclick={() => applyEdit(message)}
                                        class="btn-primary w-full"
                                    >
                                        套用變更
                                    </button>
                                    <p class="text-[11px] text-text-muted leading-relaxed">
                                        套用前會自動備份目前行程，可在設定中還原。
                                    </p>
                                {/if}
                            </div>
                        </div>
                    {/if}
                {/each}
                {#if aiChat.isSending}
                    <div class="flex justify-start">
                        <div
                            class="panel rounded-2xl px-3.5 py-2.5 text-xs text-text-secondary flex items-center gap-2"
                        >
                            <Loader2 size={16} class="animate-spin shrink-0" aria-hidden="true" />
                            <span>
                                {aiChat.status ?? "等待回覆中"}…{waited > 0 ? ` ${waited} 秒` : ""}
                            </span>
                        </div>
                    </div>
                {/if}
                {#if aiChat.errorText}
                    <div
                        role="alert"
                        class="text-xs text-danger bg-danger/10 border border-danger/20 p-2.5 rounded-lg space-y-2"
                    >
                        <div class="flex items-start gap-1.5">
                            <TriangleAlert size={14} class="shrink-0 mt-px" aria-hidden="true" />
                            <span class="whitespace-pre-line">{aiChat.errorText}</span>
                        </div>
                        <button
                            type="button"
                            disabled={!aiChat.input.trim() || aiChat.isSending}
                            onclick={() => triggerSend(aiChat.input)}
                            class="flex items-center gap-1.5 font-bold text-danger hover:opacity-80 transition cursor-pointer disabled:opacity-40"
                        >
                            <RefreshCw size={12} aria-hidden="true" />重試
                        </button>
                    </div>
                {/if}
            </div>
        </div>
        <!-- No border-t: the quick prompt chips now lead this block, and a rule
             running straight across them read as a stray line rather than as the
             edge of the composer. -->
        <div class="shrink-0 px-5 pb-4 pt-2">
            <div class="max-w-3xl mx-auto w-full">
                <!-- The padding is room for the focus ring inside the scrollport,
                     not spacing — see TabPager for why a horizontal scrollport
                     clips vertically. pb-2 covers the bottom; -mt-1.5 pulls the
                     top's pt-1.5 back so nothing moves. -->
                <div
                    class="-mt-1.5 pt-1.5 pb-2 overflow-x-auto no-scrollbar edge-fade"
                    data-swipe-ignore
                    {@attach edgeFade}
                >
                    <div class="flex gap-2">
                        {#each QUICK_PROMPTS as p (p.label)}
                            <button
                                type="button"
                                disabled={aiChat.isSending}
                                onclick={() => triggerSend(p.text)}
                                class="btn-secondary flex-none disabled:opacity-50"
                            >
                                <span>{p.icon}</span>
                                <span>{p.label}</span>
                            </button>
                        {/each}
                    </div>
                </div>

                <form onsubmit={send} class="flex items-end gap-2">
                    <textarea
                        bind:this={composerEl}
                        bind:value={aiChat.input}
                        onkeydown={onComposerKeydown}
                        aria-label="輸入問題"
                        autocomplete="off"
                        rows="1"
                        enterkeyhint="enter"
                        placeholder="詢問或用說的編輯行程…"
                        disabled={aiChat.isSending}
                        class="flex-1 min-w-0 min-h-[44px] resize-none bg-well-deep border border-card-border rounded-xl px-3 py-2.5 text-sm text-text-primary outline-none focus:border-accent transition disabled:opacity-50"
                    ></textarea>
                    {#if aiChat.isSending}
                        <button
                            type="button"
                            onclick={() => aiChat.abort()}
                            aria-label="中止回覆"
                            title="中止回覆"
                            class="btn-secondary shrink-0 min-w-[44px] px-0 bg-tint-2 text-text-primary active:scale-[0.98]"
                        >
                            <Square size={14} class="fill-current" aria-hidden="true" />
                        </button>
                    {:else}
                        <button
                            type="submit"
                            aria-label="送出"
                            disabled={!aiChat.input.trim()}
                            class="btn-primary shrink-0 min-w-[44px] px-0 disabled:opacity-40"
                        >
                            <Send size={18} class="stroke-[2.5]" aria-hidden="true" />
                        </button>
                    {/if}
                </form>
            </div>
        </div>
    {/if}
</div>
