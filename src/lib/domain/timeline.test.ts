import { describe, expect, it } from "vite-plus/test";
import {
    buildDayReport,
    classifyTimelineEvents,
    eventStartMinutes,
    findCurrentEventIndex,
    findScrollTargetEventIndex,
    formatEventTime,
    formatNextEventLabel,
    getCountdownText,
    getNextEventInfo,
    isCheckoutDay,
    isOvernightStay,
    mapSearch,
    parseEventStartMinutes,
} from "./timeline";

describe("parseEventStartMinutes", () => {
    it("parses HH:MM", () => {
        expect(parseEventStartMinutes("09:30")).toBe(570);
    });

    it("takes the start of a time range", () => {
        expect(parseEventStartMinutes("14:00 - 17:25")).toBe(840);
    });

    it("parses a time with trailing free text", () => {
        expect(parseEventStartMinutes("22:00 之後")).toBe(1320);
    });

    it("parses single-digit hours and leading whitespace", () => {
        expect(parseEventStartMinutes("9:05")).toBe(545);
        expect(parseEventStartMinutes(" 14:00")).toBe(840);
    });

    it("accepts the after-midnight timetable notation (25:30)", () => {
        expect(parseEventStartMinutes("25:30")).toBe(1530);
    });

    it("returns null for unparseable input", () => {
        expect(parseEventStartMinutes("整天")).toBeNull();
        expect(parseEventStartMinutes("")).toBeNull();
        expect(parseEventStartMinutes("下午")).toBeNull();
    });

    it("returns null for invalid minutes", () => {
        expect(parseEventStartMinutes("14:75")).toBeNull();
        expect(parseEventStartMinutes("14:5")).toBeNull();
    });

    it("parses midnight as 0 minutes (falsy but valid)", () => {
        expect(parseEventStartMinutes("00:00")).toBe(0);
    });
});

describe("classifyTimelineEvents 的一天到凌晨 4 點", () => {
    it("凌晨 1:40 還是前一天：25:30 的事件進行中，隔天的時間軸還不算今天", () => {
        const events = [{ time: "20:00" }, { time: "25:30" }];
        const smallHours = new Date(2026, 5, 11, 1, 40);
        expect(classifyTimelineEvents(events, "2026-06-10", smallHours)).toEqual([
            "past",
            "current",
        ]);
        expect(classifyTimelineEvents(events, "2026-06-11", smallHours)).toBeNull();
    });
});

describe("eventStartMinutes", () => {
    it("start 有時間就用 start，跨到隔天的算過 1440", () => {
        expect(eventStartMinutes({ start: "2026-06-11T14:00", time: "下午" }, "2026-06-11")).toBe(
            840,
        );
        expect(eventStartMinutes({ start: "2026-06-12T00:55" }, "2026-06-11")).toBe(1495);
    });

    it("start 只有日期就讀 time，但算在 start 那天", () => {
        expect(eventStartMinutes({ start: "2026-06-11", time: "09:30" }, "2026-06-11")).toBe(570);
        expect(eventStartMinutes({ start: "2026-06-12", time: "01:00" }, "2026-06-11")).toBe(1500);
        expect(eventStartMinutes({ start: "2026-06-11" }, "2026-06-11")).toBeNull();
    });
});

describe("formatEventTime", () => {
    it("time 有寫就照寫的顯示", () => {
        expect(formatEventTime({ time: "整天", start: "2026-06-11T09:00" }, "2026-06-11")).toBe(
            "整天",
        );
    });

    it("沒有 time 才用 start / end 組：當天只顯示時刻，跨日像機票一樣標 +1，沒有所在日就帶 MM/DD", () => {
        expect(
            formatEventTime({ start: "2026-06-11T14:00", end: "2026-06-11T15:30" }, "2026-06-11"),
        ).toBe("14:00 – 15:30");
        expect(
            formatEventTime({ start: "2026-06-11T19:40", end: "2026-06-12T00:55" }, "2026-06-11"),
        ).toBe("19:40 – 00:55 +1");
        expect(formatEventTime({ start: "2026-06-11", end: "2026-06-14T11:00" })).toBe(
            "06/11 – 06/14 11:00",
        );
    });

    it("時間軸上只有日期的值：當天什麼都不顯示，別天顯示 +N", () => {
        expect(formatEventTime({ start: "2026-06-11" }, "2026-06-11")).toBe("");
        expect(formatEventTime({ start: "2026-06-11", end: "2026-06-13" }, "2026-06-11")).toBe(
            "+2",
        );
    });
});

describe("findCurrentEventIndex", () => {
    const timed = (...times: string[]) => times.map((time) => ({ time }));

    it("returns the last started event when now is between two events", () => {
        expect(
            findCurrentEventIndex(
                timed("08:00", "12:00", "18:00"),
                "2026-06-11",
                new Date(2026, 5, 11, 14, 30),
            ),
        ).toBe(1);
    });

    it("returns null before the first event", () => {
        expect(
            findCurrentEventIndex(
                timed("08:00", "12:00"),
                "2026-06-11",
                new Date(2026, 5, 11, 6, 0),
            ),
        ).toBeNull();
    });

    it("returns the last timed event after everything started", () => {
        expect(
            findCurrentEventIndex(
                timed("08:00", "12:00", "18:00"),
                "2026-06-11",
                new Date(2026, 5, 11, 23, 0),
            ),
        ).toBe(2);
    });

    it("treats an exact start time as started (inclusive)", () => {
        expect(
            findCurrentEventIndex(
                timed("08:00", "12:00"),
                "2026-06-11",
                new Date(2026, 5, 11, 12, 0),
            ),
        ).toBe(1);
    });

    it("skips events without a parseable time", () => {
        expect(
            findCurrentEventIndex(
                timed("整天", "10:00", "自由活動", "15:00"),
                "2026-06-11",
                new Date(2026, 5, 11, 12, 0),
            ),
        ).toBe(1);
    });

    it("returns null for empty or fully untimed lists", () => {
        expect(findCurrentEventIndex([], "2026-06-11", new Date(2026, 5, 11, 12, 0))).toBeNull();
        expect(
            findCurrentEventIndex(
                timed("整天", "自由"),
                "2026-06-11",
                new Date(2026, 5, 11, 12, 0),
            ),
        ).toBeNull();
    });

    it("picks the last started entry in display order for out-of-order times", () => {
        expect(
            findCurrentEventIndex(
                timed("10:00", "14:00", "11:00"),
                "2026-06-11",
                new Date(2026, 5, 11, 11, 30),
            ),
        ).toBe(2);
    });

    it("never selects an after-midnight (25:30) entry on the same day", () => {
        expect(
            findCurrentEventIndex(timed("25:30"), "2026-06-11", new Date(2026, 5, 11, 23, 59)),
        ).toBeNull();
    });

    it("treats a 00:00 event as started just after midnight (0 is not 'no time')", () => {
        expect(
            findCurrentEventIndex(timed("00:00"), "2026-06-11", new Date(2026, 5, 11, 0, 5)),
        ).toBe(0);
    });
});

describe("classifyTimelineEvents", () => {
    const today = "2026-06-11";
    const timed = (...times: string[]) => times.map((time) => ({ time }));

    it("returns null when the day is not now's local date", () => {
        const now = new Date(2026, 5, 11, 14, 30);
        expect(classifyTimelineEvents(timed("08:00"), "2026-06-10", now)).toBeNull();
        expect(classifyTimelineEvents(timed("08:00"), "2026-06-12", now)).toBeNull();
        expect(classifyTimelineEvents(timed("08:00"), "not-a-date", now)).toBeNull();
    });

    it("classifies past / current / upcoming mid-day", () => {
        expect(
            classifyTimelineEvents(
                timed("08:00", "12:00", "18:00"),
                today,
                new Date(2026, 5, 11, 14, 30),
            ),
        ).toEqual(["past", "current", "upcoming"]);
    });

    it("keeps untimed events as no-time (never dimmed)", () => {
        expect(
            classifyTimelineEvents(
                timed("08:00", "整天", "12:00"),
                today,
                new Date(2026, 5, 11, 14, 30),
            ),
        ).toEqual(["past", "no-time", "current"]);
    });

    it("marks everything upcoming before the first event", () => {
        expect(
            classifyTimelineEvents(timed("08:00", "12:00"), today, new Date(2026, 5, 11, 6, 0)),
        ).toEqual(["upcoming", "upcoming"]);
    });

    it("keeps the last event current after everything started", () => {
        expect(
            classifyTimelineEvents(timed("08:00", "12:00"), today, new Date(2026, 5, 11, 23, 0)),
        ).toEqual(["past", "current"]);
    });

    it("returns an empty array for an empty timeline on today", () => {
        expect(classifyTimelineEvents([], today, new Date(2026, 5, 11, 14, 30))).toEqual([]);
    });

    it("uses display-order semantics for out-of-order times", () => {
        expect(
            classifyTimelineEvents(
                timed("10:00", "14:00", "11:00"),
                today,
                new Date(2026, 5, 11, 11, 30),
            ),
        ).toEqual(["past", "past", "current"]);
    });

    it("treats just after the 04:00 rollover as today (local time, no UTC shift)", () => {
        expect(classifyTimelineEvents(timed("08:00"), today, new Date(2026, 5, 11, 4, 30))).toEqual(
            ["upcoming"],
        );
    });
});

describe("getNextEventInfo / formatNextEventLabel", () => {
    const today = "2026-06-11";
    const events = [
        { time: "08:00", title: "早餐" },
        { time: "整天", title: "自由活動" },
        { time: "14:00", title: "景福宮" },
    ];

    it("returns the first timed event after the current one", () => {
        const info = getNextEventInfo(events, today, new Date(2026, 5, 11, 12, 30));
        expect(info).toEqual({
            kind: "upcoming",
            title: "景福宮",
            time: "14:00",
            minutesUntil: 90,
        });
    });

    it("normalizes single-digit hours with zero-padding", () => {
        const info = getNextEventInfo(
            [{ time: "9:30", title: "出發" }],
            today,
            new Date(2026, 5, 11, 8, 0),
        );
        expect(info?.time).toBe("09:30");
    });

    it("falls back to the current event when everything has started", () => {
        const info = getNextEventInfo(events, today, new Date(2026, 5, 11, 23, 0));
        expect(info).toEqual({ kind: "current", title: "景福宮", time: "14:00" });
    });

    it("returns null outside today or without timed events", () => {
        const now = new Date(2026, 5, 11, 12, 0);
        expect(getNextEventInfo(events, "2026-06-12", now)).toBeNull();
        expect(getNextEventInfo([{ time: "整天", title: "自由" }], today, now)).toBeNull();
        expect(getNextEventInfo([], today, now)).toBeNull();
    });

    it("skips manually resolved events when announcing what's next", () => {
        const withSkipped = [
            { time: "08:00", title: "早餐" },
            { time: "14:00", title: "景福宮", status: "skipped" as const },
            { time: "16:00", title: "市場" },
        ];
        const info = getNextEventInfo(withSkipped, today, new Date(2026, 5, 11, 12, 30));
        expect(info).toEqual({ kind: "upcoming", title: "市場", time: "16:00", minutesUntil: 210 });
    });

    it("falls back to null instead of 'current' when the anchor is checked off", () => {
        const allDone = [
            { time: "08:00", title: "早餐", status: "done" as const },
            { time: "14:00", title: "景福宮", status: "done" as const },
        ];
        expect(getNextEventInfo(allDone, today, new Date(2026, 5, 11, 23, 0))).toBeNull();
    });

    it("formats the capsule label", () => {
        expect(
            formatNextEventLabel({
                kind: "upcoming",
                title: "景福宮",
                time: "14:00",
                minutesUntil: 90,
            }),
        ).toBe("接下來 14:00 景福宮");
        expect(formatNextEventLabel({ kind: "current", title: "景福宮", time: "14:00" })).toBe(
            "進行中：景福宮",
        );
    });
});

describe("findScrollTargetEventIndex", () => {
    const today = "2026-06-11";

    it("returns null when dayDate is not today", () => {
        const events = [{ time: "08:00" }, { time: "12:00" }];
        expect(
            findScrollTargetEventIndex(events, "2026-06-12", new Date(2026, 5, 11, 14, 30)),
        ).toBeNull();
    });

    it("returns null before the first event has started", () => {
        const events = [{ time: "08:00" }, { time: "12:00" }];
        expect(findScrollTargetEventIndex(events, today, new Date(2026, 5, 11, 6, 0))).toBeNull();
    });

    it("returns the current event when it is unresolved", () => {
        const events = [{ time: "08:00" }, { time: "12:00" }];
        expect(findScrollTargetEventIndex(events, today, new Date(2026, 5, 11, 14, 0))).toBe(1);
    });

    it("skips forward past resolved (done/skipped) events", () => {
        const events = [
            { time: "08:00", status: "done" as const },
            { time: "12:00", status: "skipped" as const },
            { time: "18:00" },
        ];
        expect(findScrollTargetEventIndex(events, today, new Date(2026, 5, 11, 14, 30))).toBe(2);
    });

    it("returns null when every event from the current one onward is resolved", () => {
        const events = [
            { time: "08:00", status: "done" as const },
            { time: "12:00", status: "skipped" as const },
        ];
        expect(findScrollTargetEventIndex(events, today, new Date(2026, 5, 11, 23, 0))).toBeNull();
    });
});

describe("isOvernightStay", () => {
    const hotel = { start: "2026-06-11", end: "2026-06-14" };

    it("counts the check-in day and nights up to (not including) checkout", () => {
        expect(isOvernightStay(hotel, "2026-06-11")).toBe(true); // check-in day
        expect(isOvernightStay(hotel, "2026-06-13")).toBe(true); // last night
        expect(isOvernightStay(hotel, "2026-06-14")).toBe(false); // checkout day
        expect(isOvernightStay(hotel, "2026-06-10")).toBe(false); // before
        expect(isOvernightStay(hotel, "2026-06-15")).toBe(false); // after
    });

    it("assigns a changeover day to the next hotel only (no double stay)", () => {
        const a = { start: "2026-06-11", end: "2026-06-14" };
        const b = { start: "2026-06-14", end: "2026-06-16" };
        const changeover = "2026-06-14";
        expect(isOvernightStay(a, changeover)).toBe(false);
        expect(isOvernightStay(b, changeover)).toBe(true);
    });
});

describe("isCheckoutDay", () => {
    it("is true only on the checkout date", () => {
        const hotel = { end: "2026-06-14" };
        expect(isCheckoutDay(hotel, "2026-06-14")).toBe(true);
        expect(isCheckoutDay(hotel, "2026-06-13")).toBe(false);
        expect(isCheckoutDay(hotel, "2026-06-15")).toBe(false);
    });

    it("on a changeover day fires for the departing hotel while the next hotel is the overnight stay", () => {
        const a = { start: "2026-06-11", end: "2026-06-14" };
        const b = { start: "2026-06-14", end: "2026-06-16" };
        const changeover = "2026-06-14";
        expect(isCheckoutDay(a, changeover)).toBe(true); // checking out of A shows at the top
        expect(isOvernightStay(b, changeover)).toBe(true); // returning to hotel B shows at the bottom
    });
});

describe("buildDayReport", () => {
    const hotels = [
        {
            title: "弘大公寓",
            address: "首爾麻浦區楊花路 123",
            start: "2026-06-11",
            end: "2026-06-14",
        },
        { title: "明洞飯店", address: "首爾中區明洞街 45", start: "2026-06-14", end: "2026-06-16" },
    ];

    it("composes header, tonight's hotel with address, and the timeline summary", () => {
        const day = {
            day: 1,
            date: "2026-06-11",
            title: "弘大・延南洞",
            timeline: [
                { time: "09:30", title: "早餐" },
                { time: "整天", title: "自由活動" },
            ],
        };
        expect(buildDayReport(day, hotels, "首爾自由行")).toBe(
            [
                "【首爾自由行】Day 1｜06/11(四)｜弘大・延南洞",
                "今晚住宿：弘大公寓",
                "地址：首爾麻浦區楊花路 123",
                "",
                "今日行程：",
                "・09:30 早餐",
                "・整天 自由活動",
            ].join("\n"),
        );
    });

    it("marks checked-off and skipped events so the report mirrors real progress", () => {
        const day = {
            day: 1,
            date: "2026-06-11",
            title: "弘大",
            timeline: [
                { time: "09:30", title: "早餐", status: "done" as const },
                { time: "12:00", title: "拉麵店", status: "skipped" as const },
                { time: "14:00", title: "景福宮" },
            ],
        };
        const report = buildDayReport(day, hotels, "首爾自由行");
        expect(report).toContain("・09:30 早餐 ✓");
        expect(report).toContain("・12:00 拉麵店（略過）");
        expect(report).toContain("・14:00 景福宮");
        expect(report).not.toContain("景福宮 ✓");
    });

    it("leaves out the address line for a hotel without one", () => {
        const day = { day: 1, date: "2026-06-11", title: "弘大", timeline: [] };
        const report = buildDayReport(day, [{ ...hotels[0]!, address: undefined }], "首爾自由行");
        expect(report).toContain("今晚住宿：弘大公寓");
        expect(report).not.toContain("地址：");
    });

    it("assigns the changeover night to the next hotel (checkout day excluded)", () => {
        const day = {
            day: 4,
            date: "2026-06-14",
            title: "明洞",
            timeline: [{ time: "10:00", title: "換飯店" }],
        };
        expect(buildDayReport(day, hotels, "首爾自由行")).toContain("今晚住宿：明洞飯店");
    });

    it("reports 未安排 when no hotel covers the night (e.g. departure day)", () => {
        const day = {
            day: 6,
            date: "2026-06-16",
            title: "回程",
            timeline: [{ time: "18:00", title: "回程班機" }],
        };
        expect(buildDayReport(day, hotels, "首爾自由行")).toContain("今晚住宿：未安排");
    });

    it("handles an empty timeline and an empty hotel list", () => {
        const day = { day: 2, date: "2026-06-12", title: "自由活動", timeline: [] };
        const report = buildDayReport(day, [], "首爾自由行");
        expect(report).toContain("今晚住宿：未安排");
        expect(report).toContain("今日行程：\n（無安排）");
    });

    it("omits a blank time from the event line", () => {
        const day = {
            day: 3,
            date: "2026-06-13",
            title: "弘大",
            timeline: [{ time: "", title: "睡到自然醒" }],
        };
        expect(buildDayReport(day, hotels, "首爾自由行")).toContain("・睡到自然醒");
    });
});

describe("getCountdownText", () => {
    const trip = {
        start: "2026-06-11",
        departure: "2026-06-11T14:00:00+08:00",
    };

    it("keeps counting through the small hours of the first date, which are still the eve", () => {
        expect(getCountdownText(trip, new Date("2026-06-11T02:00:00+08:00"))).toBe(
            "即將出發 12時 0分",
        );
        // A day 1 that opens before 04:00 has already begun then: no negative countdown.
        expect(
            getCountdownText(
                { start: "2026-06-11", departure: "2026-06-11T02:00:00" },
                new Date("2026-06-11T03:00:00"),
            ),
        ).toBeNull();
    });

    it("has nothing to count from the first day on", () => {
        // Still before the 14:00 departure: the first day is the today card's, not a countdown's.
        // No offset, so it is 08:00 on the start day in whatever zone the runner is in.
        expect(getCountdownText(trip, new Date("2026-06-11T08:00:00"))).toBeNull();
        expect(getCountdownText(trip, new Date("2026-06-20T10:00:00+08:00"))).toBeNull();
    });

    it("counts down days + hours before the trip", () => {
        // 3 days before departure
        const now = new Date("2026-06-08T14:00:00+08:00");
        expect(getCountdownText(trip, now)).toBe("倒數 3 天 0 小時");
    });

    it("shows hours + minutes when under a day to go (before the trip starts)", () => {
        const now = new Date("2026-06-10T22:00:00+08:00");
        expect(getCountdownText(trip, now)).toBe("即將出發 16時 0分");
    });
});

describe("mapSearch", () => {
    it("uses Naver when provider is 'naver'", () => {
        expect(mapSearch("엘양호텔", "naver")).toBe(
            "https://map.naver.com/p/search/%EC%97%98%EC%96%91%ED%98%B8%ED%85%94",
        );
    });

    it("uses Google Maps for 'google'", () => {
        expect(mapSearch("Tokyo Tower", "google")).toBe(
            "https://www.google.com/maps/search/?api=1&query=Tokyo%20Tower",
        );
    });

    it("falls back to Google Maps when provider is undefined or unknown", () => {
        const googlePrefix = "https://www.google.com/maps/search/?api=1&query=";
        expect(mapSearch("x")).toBe(`${googlePrefix}x`);
        expect(mapSearch("x", "kakao")).toBe(`${googlePrefix}x`);
    });

    it("encodes the query string", () => {
        expect(mapSearch("a b&c", "naver")).toBe("https://map.naver.com/p/search/a%20b%26c");
    });
});
