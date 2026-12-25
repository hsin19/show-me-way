import * as v from "valibot";

/*
 * The authored itinerary document -- what a YAML file may contain -- declared
 * once. Three things are derived from it so they cannot drift apart: the runtime
 * gate (`normalizeTripData` parses with `itinerarySchema`), the TypeScript types
 * (inferred at the bottom of this file) and the editor's JSON Schema
 * (`scripts/gen-schema.ts` converts it into `schema/showmeway-schema.json`).
 *
 * Only the *shape* lives here. What the app derives from that shape -- sorting
 * and numbering `days`, gap-filling, minting `trip.id`, `start`/`end`/
 * `departure` -- and the cross-field checks (duplicate dates, date span) stay in
 * `trip.ts`, where the invariants are documented. A derived field is left out of
 * the schema altogether: an object schema strips the keys it does not list, so
 * an old file that still writes one loads with the value recomputed.
 *
 * `v.description` doubles as the field's documentation: the editor shows it on
 * hover and whoever writes YAML (an agent included) reads the generated schema
 * instead of a hand-kept field table, so write it for an author, not a maintainer.
 * `v.metadata` carries editor-only hints (`readOnly`, `maxLength`, `enum`) that
 * the app deliberately does not enforce -- a title over the length hint wraps,
 * it does not fail to load -- and the generator spreads them into the JSON
 * Schema verbatim.
 */

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATE_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?$/;

const MARKDOWN_HINT =
    "支援 Markdown：[說明](https://…)、**粗體**、*斜體*、`等寬`；用 | 寫成多行時也可以用條列（- 或 1.）、標題（#）與分隔線（---）";
const LOCAL_NAME_DESC = "地點的當地語言名稱，作為地圖搜尋關鍵字 (點擊按鈕開啟地圖/複製)";
const MAP_LINK_DESC =
    "地圖直接連結 (如 naver.me / maps.app.goo.gl 短網址)。有設定時會優先使用，比關鍵字搜尋更精準。";
const ATTACHMENTS_HINT =
    "檔案放在 Google Drive 上這趟行程的資料夾，用 `pnpm run trip:sync attach <檔案> --date <那天>` 上傳。只有自己的 Google 帳號打得開；分享連結的收件人點了會看到 Drive 的「要求存取權」。";
const ADDRESS_DESC =
    "當地語言的地址 (選填)，放大時顯示給計程車司機看。導航靠 mapLink 就夠，這欄是給人看的。";

function text(description: string) {
    return v.pipe(v.string(), v.description(description));
}

function isoDate(description: string) {
    return v.pipe(v.string(), v.regex(ISO_DATE_PATTERN), v.description(description));
}

function isoDateTime(description: string) {
    return v.pipe(v.string(), v.regex(ISO_DATE_TIME_PATTERN), v.description(description));
}

const linkSchema = v.object({
    label: text("連結顯示文字"),
    url: text(
        "連結網址：http(s)、mailto:、tel:、sms:、geo: 或裸網域 (會自動補 https://)。其他 scheme 不會顯示連結",
    ),
});

const attachmentSchema = v.object({
    label: text("附件顯示文字"),
    fileId: text(
        "Google Drive 檔案 ID，由 trip:sync attach 上傳後印出，照抄即可。點了用 Google Drive 開啟",
    ),
});

// No `note` on purpose, so a stop stays one row; commentary goes in the event's `desc` / `bullets`.
const stopSchema = v.object({
    name: text("地點顯示名稱 (通常是中文，例如「特雷維噴泉」)"),
    localName: v.optional(
        text(
            "地點的當地語言名稱 (選填，例如 'Fontana di Trevi')，可放大出示問路，也作為地圖搜尋關鍵字。沒有這個欄位 (也沒有 mapLink) 的話該站不會有地圖按鈕，所以建議填。",
        ),
    ),
    mapLink: v.optional(
        text(
            "地圖直接連結 (選填，如 maps.app.goo.gl 短網址)。有設定時會優先使用，比關鍵字搜尋更精準。",
        ),
    ),
});

const alternativeSchema = v.object({
    title: text("備選地點名稱"),
    localName: v.optional(text("地點的當地語言名稱 (選填)，可放大出示問路，也作為地圖搜尋關鍵字")),
    mapLink: v.optional(text(MAP_LINK_DESC)),
    note: v.optional(text(`換點決策備註 (選填)，例如「排隊超過 30 分鐘就換」。${MARKDOWN_HINT}`)),
});

// One shape for everything on the timeline — an authored event, or a hotel, which the app
// lays into each night of its stay — so the two render through one card. Every field is
// shared; a hotel only makes its dates required. Which of `time` and `start` an event needs
// at least one of is checked in `normalizeTripData`, where the message can name both.
const eventEntries = {
    time: v.optional(
        text(
            "時間 (給人看的文字)，例如 14:00 - 15:30、整天、22:00 之後。卡片上優先顯示這欄；沒填才用 start / end 組出來。凌晨 4 點前的活動算前一天的延續：寫在前一天，時間寫成 25:30 這樣，或用隔天的 start。",
        ),
    ),
    start: v.optional(
        isoDateTime(
            "開始 (選填)：YYYY-MM-DD 或 YYYY-MM-DDTHH:mm。App 判斷進行中、下一個行程都優先看它；可以跨到隔天，例如紅眼班機。",
        ),
    ),
    end: v.optional(isoDateTime("結束 (選填)：格式同 start，要搭配 start，且不能早於 start。")),
    title: text("行程或事件標題"),
    type: v.optional(
        v.pipe(
            v.picklist(["booked", "must-go", "standard", "option"]),
            v.description(
                "事件類型 (選填，預設 standard)：booked(預訂/橘色), must-go(必訪/粉色), standard(一般/藍色), option(備選/紫色)",
            ),
        ),
    ),
    // Optional on purpose -- an event without one renders a blank line rather than failing the load.
    desc: v.optional(text(`詳細說明描述，${MARKDOWN_HINT}`)),
    status: v.optional(
        v.pipe(
            v.picklist(["done", "skipped"]),
            v.description(
                "打卡狀態 (選填)：done=已完成, skipped=略過。未設定表示尚未造訪。通常由 App 內的打卡按鈕寫入，隨 YAML 與雲端同步保留；屬於個人進度，分享連結會去除，不會帶給收到的人。",
            ),
        ),
    ),
    bullets: v.optional(
        v.pipe(
            v.array(v.string()),
            v.description(
                `備註條列式項目，例如訂位確認碼、入住須知。${MARKDOWN_HINT}（不支援 HTML）`,
            ),
        ),
    ),
    localName: v.optional(text(LOCAL_NAME_DESC)),
    address: v.optional(text(ADDRESS_DESC)),
    mapLink: v.optional(text(MAP_LINK_DESC)),
    stops: v.optional(
        v.pipe(
            v.array(stopSchema),
            v.description(
                "本事件依序走訪的多個地點 (選填)，例如「西班牙階梯 ➔ 特雷維噴泉 ➔ 萬神殿」這種串聯行程。每站各自產生地圖與放大按鈕，所以每一站都能放大出示問路，不像事件層的 localName 只能有一個。在事件卡上直接展開顯示 (不折疊)，因為這是行程主體。若是「擇一前往」的備選地點請用 alternatives；若只是官網、攻略文等補充網址請用 links。",
            ),
        ),
    ),
    links: v.optional(
        v.pipe(
            v.array(linkSchema),
            v.description(
                "同一事件的補充連結 (選填)，例如官網、攻略文、訂房確認信。地圖連結會自動顯示對應的品牌 icon。若要列出本事件走訪的多個地點請改用 stops (每站會有地圖與放大按鈕)；若是「擇一前往」的備選地點 (如備案餐廳) 請改用 alternatives。",
            ),
        ),
    ),
    attachments: v.optional(
        v.pipe(
            v.array(attachmentSchema),
            v.description(
                `這個事件的附件 (選填)，例如電子票、訂房確認。${ATTACHMENTS_HINT}整趟行程共用的文件 (保險、簽證) 請改放 trip.attachments。`,
            ),
        ),
    ),
    alternatives: v.optional(
        v.pipe(
            v.array(alternativeSchema),
            v.description(
                "備選地點清單 (選填)，例如備案餐廳：每筆是一個候選地點，含當地語言店名 (可放大出示問路) 與備註 (如「排隊超過 30 分鐘就換」)，供現場換點決策。在事件卡尾端以折疊清單顯示。若只是同一事件的補充連結或多個點，請改用 links。",
            ),
        ),
    ),
};

const timelineEventSchema = v.object(eventEntries);

// Overriding a key keeps its place in the spread, so a hotel's keys save in the event's order.
// The older `name` / `checkIn` / `checkOut` are still read; see `normalizeTripData`.
const hotelSchema = v.object({
    ...eventEntries,
    start: isoDateTime("入住：YYYY-MM-DD，或加上時間 YYYY-MM-DDTHH:mm。"),
    end: isoDateTime("退房：格式同 start。退房當天不算住宿，所以換飯店那天的晚上算新飯店的。"),
    title: text("飯店/旅宿名稱"),
});

const daySchema = v.object({
    date: isoDate("當天日期 (YYYY-MM-DD)"),
    title: v.pipe(
        v.string(),
        v.description(
            "當日行程大標題/主題，例如: 抵達 · 新宿、京都一日遊。建議 14 個全形字以內 (約 23 個半形字)：在 390px 寬的手機上，日程卡大標題超過就會折成兩行；總覽日期清單則會在 15 個全形字處截字。",
        ),
        v.metadata({ maxLength: 24 }),
    ),
    pace: v.optional(
        v.pipe(
            v.string(),
            v.description(
                "今日行程節奏描述 (選填，預設為「自由安排行程」)，例如: 慢活、需要早起。建議 15 個全形字以內 (約 27 個半形字)。",
            ),
            v.metadata({ maxLength: 30 }),
        ),
    ),
    city: v.optional(
        text(
            "當日所在城市，覆蓋 trip.city 的天氣查詢 (選填，多城市行程用)。建議使用英文名稱 (例如: Kyoto)，可加兩碼國碼後綴消歧 (例如: 'Springfield, US')。留空字串視同未設定，回退至 trip.city。",
        ),
    ),
    timeline: v.pipe(
        v.array(timelineEventSchema),
        v.description(
            "當天的事件。退房與「回飯店休息」由 App 依 trip.hotels 自動產生，不要寫成事件。",
        ),
    ),
});

const checklistItemSchema = v.object({
    // Optional for the same reason as an event's `desc`.
    text: v.optional(text(`項目文字，${MARKDOWN_HINT}`)),
    checked: v.optional(
        v.pipe(
            v.boolean(),
            v.description("是否已勾選 (選填，預設 false)。App 會隨勾選狀態寫回這個欄位。"),
        ),
    ),
});

const tripSchema = v.object({
    name: v.pipe(v.string(), v.minLength(1), v.description("行程名稱")),
    id: v.optional(
        v.pipe(
            v.string(),
            v.description(
                "[自動產生 / 請勿手動編輯] App 產生的行程識別碼，會跟著分享連結與雲端備份走，用來認出「同一趟行程」。手動修改或刪除會讓這趟行程與它的雲端檔案失去關聯。",
            ),
            v.metadata({ readOnly: true }),
        ),
    ),
    // Any string loads -- `language.ts` falls back to English for a code it does not know -- so the enum is an editor hint, not a gate.
    lang: v.optional(
        v.pipe(
            v.string(),
            v.description(
                "目的地語言代碼，決定放大給計程車司機看的卡片標題語言 (ko=韓文, ja=日文, en=英文)。未設定或不支援時預設為英文 (en)。",
            ),
            v.metadata({ enum: ["ko", "ja", "en"] }),
        ),
    ),
    mapProvider: v.optional(
        v.pipe(
            v.picklist(["naver", "google"]),
            v.description(
                "地圖搜尋使用的服務 (選填)。韓國因地圖法規建議設 naver，未設定時預設使用 Google Maps。",
            ),
        ),
    ),
    city: v.optional(
        text(
            "目的地城市，用於查詢每日天氣預報 (選填，未設定或留空字串時不顯示天氣)。建議使用英文名稱 (例如: Tokyo, Seoul, Osaka)；中文名稱僅部分可查 (東京、京都可，首爾、大阪、釜山等查不到或比對錯國家)。同名城市可加兩碼國碼後綴消歧 (例如: 'Springfield, US')。可在個別 day 以 city 覆蓋 (多城市行程)。",
        ),
    ),
    hotels: v.pipe(
        v.array(hotelSchema),
        v.description(
            "住宿，每間一筆。入住到退房之間，App 會在每天的時間軸自動加上「回飯店休息」與退房節點。",
        ),
    ),
    attachments: v.optional(
        v.pipe(
            v.array(attachmentSchema),
            v.description(
                `整趟行程的附件 (選填)，例如保險證明、簽證，顯示在行程總覽。${ATTACHMENTS_HINT}屬於某個事件或住宿的 (電子票、訂房確認) 請放在那個事件的 attachments。`,
            ),
        ),
    ),
});

/** The whole authored document. Parse with `abortEarly` and hand the first issue to `describeIssue` for the user-facing message. */
export const itinerarySchema = v.object({
    trip: v.pipe(
        tripSchema,
        v.description("整趟行程的設定與住宿。起訖日與出發倒數由 days 推算，不必填寫。"),
    ),
    days: v.pipe(
        v.array(daySchema),
        v.minLength(1),
        v.description("每日行程細節列表 (順序不敏感，系統會自動按日期排序並補齊中間空白天)"),
    ),
    todo: v.optional(v.pipe(v.array(checklistItemSchema), v.description("行前待辦清單"))),
    packing: v.optional(v.pipe(v.array(checklistItemSchema), v.description("隨身行李與打包清單"))),
});

function markdownPaths(schema: v.GenericSchema, path = ""): string[] {
    if (v.getDescription(schema)?.includes(MARKDOWN_HINT)) return [path];
    if ("wrapped" in schema) return markdownPaths(schema.wrapped as v.GenericSchema, path);
    if ("item" in schema) return markdownPaths(schema.item as v.GenericSchema, `${path}[]`);
    if (!("entries" in schema)) return [];
    return Object.entries(schema.entries as v.ObjectEntries).flatMap(([key, entry]) =>
        markdownPaths(entry, path ? `${path}.${key}` : key),
    );
}

/**
 * The fields whose description offers the author Markdown, e.g. `days[].timeline[].desc`; a
 * list of strings such as `bullets` counts as one. What `trip:validate` reads as prose and
 * what Gemini is told both come from here, so `MARKDOWN_HINT` is the only place to say it.
 */
export const MARKDOWN_PATHS = markdownPaths(itinerarySchema);

export type ItineraryDocument = v.InferOutput<typeof itinerarySchema>;
export type HotelInfo = v.InferOutput<typeof hotelSchema>;

/** Every field each kind of entry may carry, read off the schema so a field added there needs no second list. */
export const ENTRY_FIELDS = {
    event: Object.keys(timelineEventSchema.entries),
    hotel: Object.keys(hotelSchema.entries),
    day: Object.keys(daySchema.entries),
    trip: Object.keys(tripSchema.entries),
    item: Object.keys(checklistItemSchema.entries),
};
export type Attachment = v.InferOutput<typeof attachmentSchema>;

export interface TimelineEvent extends v.InferOutput<typeof timelineEventSchema> {
    /** Runtime-only `{#each}` key and edit handle; `serializeToYaml` strips it, so it never reaches saved YAML. */
    _id?: string;
}

export interface ChecklistItem extends v.InferOutput<typeof checklistItemSchema> {
    /** Runtime-only, like `TimelineEvent._id`. */
    _id?: string;
}
