import { type InlineNode, parseInline, sanitizeLinkHref } from "./markdown";
import { MARKDOWN_PATHS } from "./trip-schema";

/*
 * What the schema accepts but the app shows wrong: Markdown where it renders literally, a
 * URL left bare, digits read as emphasis, a link no chip will open, a place with no map
 * button, a `退房` node the timeline already draws, an emoji where the owner wants none. `trip:validate` prints these, so whoever
 * writes the YAML sees at check time what the phone would only show later. Prose is read
 * with the app's own parser and links with its own allowlist, so this cannot disagree
 * with what renders. It walks the parsed document before `normalizeTripData` sorts and
 * fills days, so every path's indices are the file's own.
 *
 * `problems` render wrong for certain; `notes` are probably a mistake but may be meant.
 */

type Entry = Record<string, unknown>;

const asEntries = (value: unknown): Entry[] =>
    Array.isArray(value)
        ? value.filter((item): item is Entry => !!item && typeof item === "object")
        : [];
const asText = (value: unknown): string | undefined =>
    typeof value === "string" ? value : undefined;

// Tested on the URL as the chip will open it, so a schemeless `www.google.com/maps/…` counts too.
const GOOGLE_MAPS_SEARCH =
    /\/\/(?:www\.)?google\.[a-z.]+\/maps(?:\/search\b|\/?\?)|\/\/maps\.google\.[a-z.]+\/(?:maps)?\?/i;
// Emoji as rendered: `↔`, `™`, `©` are pictographic code points too, but show as text unless asked for (U+FE0F).
const EMOJI = /\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F/u;
// A bullet already is a list item; a leading marker renders a second, nested list.
const LIST_MARKER = /^\s*(?:[-*+]|\d{1,9}[.)])\s+/;
// Only a title that is the node and nothing else: 「退房寄放行李」 is a real event.
const AUTO_HOTEL_NODE = /^[^\p{L}]*(?:飯店|辦理)?(?:退房|回飯店休息|回飯店)[^\p{L}]*$/u;

/** Every string at a schema path such as `days[].timeline[].bullets`, with where it sits: `days[0].timeline[2].bullets[1]`. */
function stringsAt(value: unknown, path: string, at = ""): [string, string][] {
    if (Array.isArray(value))
        return value.flatMap((item, i) =>
            stringsAt(item, path.replace(/^\[\]\.?/, ""), `${at}[${i}]`),
        );
    if (typeof value === "string") return path ? [] : [[value, at]];
    const [, key = "", rest = ""] = /^(\w+)\.?(.*)$/.exec(path) ?? [];
    return key && value && typeof value === "object"
        ? stringsAt((value as Entry)[key], rest, at ? `${at}.${key}` : key)
        : [];
}

export interface LintResult {
    problems: string[];
    notes: string[];
}

export function lintItinerary(doc: unknown): LintResult {
    const result: LintResult = { problems: [], notes: [] };
    const problem = (path: string, message: string) => result.problems.push(`${path}：${message}`);
    if (!doc || typeof doc !== "object") return result;
    const root = doc as Entry;

    function prose(text: string, path: string): void {
        for (const line of text.split("\n")) {
            // Read off what shows, not node by node: `[**電話**](tel:…)` leaves its brackets in
            // separate text nodes around the bold label. Escaped brackets are masked first, since
            // the author asked for them literally; links and code are cut out, as rendered.
            if (
                /\[[^\n]*?\]\([^)\n]+\)/.test(
                    shown(parseInline(line.replace(/\\[[\]()]/g, "\uE000"))),
                )
            )
                problem(
                    path,
                    "[…](…) 的目標只能是 http(s)、mailto 或網域，這個會照字面顯示；電話請放 links，寫 tel:",
                );
            checkInline(parseInline(line), path, false);
        }
    }

    function shown(nodes: InlineNode[]): string {
        return nodes
            .map((node) =>
                node.type === "text"
                    ? node.value
                    : node.type === "code" || node.type === "link"
                      ? "\n"
                      : shown(node.children),
            )
            .join("");
    }

    /** The text at one end of a node, through nested emphasis: `56***36***23` wraps its digits twice. */
    function edgeText(node: InlineNode | undefined, end: "first" | "last"): string {
        if (!node || node.type === "code" || node.type === "link") return "";
        if (node.type === "text") return node.value;
        return edgeText(
            end === "first" ? node.children[0] : node.children[node.children.length - 1],
            end,
        );
    }

    function checkInline(nodes: InlineNode[], path: string, inLink: boolean): void {
        nodes.forEach((node, index) => {
            if (node.type === "text") {
                if (!inLink && /https?:\/\/\S/.test(node.value))
                    problem(path, "網址沒有包成 [說明文字](網址)，不會變成連結");
                return;
            }
            if (node.type === "code") return;
            // Only `*…*`: a size is typed with single asterisks, while `T1**3樓報到**` means its bold.
            const opens =
                /\d$/.test(edgeText(nodes[index - 1], "last")) &&
                /^\d/.test(edgeText(node, "first"));
            const closes =
                /\d$/.test(edgeText(node, "last")) &&
                /^\d/.test(edgeText(nodes[index + 1], "first"));
            if (node.type === "em" && (opens || closes))
                problem(
                    path,
                    "數字之間的 * 被讀成斜體，星號會消失；尺寸請寫 ×（56×36×23），或寫成 \\*",
                );
            checkInline(node.children, path, inLink || node.type === "link");
        });
    }

    function plain(value: unknown, path: string, isTitle = false): void {
        const text = asText(value);
        if (text && parseInline(text).some((node) => node.type !== "text"))
            problem(path, "這個欄位不支援 Markdown，符號會照字面顯示");
        if (isTitle) emoji(text, path);
    }

    // The owner's convention, not a rendering defect: trips written before it keep theirs.
    function emoji(text: string | undefined, path: string): void {
        if (text && EMOJI.test(text)) result.notes.push(`${path}：標題與條列不放 emoji`);
    }

    function link(value: unknown, path: string): void {
        const url = asText(value);
        if (url !== undefined && sanitizeLinkHref(url) === null)
            problem(path, "不是 http(s)、mailto:、tel:、sms:、geo: 或網域，不會顯示成連結");
    }

    // A Google search in `mapLink` is an explicit choice of map; in `links[]` it is a place listed the wrong way.
    function place(entry: Entry, path: string): void {
        link(entry.mapLink, `${path}.mapLink`);
    }

    function event(entry: Entry, path: string, isHotel: boolean): void {
        plain(entry.title, `${path}.title`, true);
        plain(entry.address, `${path}.address`);
        if (!isHotel && AUTO_HOTEL_NODE.test(asText(entry.title) ?? ""))
            result.notes.push(
                `${path}.title：退房與「回飯店休息」由 trip.hotels 自動畫在時間軸上，不用另外寫成事件`,
            );
        (Array.isArray(entry.bullets) ? entry.bullets : []).forEach((bullet, i) => {
            emoji(asText(bullet), `${path}.bullets[${i}]`);
            if (LIST_MARKER.test(asText(bullet) ?? ""))
                problem(
                    `${path}.bullets[${i}]`,
                    "bullets 本身就是清單，開頭的 - 或 1. 會再畫出一層清單",
                );
        });
        place(entry, path);
        asEntries(entry.links).forEach((item, i) => {
            plain(item.label, `${path}.links[${i}].label`);
            link(item.url, `${path}.links[${i}].url`);
            if (GOOGLE_MAPS_SEARCH.test(sanitizeLinkHref(item.url) ?? ""))
                problem(
                    `${path}.links[${i}].url`,
                    "手寫的 Google 地圖搜尋不會照 trip.mapProvider 切換；要列出走訪的地點請用 stops（附 localName）",
                );
        });
        asEntries(entry.stops).forEach((stop, i) => {
            const at = `${path}.stops[${i}]`;
            plain(stop.name, `${at}.name`, true);
            place(stop, at);
            if (!stop.localName && !stop.mapLink)
                result.notes.push(`${at}：沒有 localName 或 mapLink，這一站不會有地圖按鈕`);
        });
        asEntries(entry.attachments).forEach((file, i) =>
            plain(file.label, `${path}.attachments[${i}].label`),
        );
        asEntries(entry.alternatives).forEach((alt, i) => {
            const at = `${path}.alternatives[${i}]`;
            plain(alt.title, `${at}.title`, true);
            place(alt, at);
        });
    }

    const trip = root.trip && typeof root.trip === "object" ? (root.trip as Entry) : {};
    plain(trip.name, "trip.name", true);
    asEntries(trip.attachments).forEach((file, i) =>
        plain(file.label, `trip.attachments[${i}].label`),
    );
    asEntries(trip.hotels).forEach((hotel, i) => event(hotel, `trip.hotels[${i}]`, true));
    asEntries(root.days).forEach((day, d) => {
        plain(day.title, `days[${d}].title`, true);
        plain(day.pace, `days[${d}].pace`);
        asEntries(day.timeline).forEach((entry, i) =>
            event(entry, `days[${d}].timeline[${i}]`, false),
        );
    });
    for (const path of MARKDOWN_PATHS)
        stringsAt(root, path).forEach(([text, at]) => prose(text, at));
    return result;
}
