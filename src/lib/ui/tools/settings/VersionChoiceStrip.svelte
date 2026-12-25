<script lang="ts">
    /**
     * The decision strip for "two versions of this trip exist and only the user can choose".
     * Drive raises it when a sync finds both sides moved; a received share link raises it when
     * the sender published a newer version. One component because the choice is the same
     * choice — take theirs, keep ours, or keep both — and only the wording, optional diff, and
     * what each branch does differ.
     *
     * Every choice goes through a ConfirmBar first: each one overwrites something, and two of
     * them overwrite a version the user has not seen. The confirm label says what is about to
     * happen rather than repeating the button, which is why each choice carries both.
     *
     * `keepBoth` absent means there is no second version worth keeping — a cloud copy merely
     * newer than an untouched local one — and that button is left out rather than disabled.
     */
    import ConfirmBar from "$lib/ui/shared/ConfirmBar.svelte";
    import DiffView from "$lib/ui/shared/DiffView.svelte";
    import TriangleAlert from "@lucide/svelte/icons/triangle-alert";

    /** One way out of the conflict: what the button says, what the confirm asks, what it does. */
    interface Choice {
        label: string;
        confirmLabel: string;
        confirmMessage: string;
        run: () => void;
    }

    interface Props {
        /** Finished zh-TW, shown as the strip's own text and as its accessible name. */
        message: string;
        takeRemote: Choice;
        keepLocal: Choice;
        keepBoth?: Choice;
        /** Optional line diff shown behind a collapsible summary when the remote YAML is already on hand. */
        diff?: { base: string; proposed: string };
        disabled?: boolean;
    }

    let { message, takeRemote, keepLocal, keepBoth, diff, disabled = false }: Props = $props();

    let confirming = $state<Choice | null>(null);

    function commit(choice: Choice) {
        confirming = null;
        choice.run();
    }
</script>

{#if confirming}
    <ConfirmBar
        message={confirming.confirmMessage}
        confirmLabel={confirming.confirmLabel}
        onconfirm={() => commit(confirming!)}
        oncancel={() => (confirming = null)}
    />
{:else}
    <div
        role="alertdialog"
        aria-label={message}
        class="rounded-xl border border-danger/40 bg-danger/10 p-2.5"
    >
        <p class="flex items-start gap-1.5 text-[11px] font-medium text-danger leading-normal">
            <TriangleAlert size={14} class="shrink-0 mt-px" aria-hidden="true" />
            {message}
        </p>
        {#if diff}
            <div class="mt-2 rounded-lg bg-well px-2.5 border border-line-faint">
                <DiffView base={diff.base} proposed={diff.proposed} />
            </div>
        {/if}
        <div class="mt-2 flex gap-2">
            <button
                type="button"
                {disabled}
                onclick={() => (confirming = takeRemote)}
                class="btn-primary flex-1 disabled:opacity-40"
            >
                {takeRemote.label}
            </button>
            <button
                type="button"
                {disabled}
                onclick={() => (confirming = keepLocal)}
                class="btn-secondary flex-1 bg-tint-2 hover:bg-tint-3 disabled:opacity-40"
            >
                {keepLocal.label}
            </button>
        </div>
        {#if keepBoth}
            <!-- Full width below the pair rather than a third column, which would not fit a phone. -->
            <button
                type="button"
                {disabled}
                onclick={() => (confirming = keepBoth)}
                class="btn-secondary mt-2 w-full disabled:opacity-40"
            >
                {keepBoth.label}
            </button>
        {/if}
    </div>
{/if}
