import { describe, expect, it } from "vite-plus/test";
// The src tsconfig has no node types, so a Vite `?raw` import stands in for readFileSync.
// eslint-disable-next-line no-restricted-imports -- public/ fixture sits outside src/lib
import templateYaml from "../../../public/itinerary.yaml?raw";
import { serializeToYaml, validateYaml } from "./trip";

// Minimal valid itinerary wrapping the given `trip.hotels` YAML list body.
function tripYaml(hotelsYaml: string): string {
    return [
        "trip:",
        "  name: '測試行程'",
        `  hotels:${hotelsYaml}`,
        "days:",
        "  - date: '2026-06-11'",
        "    title: '市區'",
        "    pace: '輕鬆'",
        "    timeline: []",
    ].join("\n");
}

const validHotel = [
    "",
    "    - title: '測試旅店'",
    "      address: '1-2-3 Test St'",
    "      start: '2026-06-11'",
    "      end: '2026-06-12'",
].join("\n");

describe("validateYaml — hotels 元素形狀", () => {
    it("拒絕空白列表項 (null 元素) 並指出項次", () => {
        expect(() => validateYaml(tripYaml("\n    -"))).toThrow(
            "hotels 第 1 項必須是物件 (不可為空白列表項)",
        );
        expect(() => validateYaml(tripYaml(`${validHotel}\n    -`))).toThrow(
            "hotels 第 2 項必須是物件 (不可為空白列表項)",
        );
    });

    it("拒絕非物件的元素", () => {
        expect(() => validateYaml(tripYaml("\n    - '只有名字'"))).toThrow(
            "hotels 第 1 項必須是物件 (不可為空白列表項)",
        );
    });

    it("拒絕缺少必填欄位的元素", () => {
        const missingCheckOut = [
            "",
            "    - title: '測試旅店'",
            "      address: '1-2-3 Test St'",
            "      start: '2026-06-11'",
        ].join("\n");
        expect(() => validateYaml(tripYaml(missingCheckOut))).toThrow(
            "hotels 第 1 項缺少 end 屬性",
        );
    });

    it("拒絕型別錯誤的必填欄位", () => {
        const numericName = [
            "",
            "    - title: 123",
            "      address: '1-2-3 Test St'",
            "      start: '2026-06-11'",
            "      end: '2026-06-12'",
        ].join("\n");
        expect(() => validateYaml(tripYaml(numericName))).toThrow(
            "hotels 第 1 項的 title 必須是文字",
        );
    });

    it("接受未加引號的日期 (js-yaml 的 YAML 1.2 core schema 讀成純文字，不是 Date)", () => {
        const unquotedDates = [
            "",
            "    - title: '測試旅店'",
            "      address: '1-2-3 Test St'",
            "      start: 2026-06-11",
            "      end: 2026-06-12",
        ].join("\n");
        const data = validateYaml(tripYaml(unquotedDates));
        expect(data.trip.hotels[0]).toMatchObject({
            start: "2026-06-11",
            end: "2026-06-12",
        });
    });

    it("接受欄位齊全的 hotels", () => {
        const data = validateYaml(tripYaml(validHotel));
        expect(data.trip.hotels).toHaveLength(1);
        expect(data.trip.hotels[0]).toMatchObject({
            title: "測試旅店",
            start: "2026-06-11",
            end: "2026-06-12",
        });
    });

    it("舊的 name / checkIn / checkOut 讀成 title / start / end，存檔只寫新名字", () => {
        const old = validHotel
            .replace("- title:", "- name:")
            .replace("start:", "checkIn:")
            .replace("end:", "checkOut:");
        const legacy = validateYaml(tripYaml(old));
        expect(legacy.trip.hotels[0]).toMatchObject({
            title: "測試旅店",
            start: "2026-06-11",
            end: "2026-06-12",
        });
        const saved = serializeToYaml(legacy);
        expect(saved).toMatch(/start: '2026-06-11'\n\s+end: '2026-06-12'\n\s+title: 測試旅店/);
        // Indented past `trip`'s own `name`, which keeps that spelling.
        expect(saved).not.toMatch(/checkIn|checkOut|^ {4,}(?:- )?name:/m);
    });

    it("接受空的 hotels 列表", () => {
        expect(validateYaml(tripYaml(" []")).trip.hotels).toEqual([]);
    });
});

// Minimal valid itinerary wrapping the given day-1 `timeline` YAML list body.
function timelineYaml(body: string): string {
    return [
        "trip:",
        "  name: '測試行程'",
        `  hotels:${validHotel}`,
        "days:",
        "  - date: '2026-06-11'",
        "    title: '市區'",
        "    pace: '輕鬆'",
        `    timeline:${body}`,
    ].join("\n");
}

const bookedEvent = [
    "",
    "      - time: '08:00'",
    "        title: '✈️ 班機'",
    "        type: booked",
    "        desc: '出發'",
].join("\n");

describe("validateYaml — 住宿的說明欄位", () => {
    it("住宿跟事件一樣接受 desc / bullets / links，存出來照 schema 的順序", () => {
        const details = [
            "",
            "      links:",
            "        - label: '訂房確認信'",
            "          url: 'https://example.com/booking.pdf'",
            "      bullets:",
            "        - '確認碼 `BK-1`'",
            "      desc: '早餐 7:00 開始'",
        ].join("\n");
        const data = validateYaml(tripYaml(validHotel + details));
        expect(data.trip.hotels[0]).toMatchObject({
            desc: "早餐 7:00 開始",
            bullets: ["確認碼 `BK-1`"],
            links: [{ label: "訂房確認信", url: "https://example.com/booking.pdf" }],
        });
        const saved = serializeToYaml(data);
        expect(saved.indexOf("desc:")).toBeLessThan(saved.indexOf("bullets:"));
        expect(saved.indexOf("bullets:")).toBeLessThan(saved.indexOf("links:"));
    });

    it("address 是選填，住宿可以不填，事件也可以填", () => {
        const noAddress = validHotel.replace("\n      address: '1-2-3 Test St'", "");
        expect(validateYaml(tripYaml(noAddress)).trip.hotels[0]?.address).toBeUndefined();
        const withAddress = validateYaml(
            timelineYaml(`${bookedEvent}\n        address: '京都市下京区'`),
        );
        expect(withAddress.days[0]?.timeline[0]?.address).toBe("京都市下京区");
    });

    it("拒絕非文字的 desc 並指出項次", () => {
        expect(() => validateYaml(tripYaml(`${validHotel}\n      desc: 123`))).toThrow(
            "hotels 第 1 項的 desc 必須是文字",
        );
    });
});

// Standalone trip / days blocks for structure-level cases the wrappers can't express.
const validTripBlock = ["trip:", "  name: '測試行程'", `  hotels:${validHotel}`].join("\n");

const validDaysBlock = [
    "days:",
    "  - date: '2026-06-11'",
    "    title: '市區'",
    "    pace: '輕鬆'",
    "    timeline: []",
].join("\n");

describe("validateYaml — 結構與其餘 zh-TW 驗證", () => {
    it("拒絕空內容與缺少 trip / days 的結構", () => {
        expect(() => validateYaml("")).toThrow("YAML 內容為空或格式不正確");
        expect(() => validateYaml("days: []")).toThrow("YAML 缺少必要的結構 (trip 或 days 區塊)");
        expect(() => validateYaml("trip:\n  name: '測試行程'")).toThrow(
            "YAML 缺少必要的結構 (trip 或 days 區塊)",
        );
    });

    it("拒絕缺少 name / hotels 或 name 非文字的 trip 區塊", () => {
        expect(() => validateYaml(`trip:\n  hotels:${validHotel}\n${validDaysBlock}`)).toThrow(
            "trip 區塊缺少 name (文字) 或 hotels 屬性",
        );
        expect(() =>
            validateYaml(`trip:\n  name: 123\n  hotels:${validHotel}\n${validDaysBlock}`),
        ).toThrow("trip 區塊缺少 name (文字) 或 hotels 屬性");
        expect(() => validateYaml(`trip:\n  name: '測試行程'\n${validDaysBlock}`)).toThrow(
            "trip 區塊缺少 name (文字) 或 hotels 屬性",
        );
    });

    it("只剩註解 / modeline 的內容視為空，仍回報 zh-TW 訊息", () => {
        expect(() =>
            validateYaml("# yaml-language-server: $schema=./showmeway-schema.json\n"),
        ).toThrow("YAML 內容為空或格式不正確");
    });

    it("拒絕含多份文件的 YAML", () => {
        expect(() =>
            validateYaml(`${validTripBlock}\ndays:\n  - date: '2026-06-11'\n---\ntrip: {}`),
        ).toThrow("YAML 只能包含一份行程");
    });

    it("YAML 語法錯誤用繁中說明位置與修法，原始錯誤留在 cause", () => {
        // A ": " inside a value is the most common slip when writing by hand
        const colon = `${validTripBlock}\ndays:\n  - date: '2027-01-01'\n    title: 京都: 一日遊\n`;
        expect(() => validateYaml(colon)).toThrow(
            /^YAML 語法錯誤（第 \d+ 行）：.*整段文字請用引號包起來/,
        );
        expect(() => validateYaml(colon)).toThrow("京都: 一日遊");
        expect(() => validateYaml("trip:\n\tname: t\n")).toThrow(
            "YAML 語法錯誤（第 2 行）：縮排不能使用 Tab",
        );

        try {
            validateYaml(colon);
        } catch (e) {
            expect((e as Error).cause).toMatchObject({ name: "YAMLException" });
        }
    });

    it("沒有對照說明的 YAML 語法錯誤，保留原始原因在繁中前綴之後", () => {
        expect(() => validateYaml("trip: {a: 1")).toThrow(
            /^YAML 語法錯誤（第 1 行）：unexpected end of the stream within a flow collection/,
        );
    });

    it("拒絕空的 days 列表", () => {
        expect(() => validateYaml(`${validTripBlock}\ndays: []`)).toThrow(
            "days 至少需要一天的行程",
        );
    });

    it("拒絕 days 的空白列表項與非物件元素", () => {
        expect(() => validateYaml(`${validTripBlock}\ndays:\n  -`)).toThrow(
            "days 第 1 項必須是物件 (不可為空白列表項)",
        );
        expect(() => validateYaml(`${validTripBlock}\ndays:\n  - '只有字串'`)).toThrow(
            "days 第 1 項必須是物件 (不可為空白列表項)",
        );
    });

    it("拒絕缺少 timeline 列表的 day", () => {
        const dayWithoutTimeline = [
            "days:",
            "  - date: '2026-06-11'",
            "    title: '市區'",
            "    pace: '輕鬆'",
        ].join("\n");
        expect(() => validateYaml(`${validTripBlock}\n${dayWithoutTimeline}`)).toThrow(
            "days 第 1 項缺少 timeline 列表",
        );
    });

    it("拒絕 timeline 的空白列表項與非物件元素", () => {
        expect(() => validateYaml(timelineYaml("\n      -"))).toThrow(
            "days 第 1 項的 timeline 第 1 項必須是物件 (不可為空白列表項)",
        );
        expect(() => validateYaml(timelineYaml(`${bookedEvent}\n      - '只有字串'`))).toThrow(
            "days 第 1 項的 timeline 第 2 項必須是物件 (不可為空白列表項)",
        );
    });

    it("拒絕 todo / packing 的非物件元素並指出項次", () => {
        expect(() =>
            validateYaml([validTripBlock, validDaysBlock, "todo:", "  -"].join("\n")),
        ).toThrow("todo 第 1 項必須是物件 (例如 - text: '項目內容')");
        expect(() =>
            validateYaml([validTripBlock, validDaysBlock, "packing:", "  - '只有字串'"].join("\n")),
        ).toThrow("packing 第 1 項必須是物件 (例如 - text: '項目內容')");
    });

    it("拒絕非文字的 trip.id", () => {
        expect(() =>
            validateYaml([validTripBlock, "  id: 123", validDaysBlock].join("\n")),
        ).toThrow("trip的 id 必須是文字");
    });

    it("保留既有的 trip.id，沒有時才產生一個，且存檔時不會被剝掉", () => {
        const authored = validateYaml(
            [validTripBlock, "  id: 'trip-abc'", validDaysBlock].join("\n"),
        );
        expect(authored.trip.id).toBe("trip-abc");
        // The identity is what re-binds a trip to its Drive file, so a save must not drop
        // it the way it drops start/end/departure.
        expect(serializeToYaml(authored)).toContain("trip-abc");
        expect(validateYaml(serializeToYaml(authored)).trip.id).toBe("trip-abc");

        const minted = validateYaml([validTripBlock, validDaysBlock].join("\n"));
        expect(minted.trip.id).toBeTruthy();
        // Minting on every load would orphan the trip's cloud copy on the next sync.
        expect(validateYaml(serializeToYaml(minted)).trip.id).toBe(minted.trip.id);
    });

    it("拒絕非文字的 trip.city 與 days[].city", () => {
        expect(() =>
            validateYaml([validTripBlock, "  city: 123", validDaysBlock].join("\n")),
        ).toThrow("trip.city 必須是文字 (例如 'Tokyo')");
        expect(() =>
            validateYaml([validTripBlock, validDaysBlock, "    city: 123"].join("\n")),
        ).toThrow("days 第 1 項的 city 必須是文字 (例如 'Tokyo')");
    });

    it("拒絕缺少 date 屬性或格式錯誤的 day", () => {
        const dayWithoutDate = [
            "days:",
            "  - title: '市區'",
            "    pace: '輕鬆'",
            "    timeline: []",
        ].join("\n");
        expect(() => validateYaml(`${validTripBlock}\n${dayWithoutDate}`)).toThrow(
            "days 第 1 項缺少 date 屬性",
        );

        const dayWithInvalidDate = [
            "days:",
            "  - date: 'not-a-date'",
            "    title: '市區'",
            "    pace: '輕鬆'",
            "    timeline: []",
        ].join("\n");
        expect(() => validateYaml(`${validTripBlock}\n${dayWithInvalidDate}`)).toThrow(
            "days 第 1 項的 date 必須是 YYYY-MM-DD 日期格式",
        );
    });

    it("pace 選填：省略時回退預設，非文字則拒絕", () => {
        const dayWithoutPace = [
            "days:",
            "  - date: '2026-06-11'",
            "    title: '市區'",
            "    timeline: []",
        ].join("\n");
        expect(validateYaml(`${validTripBlock}\n${dayWithoutPace}`).days[0]?.pace).toBe(
            "自由安排行程",
        );
        expect(() =>
            validateYaml(
                `${validTripBlock}\n${dayWithoutPace.replace("    timeline: []", "    pace: 123\n    timeline: []")}`,
            ),
        ).toThrow("days 第 1 項的 pace 必須是文字");
    });

    it("接受未加引號的 date (js-yaml 的 YAML 1.2 core schema 讀成純文字，不是 Date)", () => {
        const unquoted = [
            "days:",
            "  - date: 2026-06-11",
            "    title: '市區'",
            "    timeline: []",
        ].join("\n");
        expect(validateYaml(`${validTripBlock}\n${unquoted}`).days[0]?.date).toBe("2026-06-11");
    });

    it("自動推算 trip.start 與 trip.end，並依日期自動升冪排序與推算 day", () => {
        const unorderedYaml = [
            "trip:",
            "  name: '自動推算測試'",
            `  hotels:${validHotel}`,
            "days:",
            "  - date: '2026-10-03'",
            "    title: '第三天行程'",
            "    timeline: []",
            "  - date: '2026-10-01'",
            "    title: '第一天行程'",
            "    timeline: []",
        ].join("\n");
        const parsed = validateYaml(unorderedYaml);
        expect(parsed.trip.start).toBe("2026-10-01");
        expect(parsed.trip.end).toBe("2026-10-03");
        expect(parsed.days).toHaveLength(3);
        // Day 1
        expect(parsed.days[0]?.day).toBe(1);
        expect(parsed.days[0]?.date).toBe("2026-10-01");
        expect(parsed.days[0]?.title).toBe("第一天行程");
        // Day 2 (filled in automatically)
        expect(parsed.days[1]?.day).toBe(2);
        expect(parsed.days[1]?.date).toBe("2026-10-02");
        expect(parsed.days[1]?.title).toBe("自由活動");
        expect(parsed.days[1]?.timeline).toEqual([]);
        // Day 3
        expect(parsed.days[2]?.day).toBe(3);
        expect(parsed.days[2]?.date).toBe("2026-10-03");
        expect(parsed.days[2]?.title).toBe("第三天行程");
    });

    it("自動由第一天的第一個事件時間推算 trip.departure，若無時間則回退至 00:00:00", () => {
        const withTimedEvent = [
            "trip:",
            "  name: '出發時間推算測試'",
            `  hotels:${validHotel}`,
            "days:",
            "  - date: '2026-10-01'",
            "    title: '第一天'",
            "    timeline:",
            "      - time: '08:30 - 10:00'",
            "        title: '集合出發'",
            "        type: booked",
        ].join("\n");
        const parsedTimed = validateYaml(withTimedEvent);
        expect(parsedTimed.trip.departure).toBe("2026-10-01T08:30:00");

        const withoutTimeEvent = [
            "trip:",
            "  name: '出發時間回退測試'",
            `  hotels:${validHotel}`,
            "days:",
            "  - date: '2026-10-01'",
            "    title: '第一天'",
            "    timeline: []",
        ].join("\n");
        const parsedUntimed = validateYaml(withoutTimeEvent);
        expect(parsedUntimed.trip.departure).toBe("2026-10-01T00:00:00");
    });
});

describe("validateYaml — status 打卡狀態", () => {
    it("接受 done / skipped，未設定維持 undefined", () => {
        expect(
            validateYaml(timelineYaml(`${bookedEvent}\n        status: done`)).days[0]?.timeline[0]
                ?.status,
        ).toBe("done");
        expect(
            validateYaml(timelineYaml(`${bookedEvent}\n        status: skipped`)).days[0]
                ?.timeline[0]?.status,
        ).toBe("skipped");
        expect(
            validateYaml(timelineYaml(bookedEvent)).days[0]?.timeline[0]?.status,
        ).toBeUndefined();
    });

    it("拒絕非法的 status 值", () => {
        expect(() => validateYaml(timelineYaml(`${bookedEvent}\n        status: visited`))).toThrow(
            "days 第 1 項的 timeline 第 1 項的 status 必須是 'done' 或 'skipped'",
        );
    });
});

const validAlternatives = [
    "",
    "        alternatives:",
    "          - title: '備案餐廳'",
    "            localName: '백업식당'",
    "            mapLink: 'https://naver.me/abc'",
    "            note: '排隊超過 30 分鐘改來這裡'",
].join("\n");

describe("validateYaml — alternatives 形狀", () => {
    it("接受完整的備案清單", () => {
        const data = validateYaml(timelineYaml(bookedEvent + validAlternatives));
        expect(data.days[0]?.timeline[0]?.alternatives).toEqual([
            {
                title: "備案餐廳",
                localName: "백업식당",
                mapLink: "https://naver.me/abc",
                note: "排隊超過 30 分鐘改來這裡",
            },
        ]);
    });

    it("拒絕非列表的 alternatives", () => {
        expect(() =>
            validateYaml(timelineYaml(`${bookedEvent}\n        alternatives: '備案'`)),
        ).toThrow("days 第 1 項的 timeline 第 1 項的 alternatives 必須是列表");
    });

    it("拒絕空白列表項並指出項次", () => {
        expect(() =>
            validateYaml(
                timelineYaml(
                    `${bookedEvent}\n        alternatives:\n          - title: '備案餐廳'\n          -`,
                ),
            ),
        ).toThrow(
            "days 第 1 項的 timeline 第 1 項的 alternatives 第 2 項必須是物件 (不可為空白列表項)",
        );
    });

    it("拒絕缺少 title 的項目", () => {
        expect(() =>
            validateYaml(
                timelineYaml(
                    `${bookedEvent}\n        alternatives:\n          - localName: '백업식당'`,
                ),
            ),
        ).toThrow("days 第 1 項的 timeline 第 1 項的 alternatives 第 1 項缺少 title 屬性");
    });

    it("拒絕非文字的選填欄位", () => {
        expect(() =>
            validateYaml(
                timelineYaml(
                    `${bookedEvent}\n        alternatives:\n          - title: '備案餐廳'\n            note: 123`,
                ),
            ),
        ).toThrow("days 第 1 項的 timeline 第 1 項的 alternatives 第 1 項的 note 必須是文字");
    });
});

const validStops = [
    "",
    "        stops:",
    "          - name: '西班牙階梯'",
    "            localName: 'Piazza di Spagna'",
    "          - name: '特雷維噴泉'",
    "            localName: 'Fontana di Trevi'",
    "            mapLink: 'https://maps.app.goo.gl/xyz'",
].join("\n");

describe("validateYaml — stops 形狀", () => {
    it("接受完整的地點清單", () => {
        const data = validateYaml(timelineYaml(bookedEvent + validStops));
        expect(data.days[0]?.timeline[0]?.stops).toEqual([
            { name: "西班牙階梯", localName: "Piazza di Spagna" },
            {
                name: "特雷維噴泉",
                localName: "Fontana di Trevi",
                mapLink: "https://maps.app.goo.gl/xyz",
            },
        ]);
    });

    it("接受只有 name 的地點 (只是不會有地圖按鈕)", () => {
        const data = validateYaml(
            timelineYaml(`${bookedEvent}\n        stops:\n          - name: '納沃納廣場'`),
        );
        expect(data.days[0]?.timeline[0]?.stops).toEqual([{ name: "納沃納廣場" }]);
    });

    it("拒絕非列表的 stops", () => {
        expect(() => validateYaml(timelineYaml(`${bookedEvent}\n        stops: '萬神殿'`))).toThrow(
            "days 第 1 項的 timeline 第 1 項的 stops 必須是列表",
        );
    });

    it("拒絕空白列表項並指出項次", () => {
        expect(() =>
            validateYaml(
                timelineYaml(
                    `${bookedEvent}\n        stops:\n          - name: '萬神殿'\n          -`,
                ),
            ),
        ).toThrow("days 第 1 項的 timeline 第 1 項的 stops 第 2 項必須是物件 (不可為空白列表項)");
    });

    it("拒絕缺少 name 的項目 (alternatives 用 title，stops 用 name)", () => {
        expect(() =>
            validateYaml(
                timelineYaml(`${bookedEvent}\n        stops:\n          - localName: 'Pantheon'`),
            ),
        ).toThrow("days 第 1 項的 timeline 第 1 項的 stops 第 1 項缺少 name 屬性");
    });

    it("拒絕非文字的選填欄位", () => {
        expect(() =>
            validateYaml(
                timelineYaml(
                    `${bookedEvent}\n        stops:\n          - name: '萬神殿'\n            localName: 123`,
                ),
            ),
        ).toThrow("days 第 1 項的 timeline 第 1 項的 stops 第 1 項的 localName 必須是文字");
    });
});

describe("validateYaml — Markdown 欄位的形狀", () => {
    // markdown.ts renders these fields and silently drops what is not text instead of reporting an
    // error, so validation has to stop it for the author. A missing field is still valid: it has
    // only ever meant one line less.
    const plainEvent = [
        "",
        "      - time: '08:00'",
        "        title: '✈️ 班機'",
        "        type: booked",
    ].join("\n");

    it("接受缺少 desc 的事件", () => {
        const data = validateYaml(timelineYaml(plainEvent));
        expect(data.days[0]?.timeline[0]?.desc).toBeUndefined();
    });

    it("拒絕非文字的 desc", () => {
        expect(() => validateYaml(timelineYaml(`${plainEvent}\n        desc: 2024`))).toThrow(
            "days 第 1 項的 timeline 第 1 項的 desc 必須是文字",
        );
    });

    it("拒絕非列表的 bullets", () => {
        expect(() =>
            validateYaml(timelineYaml(`${bookedEvent}\n        bullets: '提早 15 分鐘'`)),
        ).toThrow("days 第 1 項的 timeline 第 1 項的 bullets 必須是列表");
    });

    it("拒絕非文字的 bullets 項目並指出項次", () => {
        expect(() =>
            validateYaml(
                timelineYaml(
                    `${bookedEvent}\n        bullets:\n          - '提早 15 分鐘'\n          - 42`,
                ),
            ),
        ).toThrow("days 第 1 項的 timeline 第 1 項的 bullets 第 2 項 必須是文字");
    });

    it("拒絕空白的 bullets 列表項", () => {
        expect(() =>
            validateYaml(
                timelineYaml(
                    `${bookedEvent}\n        bullets:\n          - '提早 15 分鐘'\n          -`,
                ),
            ),
        ).toThrow("days 第 1 項的 timeline 第 1 項的 bullets 第 2 項必須是文字 (不可為空白列表項)");
    });

    it("拒絕非文字的 localName 與 mapLink (渲染時會被靜靜丟掉)", () => {
        expect(() =>
            validateYaml(timelineYaml(`${bookedEvent}\n        mapLink: 20240101`)),
        ).toThrow("days 第 1 項的 timeline 第 1 項的 mapLink 必須是文字");
        expect(() => validateYaml(timelineYaml(`${bookedEvent}\n        localName: 123`))).toThrow(
            "days 第 1 項的 timeline 第 1 項的 localName 必須是文字",
        );
    });

    it("拒絕非文字的 todo / packing text", () => {
        expect(() => validateYaml(`${timelineYaml(bookedEvent)}\ntodo:\n  - text: 123`)).toThrow(
            "todo 第 1 項的 text 必須是文字",
        );
        expect(() =>
            validateYaml(`${timelineYaml(bookedEvent)}\npacking:\n  - text: [a, b]`),
        ).toThrow("packing 第 1 項的 text 必須是文字");
    });
});

describe("validateYaml — links 形狀", () => {
    it("接受完整的連結清單", () => {
        const data = validateYaml(
            timelineYaml(
                `${bookedEvent}\n        links:\n          - label: '官網'\n            url: 'https://example.com'`,
            ),
        );
        expect(data.days[0]?.timeline[0]?.links).toEqual([
            { label: "官網", url: "https://example.com" },
        ]);
    });

    it("拒絕非列表的 links", () => {
        expect(() =>
            validateYaml(timelineYaml(`${bookedEvent}\n        links: 'https://example.com'`)),
        ).toThrow("days 第 1 項的 timeline 第 1 項的 links 必須是列表");
    });

    it("拒絕缺少 url 或 label 的項目", () => {
        expect(() =>
            validateYaml(timelineYaml(`${bookedEvent}\n        links:\n          - label: '官網'`)),
        ).toThrow("days 第 1 項的 timeline 第 1 項的 links 第 1 項缺少 url 屬性");
        expect(() =>
            validateYaml(
                timelineYaml(
                    `${bookedEvent}\n        links:\n          - url: 'https://example.com'`,
                ),
            ),
        ).toThrow("days 第 1 項的 timeline 第 1 項的 links 第 1 項缺少 label 屬性");
    });

    it("拒絕非文字的 url", () => {
        expect(() =>
            validateYaml(
                timelineYaml(
                    `${bookedEvent}\n        links:\n          - label: '官網'\n            url: 20240101`,
                ),
            ),
        ).toThrow("days 第 1 項的 timeline 第 1 項的 links 第 1 項的 url 必須是文字");
    });
});

describe("validateYaml — attachments 形狀", () => {
    it("接受附件，存出來排在 links 之後、alternatives 之前，再存一次位元組不變", () => {
        const data = validateYaml(
            timelineYaml(
                [
                    bookedEvent,
                    "        alternatives:",
                    "          - title: '備案'",
                    "        attachments:",
                    "          - label: '電子票'",
                    "            fileId: '1juB6WFuxH-cCvKaMGW_M4CBRs-cVyA1n'",
                    "        links:",
                    "          - label: '官網'",
                    "            url: 'https://example.com'",
                ].join("\n"),
            ),
        );
        expect(data.days[0]?.timeline[0]?.attachments).toEqual([
            { label: "電子票", fileId: "1juB6WFuxH-cCvKaMGW_M4CBRs-cVyA1n" },
        ]);
        const saved = serializeToYaml(data);
        expect(saved.indexOf("links:")).toBeLessThan(saved.indexOf("attachments:"));
        expect(saved.indexOf("attachments:")).toBeLessThan(saved.indexOf("alternatives:"));
        expect(serializeToYaml(validateYaml(saved))).toBe(saved);
    });

    it("整趟行程的附件掛在 trip 底下，存出來排在 hotels 之後", () => {
        const data = validateYaml(
            timelineYaml(bookedEvent).replace(
                "trip:\n",
                "trip:\n  attachments:\n    - label: '保險證明'\n      fileId: 'f-insurance'\n",
            ),
        );
        expect(data.trip.attachments).toEqual([{ label: "保險證明", fileId: "f-insurance" }]);
        const saved = serializeToYaml(data);
        expect(saved.indexOf("  hotels:")).toBeLessThan(saved.indexOf("  attachments:"));
        expect(serializeToYaml(validateYaml(saved))).toBe(saved);
    });

    it("拒絕缺少 fileId 的附件", () => {
        expect(() =>
            validateYaml(
                timelineYaml(`${bookedEvent}\n        attachments:\n          - label: '電子票'`),
            ),
        ).toThrow("days 第 1 項的 timeline 第 1 項的 attachments 第 1 項缺少 fileId 屬性");
    });
});

describe("serializeToYaml 與 round-trip", () => {
    const richEvent =
        [
            "",
            "      - time: '08:00'",
            "        title: '✈️ 班機'",
            "        type: booked",
            "        desc: '出發'",
            "        status: done",
        ].join("\n") +
        validAlternatives +
        validStops;

    const richYaml = [
        timelineYaml(richEvent),
        "todo:",
        "  - text: '換錢'",
        "    checked: true",
        "packing:",
        "  - text: '充電器'",
    ].join("\n");

    it("剝除 runtime _id，且不輸出 trip.start、trip.end、trip.departure 與 day.day", () => {
        const data = validateYaml(richYaml);
        expect(data.days[0]?.timeline[0]?._id).toBeTruthy();
        expect(data.todo[0]?._id).toBeTruthy();
        expect(data.trip.start).toBe("2026-06-11");
        expect(data.trip.end).toBe("2026-06-11");
        expect(data.trip.departure).toBe("2026-06-11T08:00:00");
        expect(data.days[0]?.day).toBe(1);

        const yaml = serializeToYaml(data);
        expect(yaml).not.toContain("_id");
        // Two-space indent is `trip`'s own keys; a hotel or an event has a `start` of its own.
        expect(yaml).not.toMatch(/^ {2}start:/m);
        expect(yaml).not.toMatch(/^ {2}end:/m);
        expect(yaml).not.toMatch(/^ {2}departure:/m);
        expect(yaml).not.toMatch(/^\s+day:\s*\d+/m);
    });

    it("輸出以 schema modeline 開頭", () => {
        const yaml = serializeToYaml(validateYaml(richYaml));
        expect(yaml.startsWith("# yaml-language-server: $schema=")).toBe(true);
        expect(yaml).toContain("showmeway-schema.json");
    });

    it("round-trip：兩次序列化字串相等", () => {
        // validateYaml injects _id again, so compare the serialized strings instead of using
        // deepEqual.
        const first = serializeToYaml(validateYaml(richYaml));
        const second = serializeToYaml(validateYaml(first));
        expect(second).toBe(first);
    });

    // Storage keeps only the canonical form: saving bytes that were saved once must give exactly
    // the same bytes, or every pull or switch would read as changed on this device.
    it("canonical 是定點：補上的空白日、手排的欄位順序再存一次都不變", () => {
        const sources = [
            richYaml,
            // 06-12 is not written, so a blank day is filled in.
            [
                "trip:",
                "  name: '跳過一天'",
                "  hotels: []",
                "days:",
                "  - date: '2026-06-11'",
                "    title: '第一天'",
                "    timeline: []",
                "  - date: '2026-06-13'",
                "    title: '第三天'",
                "    timeline: []",
            ].join("\n"),
            [
                "days:",
                "  - timeline: []",
                "    title: '手排順序'",
                "    date: '2026-06-11'",
                "trip:",
                "  hotels: []",
                "  id: 't-order'",
                "  name: '欄位順序'",
            ].join("\n"),
            templateYaml,
        ];
        for (const source of sources) {
            const first = serializeToYaml(validateYaml(source));
            expect(serializeToYaml(validateYaml(first))).toBe(first);
        }
    });

    // `vp fmt` skips public/itinerary*.yaml, so nothing else keeps the template in
    // the form a save writes. It has no trip.id on purpose: each device mints its own.
    it("範本行程就是存檔後的樣子（除了每台裝置自己產生的 trip.id）", () => {
        const saved = serializeToYaml(validateYaml(templateYaml)).replace(/^ {2}id: .*\n/m, "");
        expect(
            templateYaml,
            "public/itinerary.yaml 要照 serializeToYaml 的寫法：單引號、不折行、schema 的欄位順序",
        ).toBe(saved);
    });

    // The sync record compares bytes: an item ticked and unticked has to be saved exactly like one
    // never ticked.
    it("未勾選是預設值：沒寫 checked 與 checked: false 存出來相同", () => {
        const unwritten = serializeToYaml(
            validateYaml(timelineYaml(" []") + "\ntodo:\n  - text: '換錢'"),
        );
        const toggled = validateYaml(unwritten);
        toggled.todo[0]!.checked = true;
        toggled.todo[0]!.checked = false;

        expect(serializeToYaml(toggled)).toBe(unwritten);
        expect(unwritten).not.toContain("checked");
    });

    it("status / alternatives / stops 經 round-trip 不遺失", () => {
        const data = validateYaml(serializeToYaml(validateYaml(richYaml)));
        const ev = data.days[0]!.timeline[0]!;
        expect(ev.status).toBe("done");
        expect(ev.alternatives).toEqual([
            {
                title: "備案餐廳",
                localName: "백업식당",
                mapLink: "https://naver.me/abc",
                note: "排隊超過 30 分鐘改來這裡",
            },
        ]);
        expect(ev.stops).toEqual([
            { name: "西班牙階梯", localName: "Piazza di Spagna" },
            {
                name: "特雷維噴泉",
                localName: "Fontana di Trevi",
                mapLink: "https://maps.app.goo.gl/xyz",
            },
        ]);
        expect(data.todo[0]).toMatchObject({ text: "換錢", checked: true });
        expect(data.packing[0]).toMatchObject({ text: "充電器" });
    });
});

describe("YAML alias bomb", () => {
    it("rejects excessive aliasing instead of expanding it (share links carry other people's YAML)", () => {
        const bomb = "anchor: &x '爆'\nlist: [" + Array(150).fill("*x").join(",") + "]";
        expect(() => validateYaml(bomb)).toThrow(/alias/i);
    });

    it("still allows a document with a few aliases", () => {
        // Not a trip shape, so it fails structure validation — the point is it
        // must get PAST the alias guard and fail on structure instead.
        const fewAliases = "anchor: &x 'ok'\nlist: [*x,*x,*x]";
        expect(() => validateYaml(fewAliases)).toThrow("YAML 缺少必要的結構");
    });
});

describe("validateYaml — schema 補上的形狀檢查", () => {
    it("事件缺少時間或 title 時指出項次，而不是等到旅行當天才在時間軸炸掉；type 可以不寫", () => {
        expect(() =>
            validateYaml(timelineYaml("\n      - title: '沒有時間'\n        type: standard")),
        ).toThrow("days 第 1 項的 timeline 第 1 項缺少 time 或 start 屬性");
        expect(() =>
            validateYaml(timelineYaml("\n      - time: '08:00'\n        type: standard")),
        ).toThrow("days 第 1 項的 timeline 第 1 項缺少 title 屬性");
        expect(
            validateYaml(timelineYaml("\n      - time: '08:00'\n        title: '沒有類型'")).days[0]
                ?.timeline[0]?.type,
        ).toBeUndefined();
    });

    it("事件可以只寫 start / end；end 要有 start，且不能早於 start", () => {
        const span = (fields: string) => timelineYaml(`\n      - title: '紅眼班機'\n${fields}`);
        expect(
            validateYaml(span("        start: '2026-06-11T19:40'\n        end: '2026-06-12T00:55'"))
                .days[0]?.timeline[0]?.end,
        ).toBe("2026-06-12T00:55");
        expect(() =>
            validateYaml(span("        time: '19:40'\n        end: '2026-06-12T00:55'")),
        ).toThrow("days 第 1 項的 timeline 第 1 項有 end 卻缺少 start 屬性");
        expect(() =>
            validateYaml(
                span("        start: '2026-06-11T19:40'\n        end: '2026-06-11T08:00'"),
            ),
        ).toThrow(
            "days 第 1 項的 timeline 第 1 項的 end (2026-06-11T08:00) 早於 start (2026-06-11T19:40)",
        );
        expect(() => validateYaml(span("        start: '2026-06-11T25:00'"))).toThrow(
            "days 第 1 項的 timeline 第 1 項的 start 不是有效的日期或時間 (2026-06-11T25:00)",
        );
    });

    it("事件的 start 要在當天或隔天：打錯年份不會變成負的倒數", () => {
        const span = (start: string) =>
            timelineYaml(`\n      - title: '紅眼班機'\n        start: '${start}'`);
        expect(validateYaml(span("2026-06-12T00:30")).days[0]?.timeline[0]?.start).toBe(
            "2026-06-12T00:30",
        );
        expect(() => validateYaml(span("2025-06-11T08:00"))).toThrow(
            "days 第 1 項的 timeline 第 1 項的 start (2025-06-11T08:00) 要在當天 (2026-06-11) 或隔天",
        );
        expect(() => validateYaml(span("2026-06-10T23:30"))).toThrow(
            "要在當天 (2026-06-11) 或隔天",
        );
    });

    it("拒絕數字的 time (未加引號的 800) 與未知的 type", () => {
        expect(() =>
            validateYaml(
                timelineYaml("\n      - time: 800\n        title: '早餐'\n        type: standard"),
            ),
        ).toThrow("days 第 1 項的 timeline 第 1 項的 time 必須是文字");
        expect(() =>
            validateYaml(
                timelineYaml(
                    "\n      - time: '08:00'\n        title: '早餐'\n        type: banana",
                ),
            ),
        ).toThrow(
            "days 第 1 項的 timeline 第 1 項的 type 必須是 'booked'、'must-go'、'standard' 或 'option'",
        );
    });

    it("checked 必須是布林：YAML 1.2 把 no/off 讀成文字，勾選狀態會反轉", () => {
        expect(() =>
            validateYaml(
                [
                    validTripBlock,
                    validDaysBlock,
                    "todo:",
                    "  - text: '換錢'",
                    "    checked: no",
                ].join("\n"),
            ),
        ).toThrow("todo 第 1 項的 checked 必須是 true 或 false");
    });

    it("hotels 的 start / end 必須是 ISO 格式，否則退房節點會靜靜消失", () => {
        const slashDates = validHotel.replace("start: '2026-06-11'", "start: '2026/06/11'");
        expect(() => validateYaml(tripYaml(slashDates))).toThrow(
            "hotels 第 1 項的 start 必須是 YYYY-MM-DD 或 YYYY-MM-DDTHH:mm 格式",
        );
    });

    it("trip.mapProvider 只接受 naver / google", () => {
        expect(() =>
            validateYaml([validTripBlock, "  mapProvider: apple", validDaysBlock].join("\n")),
        ).toThrow("trip.mapProvider 必須是 'naver' 或 'google'");
    });

    it("不認識的欄位在載入時被剝掉，所以存檔後不會再出現", () => {
        const data = validateYaml(
            [
                validTripBlock,
                "  notes: '不在 schema 裡'",
                validDaysBlock.replace("    timeline: []", "    mapLnk: 'typo'\n    timeline: []"),
            ].join("\n"),
        );
        expect((data.trip as unknown as { notes?: string }).notes).toBeUndefined();
        expect((data.days[0] as unknown as { mapLnk?: string }).mapLnk).toBeUndefined();
        expect(serializeToYaml(data)).not.toMatch(/notes|mapLnk/);
    });

    it("舊檔裡手寫的 day / start / end / departure 不採用：以日期推算的值為準，存檔時不再出現", () => {
        const stale = [
            "trip:",
            "  name: '舊檔'",
            "  start: '1999-01-01'",
            "  end: '1999-01-02'",
            "  departure: '1999-01-01T09:00:00+08:00'",
            "  hotels: []",
            "days:",
            "  - day: 7",
            "    date: '2026-06-11'",
            "    title: '市區'",
            "    timeline: []",
        ].join("\n");
        const data = validateYaml(stale);
        expect(data.trip).toMatchObject({
            start: "2026-06-11",
            end: "2026-06-11",
            departure: "2026-06-11T00:00:00",
        });
        expect(data.days[0]?.day).toBe(1);
        expect(serializeToYaml(data)).not.toMatch(/^\s*(?:start|end|departure|day):/m);
    });

    it("欄位值留空 (YAML 的 null) 一律視為未填：選填欄位過關，必填欄位回報缺少", () => {
        expect(
            validateYaml(
                timelineYaml(
                    "\n      - time: '08:00'\n        title: '早餐'\n        type: standard\n        desc:",
                ),
            ).days[0]?.timeline[0]?.desc,
        ).toBeUndefined();
        expect(() =>
            validateYaml(
                timelineYaml("\n      - time:\n        title: '早餐'\n        type: standard"),
            ),
        ).toThrow("days 第 1 項的 timeline 第 1 項缺少 time 或 start 屬性");
    });
});

describe("validateYaml — 日期的語意檢查", () => {
    const days = (...entries: string[]) => [validTripBlock, "days:", ...entries].join("\n");
    const day = (date: string) => `  - date: '${date}'\n    title: '市區'\n    timeline: []`;

    it("拒絕通過格式卻不存在於月曆上的日期 (Date 會把 2026-02-30 滾成 3 月 2 日)", () => {
        expect(() => validateYaml(days(day("2026-02-30")))).toThrow(
            "days 第 1 項的 date 不是有效的日期 (2026-02-30)",
        );
        expect(() =>
            validateYaml(tripYaml(validHotel.replace("end: '2026-06-12'", "end: '2026-13-01'"))),
        ).toThrow("hotels 第 1 項的 end 不是有效的日期或時間 (2026-13-01)");
    });

    it("拒絕兩天同一個日期，並以作者的順序指出兩個項次", () => {
        expect(() =>
            validateYaml(days(day("2026-06-12"), day("2026-06-11"), day("2026-06-12"))),
        ).toThrow("days 第 1 項與第 3 項的 date 重複 (2026-06-12)");
    });

    it("相鄰兩天相隔超過 90 天視為打錯 (少打一位年份會補出上萬個自由日並寫回 YAML)", () => {
        expect(() => validateYaml(days(day("2026-01-01"), day("2062-01-01")))).toThrow(
            "days 第 1 項 (2026-01-01) 與第 2 項 (2062-01-01) 相隔 13149 天，超過 90 天的上限，請確認日期是否打錯",
        );
        expect(validateYaml(days(day("2026-01-01"), day("2026-04-01"))).days).toHaveLength(91);
    });
});
