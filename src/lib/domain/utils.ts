/**
 * Parse a plain YYYY-MM-DD as a LOCAL date; anything with a time component goes
 * to native `Date`, which reads a plain date as UTC midnight: the previous day (and
 * weekday) west of UTC.
 */
export function parseLocalDate(dateStr: string): Date {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
    if (match) {
        const [, y, m, d] = match;
        return new Date(Number(y), Number(m) - 1, Number(d));
    }
    // eslint-disable-next-line no-restricted-syntax -- not a plain date by now
    return new Date(dateStr);
}

/**
 * The date in the two pieces the chips and the overview list size separately:
 * "2026-06-11" -> { mmdd: "06/11", weekday: "四" }. Unparseable input comes back
 * as `mmdd` verbatim with no weekday.
 */
export function splitDayDate(isoDateStr: string): { mmdd: string; weekday: string } {
    const date = parseLocalDate(isoDateStr);
    if (isNaN(date.getTime())) return { mmdd: isoDateStr, weekday: "" };
    const mm = String(date.getMonth() + 1).padStart(2, "0");
    const dd = String(date.getDate()).padStart(2, "0");
    const weekdays = ["日", "一", "二", "三", "四", "五", "六"];
    return { mmdd: `${mm}/${dd}`, weekday: weekdays[date.getDay()] ?? "" };
}

/** "2026-06-11" -> "06/11(四)" */
export function formatDayDate(isoDateStr: string): string {
    const { mmdd, weekday } = splitDayDate(isoDateStr);
    return weekday ? `${mmdd}(${weekday})` : mmdd;
}

/** Counterpart of `parseLocalDate`; `toISOString()` shifts the day across the UTC line. */
export function toLocalIsoDate(date: Date): string {
    const yyyy = date.getFullYear();
    const mm = String(date.getMonth() + 1).padStart(2, "0");
    const dd = String(date.getDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
}

/**
 * When one trip day hands over to the next. A night out that runs past midnight still
 * belongs to the day it began, while an early bus or flight from about 04:30 belongs to
 * the new one — a later hour would leave a 05:30 departure off today's card.
 */
export const DAY_ROLLOVER_HOUR = 4;

/**
 * The trip day `now` belongs to: the calendar date until `DAY_ROLLOVER_HOUR`, the day
 * before it until then. Counted on the wall clock rather than in elapsed hours, so a
 * daylight-saving change in the small hours does not move the boundary.
 */
export function tripDayOf(now: Date): string {
    return toLocalIsoDate(
        new Date(
            now.getFullYear(),
            now.getMonth(),
            now.getDate(),
            now.getHours() - DAY_ROLLOVER_HOUR,
            now.getMinutes(),
        ),
    );
}

/** Today as the trip counts it, which is `tripDayOf`, not the calendar date. */
export function getTodayIsoString(): string {
    return tripDayOf(new Date());
}

/** A backup's ISO timestamp as a local "06/11(四) 14:30". */
export function formatBackupTime(savedAt: string): string {
    const date = parseLocalDate(savedAt);
    if (isNaN(date.getTime())) return savedAt;
    const hh = String(date.getHours()).padStart(2, "0");
    const mm = String(date.getMinutes()).padStart(2, "0");
    return `${formatDayDate(toLocalIsoDate(date))} ${hh}:${mm}`;
}

/** "2026-06-11" -> "2026.06" */
export function formatYearMonth(dateStr?: string | null): string {
    if (!dateStr) return "";
    const match = /^(\d{4})[-/.](\d{2})/.exec(dateStr.trim());
    if (match) {
        return `${match[1]}.${match[2]}`;
    }
    const d = parseLocalDate(dateStr);
    if (!isNaN(d.getTime())) {
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, "0");
        return `${y}.${m}`;
    }
    return "";
}

/**
 * How long after its start date a trip still counts as current.
 *
 * A cloud trip record carries only `startDate`, never an end date, so "is it over" has
 * to be guessed from the start alone. A month is long enough to cover any trip a person
 * would plan with this app, which means the guess errs towards still showing a trip that
 * has in fact ended rather than folding away one the user is on.
 */
const TRIP_RECENCY_GRACE_DAYS = 30;

/**
 * Whether a trip started long enough ago to be certainly over — what the switcher folds
 * behind its "load earlier" row.
 *
 * An absent or unparseable date is NOT long past: a record that says nothing about when
 * it happened is the last thing that should disappear from a list.
 */
export function isTripLongPast(
    startDate?: string | null,
    referenceToday = getTodayIsoString(),
): boolean {
    const start = startDate?.trim().slice(0, 10);
    if (!start) return false;
    return start < addDaysIso(referenceToday, -TRIP_RECENCY_GRACE_DAYS);
}

/**
 * Sort trips by date: the one you are on or just back from first, then upcoming trips by
 * how soon, then older trips most-recent-first, and undated trips at the end.
 *
 * The leading group is `isTripLongPast`'s complement rather than `date >= today`, and
 * deliberately the same predicate the switcher folds by — otherwise a trip could be shown
 * as current and sorted as history at the same time. It is also the better answer on its
 * own: a trip that started last week outranks every future one, because you are probably
 * still on it.
 */
export function compareTripDates(
    dateA?: string | null,
    dateB?: string | null,
    referenceToday = getTodayIsoString(),
): number {
    // trim first: slicing a leading-space value to 10 chars would drop its last digit.
    const a = dateA?.trim().slice(0, 10);
    const b = dateB?.trim().slice(0, 10);

    if (!a && !b) return 0;
    if (!a) return 1;
    if (!b) return -1;

    const isCurrentA = !isTripLongPast(a, referenceToday);
    const isCurrentB = !isTripLongPast(b, referenceToday);

    if (isCurrentA && isCurrentB) {
        return a.localeCompare(b);
    }
    if (!isCurrentA && !isCurrentB) {
        return b.localeCompare(a);
    }
    return isCurrentA ? -1 : 1;
}

/**
 * The UTC calendar day of a `Date` as YYYY-MM-DD -- for a Date built with
 * `Date.UTC` to *mean* a bare date, which is how the plain-date arithmetic below
 * avoids DST. `toLocalIsoDate` is for a Date meaning a local instant; west of UTC
 * the two disagree by a day, so the wrong one silently shifts every date.
 */
export function toUtcIsoDate(date: Date): string {
    const yyyy = date.getUTCFullYear();
    const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(date.getUTCDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
}

// Missing parts default to NaN, not 0, so `Date.UTC` yields an Invalid Date for
// a malformed string instead of quietly landing on January 0.
function isoDateParts(iso: string): [number, number, number] {
    const [y = NaN, m = NaN, d = NaN] = iso.split("-").map(Number);
    return [y, m, d];
}

/** Shift a plain YYYY-MM-DD by whole days; plain date in, plain date out. */
export function addDaysIso(dateStr: string, days: number): string {
    const [y, m, d] = isoDateParts(dateStr);
    return toUtcIsoDate(new Date(Date.UTC(y, m - 1, d + days)));
}

/** Whole days from `fromIso` to `toIso` (negative when `toIso` is earlier); plain dates, so DST cannot make it fractional. */
export function daysBetweenIso(fromIso: string, toIso: string): number {
    const [y1, m1, d1] = isoDateParts(fromIso);
    const [y2, m2, d2] = isoDateParts(toIso);
    return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000);
}

/**
 * Whether a string that already matches YYYY-MM-DD names a real calendar day.
 * `Date` silently rolls `2026-02-30` over to March 2nd, so the check is a
 * round-trip through `Date.UTC` rather than a NaN test.
 */
export function isCalendarDate(iso: string): boolean {
    const [y, m, d] = isoDateParts(iso);
    return toUtcIsoDate(new Date(Date.UTC(y, m - 1, d))) === iso;
}

/** `YYYY-MM-DD` or `YYYY-MM-DDTHH:mm` naming a real day and, when given, a real time of day. */
export function isCalendarDateTime(iso: string): boolean {
    const [date = "", clock] = iso.split("T");
    if (!isCalendarDate(date)) return false;
    if (clock === undefined) return true;
    const match = /^(\d{2}):(\d{2})$/.exec(clock);
    return !!match && Number(match[1]) <= 23 && Number(match[2]) <= 59;
}

/** ("2026-06-11", "2026-06-16") -> "2026.06.11 – 06.16" */
export function formatDateRange(startIso: string, endIso: string): string {
    const startDate = parseLocalDate(startIso);
    const endDate = parseLocalDate(endIso);
    if (isNaN(startDate.getTime()) || isNaN(endDate.getTime())) {
        return `${startIso} – ${endIso}`;
    }
    const yyyy = startDate.getFullYear();
    const startMM = String(startDate.getMonth() + 1).padStart(2, "0");
    const startDD = String(startDate.getDate()).padStart(2, "0");
    const endMM = String(endDate.getMonth() + 1).padStart(2, "0");
    const endDD = String(endDate.getDate()).padStart(2, "0");

    return `${yyyy}.${startMM}.${startDD} – ${endMM}.${endDD}`;
}

/**
 * Reinsert `item` at `index`, clamped to the current bounds. For delete-undo: the
 * list can have changed while the toast was up, so the remembered index must be
 * allowed to be stale rather than throw.
 */
export function insertAtClamped<T>(arr: T[], index: number, item: T): T[] {
    const next = [...arr];
    next.splice(Math.min(Math.max(index, 0), next.length), 0, item);
    return next;
}

/**
 * Where Svelte's JS transitions and programmatic smooth scrolling ask about
 * reduced motion — app.css's media query only reaches CSS animations. Call it at
 * the point of use, not once at boot, so flipping the OS setting takes effect on
 * the next interaction.
 */
export function prefersReducedMotion(): boolean {
    if (typeof window === "undefined") return false;
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * A short fingerprint of a trip's YAML, for answering "has this changed since the last
 * sync" by comparing content instead of by remembering an event.
 *
 * Deliberately not a cryptographic digest: it is only ever compared against another
 * fingerprint this app produced, never against Drive's md5, so FNV-1a over two seeds plus
 * the length is enough. `crypto.subtle` has no MD5 and is async, which would make every
 * decision that reads one async for no gain.
 *
 * It is compared across sides as well as across time — the Drive file carries the remote's
 * copy in `appProperties.contentHash`, and a received share link is judged against the
 * version last taken from it — so a collision no longer only costs a skipped upload: two
 * genuinely different trips would be declared identical and the divergence would never be
 * raised. 64 bits plus the length over hand-authored YAML makes that vanishingly unlikely,
 * but widen the use again and this is the sentence to re-check.
 */
export function yamlFingerprint(yaml: string): string {
    let a = 0x811c9dc5;
    let b = 0x01000193;
    for (let i = 0; i < yaml.length; i++) {
        const code = yaml.charCodeAt(i);
        a = Math.imul(a ^ code, 0x01000193);
        b = Math.imul(b ^ (code + i), 0x85ebca6b);
    }
    const hex = (n: number) => (n >>> 0).toString(16).padStart(8, "0");
    return `${yaml.length.toString(36)}-${hex(a)}${hex(b)}`;
}
