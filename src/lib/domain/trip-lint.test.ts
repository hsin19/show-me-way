import { describe, expect, it } from "vite-plus/test";
// The src tsconfig has no node types, so a Vite `?raw` import stands in for readFileSync.
// eslint-disable-next-line no-restricted-imports -- public/ fixture sits outside src/lib
import templateYaml from "../../../public/itinerary.yaml?raw";
import { parseYaml } from "./trip";
import { lintItinerary } from "./trip-lint";

const event = (fields: Record<string, unknown>) => ({
    trip: { name: "t", hotels: [] },
    days: [
        { date: "2026-01-01", title: "d", timeline: [{ title: "e", time: "10:00", ...fields }] },
    ],
});
const at = "days[0].timeline[0]";

describe("lintItinerary", () => {
    it.each([
        ["裸網址", { desc: "詳見 https://example.com" }, `${at}.desc：網址沒有包成`],
        [
            "連結目標不被接受",
            { bullets: ["[訂位](tel:0312345678)"] },
            `${at}.bullets[0]：[…](…) 的目標`,
        ],
        [
            "粗體標籤的連結目標不被接受",
            { desc: "[**電話**](tel:+81312345678)" },
            `${at}.desc：[…](…) 的目標`,
        ],
        ["目標有空白的連結", { desc: "[訂位](tel:03 1234 5678)" }, `${at}.desc：[…](…) 的目標`],
        [
            "標籤裡有方括號的連結",
            { desc: "[[重要] 電話](tel:+81312345678)" },
            `${at}.desc：[…](…) 的目標`,
        ],
        ["數字間的星號", { desc: "行李 56*36*23 公分" }, `${at}.desc：數字之間的 *`],
        ["數字間的三個星號", { desc: "行李 56***36***23 公分" }, `${at}.desc：數字之間的 *`],
        ["句尾的數字星號", { desc: "*注意 2*3 公分" }, `${at}.desc：數字之間的 *`],
        ["條列開頭的清單符號", { bullets: ["- 先換錢"] }, `${at}.bullets[0]：bullets 本身就是清單`],
        [
            "沒寫 https 的 Google 搜尋",
            { links: [{ label: "店", url: "www.google.com/maps/search/?api=1&query=x" }] },
            `${at}.links[0].url：手寫的 Google 地圖搜尋`,
        ],
        ["純文字欄位寫 Markdown", { title: "**午餐**" }, `${at}.title：這個欄位不支援 Markdown`],
        [
            "連結 scheme",
            { links: [{ label: "LINE", url: "line://ti/p/x" }] },
            `${at}.links[0].url：不是 http(s)`,
        ],
        [
            "links 手寫 Google 搜尋",
            { links: [{ label: "店", url: "https://www.google.com/maps/search/?api=1&query=x" }] },
            `${at}.links[0].url：手寫的 Google 地圖搜尋`,
        ],
    ])("%s", (_, fields, expected) => {
        expect(lintItinerary(event(fields)).problems).toEqual([expect.stringContaining(expected)]);
    });

    it.each([
        ["沒有地圖的一站", { stops: [{ name: "A" }] }, `${at}.stops[0]：沒有 localName 或 mapLink`],
        ["手寫的退房節點", { title: "退房" }, `${at}.title：退房與「回飯店休息」`],
        ["標題的 emoji", { title: "✈️ 出發" }, `${at}.title：標題與條列不放 emoji`],
        ["條列的 emoji", { bullets: ["🎫 電子票"] }, `${at}.bullets[0]：標題與條列不放 emoji`],
    ])("%s 是提醒", (_, fields, expected) => {
        expect(lintItinerary(event(fields))).toEqual({
            problems: [],
            notes: [expect.stringContaining(expected)],
        });
    });

    it("正確的寫法都不回報", () => {
        const ok = event({
            title: "退房寄放行李 東京 ↔ 河口湖 Starbucks™",
            desc: '[官網](https://example.com)，尺寸 56×36×23、`10"×6"`、**提早**、2[1 日券](https://example.com)、[https://example.com](https://example.com)、T1**3樓報到**、\\[訂位\\](tel:123)',
            address: "東京 ↔ 河口湖™ 🏯",
            mapLink: "https://www.google.com/maps/search/?api=1&query=x",
            links: [{ label: "電話", url: "tel:+81312345678" }],
            stops: [{ name: "A", localName: "あ" }],
        });
        expect(lintItinerary(ok)).toEqual({ problems: [], notes: [] });
        expect(lintItinerary(parseYaml(templateYaml))).toEqual({ problems: [], notes: [] });
    });
});
