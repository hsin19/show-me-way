// Separates a trip's shared itinerary content from per-person progress (`todo[].checked`,
// `packing[].checked`, and the `status` check-in on `days[].timeline[]` and `trip.hotels[]`,
// which share one event shape). A trip shared with family carries
// only the itinerary — never the sender's packing ticks — and a recipient ticking their
// own checklist or checking off stops does not diverge from the sender's link or lose
// those ticks when taking an update.

import {
    serializeToYaml,
    type TripData,
    validateYaml,
} from "./trip";
import { yamlFingerprint } from "./utils";

/**
 * A copy of `data` with every per-person progress mark cleared: checklist `checked` flags
 * and event `status` check-ins. Used both when publishing a share link (so recipients start
 * clean) and when measuring whether shared itinerary content changed.
 */
export function stripPersonalProgress(data: TripData): TripData {
    // JSON, not structuredClone: `data` may be a Svelte `$state` proxy in the browser.
    const clean = JSON.parse(JSON.stringify(data)) as TripData;
    for (const item of clean.todo) delete item.checked;
    for (const item of clean.packing) delete item.checked;
    for (const day of clean.days) {
        for (const event of day.timeline) delete event.status;
    }
    for (const hotel of clean.trip.hotels) delete hotel.status;
    return clean;
}

/** Canonical YAML ready to leave the device through a share link — personal progress stripped. */
export function serializeSharedYaml(data: TripData): string {
    return serializeToYaml(stripPersonalProgress(data));
}

/**
 * Fingerprint of `yaml`'s shared itinerary content alone (personal progress ignored).
 * Falls back to `yamlFingerprint(yaml)` if `yaml` fails validation so callers reading
 * untrusted storage never throw.
 */
export function sharedYamlFingerprint(yaml: string): string {
    try {
        return yamlFingerprint(serializeSharedYaml(validateYaml(yaml)));
    } catch {
        return yamlFingerprint(yaml);
    }
}

function carryChecklistProgress(local: TripData["todo"], incoming: TripData["todo"]): void {
    // FIFO queues per trimmed label so duplicate checklist items keep their relative order.
    const queues = new Map<string, boolean[]>();
    for (const item of local) {
        const key = (item.text ?? "").trim();
        const list = queues.get(key) ?? [];
        list.push(Boolean(item.checked));
        queues.set(key, list);
    }
    for (const item of incoming) {
        const list = queues.get((item.text ?? "").trim());
        if (!list || list.length === 0) continue;
        const checked = list.shift()!;
        if (checked) item.checked = true;
        else delete item.checked;
    }
}

type EventStatus = TripData["trip"]["hotels"][number]["status"];

function carryEventStatus(local: { title: string; status?: EventStatus; }[], incoming: { title: string; status?: EventStatus; }[]): void {
    const queues = new Map<string, EventStatus[]>();
    for (const event of local) {
        const key = event.title.trim();
        const list = queues.get(key) ?? [];
        list.push(event.status);
        queues.set(key, list);
    }
    for (const event of incoming) {
        const list = queues.get(event.title.trim());
        if (!list || list.length === 0) continue;
        const status = list.shift();
        if (status) event.status = status;
        else delete event.status;
    }
}

/**
 * Apply `local`'s per-person progress onto `incoming`, returning a fresh `TripData`.
 * Checklist items match by trimmed `text`; timeline events match by `(day.date, title)` so
 * a time adjustment on the same day still keeps the user's check-in, and hotels by `title`.
 * Items newly added by the sender keep whatever `incoming` gave them.
 */
export function carryPersonalProgress(local: TripData, incoming: TripData): TripData {
    const merged = JSON.parse(JSON.stringify(incoming)) as TripData;
    carryChecklistProgress(local.todo, merged.todo);
    carryChecklistProgress(local.packing, merged.packing);

    const localDays = new Map(local.days.map(day => [day.date, day]));
    for (const day of merged.days) {
        const localDay = localDays.get(day.date);
        if (localDay) carryEventStatus(localDay.timeline, day.timeline);
    }
    carryEventStatus(local.trip.hotels, merged.trip.hotels);
    return merged;
}
