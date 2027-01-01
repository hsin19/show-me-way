<script lang="ts">
    import { splitDayDate } from "$lib/domain/utils";
    import Plane from "@lucide/svelte/icons/plane";

    // Only what a chip looks like — the row around it belongs to TabPager.

    interface Props {
        /** 0 is the trip-overview chip. */
        day: number;
        /** Empty for the overview chip, which has no date. */
        date?: string;
        active: boolean;
        isToday?: boolean;
        onSelect: (day: number) => void;
    }

    let { day, date = "", active, isToday = false, onSelect }: Props = $props();

    // One copy for both variants — they differ only in width — so the two chips
    // cannot drift apart.
    const SHAPE =
        "h-full flex flex-col items-center justify-center p-2 rounded-xl border transition duration-200 cursor-pointer";
    // Selection is a fill and today an accent edge — the outline that also marks the
    // current event and the current stay — so one chip can be both. The edge recolors
    // the chip's own border rather than adding a ring, which would draw a second line.
    let fill = $derived(active ? "bg-accent/15" : "bg-tint-1 hover:bg-tint-2");
    let edge = $derived(
        isToday ? "border-accent/50" : active ? "border-transparent" : "border-card-border",
    );
    let tone = $derived(`${fill} ${edge}`);

    // The weekday belongs on the date line, at the same size and weight: it is part
    // of the date, and next to the day number a bare `一`/`二`/`三` reads as a second digit.
    // 88px is what the widest pair ("04/04 六", 66.1px) needs inside p-2 — remeasure
    // before shrinking it.
    let parts = $derived(splitDayDate(date));
</script>

{#if day === 0}
    <button class="w-[56px] {SHAPE} {tone}" onclick={() => onSelect(0)}>
        <Plane size={15} class={active ? "text-accent" : "text-text-muted"} aria-hidden="true" />
        <span class="text-[11px] font-bold mt-1 {active ? 'text-accent' : 'text-text-secondary'}">
            總覽
        </span>
    </button>
{:else}
    <button
        data-day
        class="w-[88px] {SHAPE} {tone}"
        aria-current={isToday ? "date" : undefined}
        onclick={() => onSelect(day)}
    >
        {#if isToday}
            <span class="sr-only">今天</span>
        {/if}
        <span class="text-[11px] font-medium {active ? 'text-accent' : 'text-text-muted'}">
            DAY {String(day).padStart(2, "0")}
        </span>
        <span
            class="text-[15px] font-bold mt-0.5 whitespace-nowrap {active
                ? 'text-text-primary'
                : 'text-text-secondary'}"
        >
            {parts.mmdd}
            {parts.weekday}
        </span>
    </button>
{/if}
