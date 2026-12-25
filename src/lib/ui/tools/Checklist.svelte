<script lang="ts">
    import type { ChecklistItem } from "$lib/domain/trip";
    import RichText from "$lib/ui/shared/RichText.svelte";
    import Check from "@lucide/svelte/icons/check";
    import Plus from "@lucide/svelte/icons/plus";
    import Trash2 from "@lucide/svelte/icons/trash-2";
    import type { Component } from "svelte";

    interface Props {
        title: string;
        icon?: Component;
        items: ChecklistItem[];
        onToggle: (id: string) => void;
        onAdd: (text: string) => void;
        onDelete: (id: string) => void;
    }

    let { title, icon: TitleIcon, items, onToggle, onAdd, onDelete }: Props = $props();

    let newText = $state("");

    function submitNew(e: SubmitEvent) {
        e.preventDefault();
        const text = newText.trim();
        if (!text) return;
        onAdd(text);
        newText = "";
    }
</script>

<div class="panel rounded-2xl p-5 mb-5">
    <h3 class="text-base font-bold text-text-primary mb-4 flex items-center gap-2">
        {#if TitleIcon}<TitleIcon size={18} class="text-accent" aria-hidden="true" />{/if}
        {title}
    </h3>
    <ul class="space-y-1">
        {#each items as item (item._id ?? item.text)}
            <li class="flex items-start gap-3 border-b border-line last:border-b-0 group">
                <!-- A real <input> inside a <label>, not a <button role="checkbox">:
                     item text can contain links, and an <a> nested in a <button> is
                     invalid HTML. The label is what keeps the whole row a tap target
                     while a link inside it still works — do not shrink it back to
                     the 20px box. The row's vertical padding sits on the label, not
                     the <li>: padding out there is dead space no tap reaches, and it
                     left a one-line row 28px tall.

                     The handler reverts the DOM to `item.checked` before calling up.
                     The box is the one piece of state the browser owns, so a toggle
                     the parent declines would otherwise stay ticked with nothing left
                     to re-render it. -->
                <label class="flex items-start gap-3 flex-1 min-w-0 py-3 cursor-pointer">
                    <span class="relative flex-shrink-0 mt-0.5">
                        <input
                            type="checkbox"
                            checked={item.checked}
                            onchange={(e) => {
                                e.currentTarget.checked = item.checked ?? false;
                                onToggle(item._id!);
                            }}
                            class="
                                appearance-none w-5 h-5 rounded-md border-2 border-text-muted bg-tint-1 cursor-pointer transition-colors duration-200
                                {item.checked
                                ? 'border-positive bg-positive/15'
                                : 'group-hover:border-accent'}
                            "
                        />
                        {#if item.checked}
                            <Check
                                size={12}
                                class="stroke-positive stroke-[4] absolute inset-0 m-auto pointer-events-none"
                                aria-hidden="true"
                            />
                        {/if}
                    </span>
                    <span
                        class="
                            text-sm transition-colors duration-200 break-words
                            {item.checked
                            ? 'text-text-muted line-through'
                            : 'text-text-primary group-hover:text-accent'}
                        "
                    >
                        <RichText text={item.text} />
                    </span>
                </label>
                <button
                    onclick={() => onDelete(item._id!)}
                    aria-label="刪除項目"
                    class="text-text-muted hover:text-danger min-w-[44px] min-h-[44px] -mx-2.5 flex items-center justify-center flex-shrink-0 opacity-60 hover:opacity-100 transition cursor-pointer"
                >
                    <Trash2 size={16} aria-hidden="true" />
                </button>
            </li>
        {/each}
        {#if items.length === 0}
            <li class="text-xs text-text-muted py-3 text-center">尚無項目，於下方新增。</li>
        {/if}
    </ul>

    <form onsubmit={submitNew} class="flex items-center gap-2 mt-3">
        <input
            bind:value={newText}
            aria-label="{title} — 新增項目"
            autocomplete="off"
            placeholder="新增項目…"
            class="flex-1 min-w-0 min-h-[44px] bg-well-deep border border-card-border rounded-xl px-3 py-2 text-sm text-text-primary outline-none focus:border-accent transition"
        />
        <button
            type="submit"
            aria-label="新增項目"
            class="btn-primary shrink-0 min-w-[44px] px-0 disabled:opacity-40"
            disabled={!newText.trim()}
        >
            <Plus size={18} class="stroke-[3]" aria-hidden="true" />
        </button>
    </form>
</div>
