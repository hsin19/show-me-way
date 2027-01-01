import { type ItineraryDocument, MARKDOWN_PATHS } from "$lib/domain/trip-schema";
import { FIXTURE_YAML } from "$lib/testing/fixture-trip";
import { screen, waitFor } from "@testing-library/dom";
import { expect, test } from "vite-plus/test";
import { firstDayChip, launchApp, navTab } from "./harness";

// Inline Markdown in itinerary prose (src/lib/domain/markdown.ts, rendered by
// RichText.svelte). The parsing rules have unit coverage; what these show is that
// the markup reaches the DOM as real elements and that a hostile href never becomes
// a live link. That a link inside a checklist row does not tick the row is the
// browser's label activation, which happy-dom does not implement, so it stays in
// e2e/tests/markdown.spec.ts.
//
// No page-error assertions: an error escaping a component fails the whole vitest run.

const MD_YAML = FIXTURE_YAML.replace(
    "        desc: 第一天的測試事件",
    [
        "        desc: '第一天的測試事件，詳見[官方售票頁](https://example.com/tickets)與 **粗體提醒**'",
        "        bullets:",
        "          - '包包限制 `12\"×12\"`，*斜體*說明'",
        "          - '[惡意連結](javascript:alert(1)) 不可點'",
    ].join("\n"),
);

/** Launches on `yaml` and opens day 1, whose event carries the prose under test. */
async function openDayOne(yaml: string) {
    const app = await launchApp(yaml);
    await waitFor(firstDayChip);
    await app.user.click(firstDayChip());
    return app;
}

test("行程敘述的 Markdown 連結只顯示標籤，粗體成為真正的 strong", async () => {
    await openDayOne(MD_YAML);

    const link = await screen.findByRole("link", { name: "官方售票頁" });
    expect(link.getAttribute("href")).toBe("https://example.com/tickets");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");

    // The URL itself is not on screen — that is the point of moving to Markdown.
    expect(screen.queryByText("https://example.com/tickets")).toBeNull();

    expect(screen.getByText("粗體提醒").tagName).toBe("STRONG");
    expect(screen.getByText('12"×12"').tagName).toBe("CODE");
    expect(screen.getByText("斜體").tagName).toBe("EM");
});

type Full<T> = T extends (infer U)[]
    ? Full<U>[]
    : T extends object
      ? { [K in keyof T]-?: Full<T[K]> }
      : T;

/** Every text field of an event or a hotel holding its own path in bold. */
function boldEntry(
    at: string,
    start: string,
    end: string,
): Full<ItineraryDocument>["days"][number]["timeline"][number] & { start: string; end: string } {
    const bold = (field: string) => `**${at}.${field}**`;
    const place = { localName: "場所", mapLink: "https://maps.app.goo.gl/x" };
    return {
        ...place,
        time: "09:00",
        start,
        end,
        title: bold("title"),
        type: "standard",
        desc: bold("desc"),
        status: "done",
        bullets: [bold("bullets")],
        address: bold("address"),
        stops: [{ ...place, name: bold("stops[].name") }],
        links: [{ label: bold("links[].label"), url: "https://example.com" }],
        attachments: [{ label: bold("attachments[].label"), fileId: "f" }],
        alternatives: [
            { ...place, title: bold("alternatives[].title"), note: bold("alternatives[].note") },
        ],
    };
}

// `Full` makes a field added to the schema a type error here until this trip carries it.
const EVERY_FIELD: Full<ItineraryDocument> = {
    trip: {
        name: "**trip.name**",
        id: "t-fixture",
        lang: "ja",
        mapProvider: "google",
        city: "",
        hotels: [boldEntry("trip.hotels[]", "2099-01-01", "2099-01-02")],
        attachments: [{ label: "**trip.attachments[].label**", fileId: "f" }],
    },
    days: [
        {
            date: "2099-01-01",
            title: "**days[].title**",
            pace: "**days[].pace**",
            city: "",
            timeline: [boldEntry("days[].timeline[]", "2099-01-01T09:00", "2099-01-01T10:00")],
        },
    ],
    todo: [{ text: "**todo[].text**", checked: false }],
    packing: [{ text: "**packing[].text**", checked: false }],
};

test("畫成 Markdown 的欄位，就是 schema 說支援 Markdown 的那些", async () => {
    const rendered = new Set<string>();
    async function readScreen() {
        for (const toggle of screen.queryAllByRole("button", { name: /備案地點/ }))
            await user.click(toggle);
        for (const { textContent } of document.querySelectorAll("strong"))
            if (/^(trip|days|todo|packing)\b/.test(textContent)) rendered.add(textContent);
    }
    // JSON is YAML.
    const { user } = await launchApp(JSON.stringify(EVERY_FIELD));
    await waitFor(firstDayChip);
    await readScreen();
    await user.click(firstDayChip());
    await readScreen();
    await user.click(navTab("工具"));
    await screen.findByText("todo[].text");
    await readScreen();

    expect(
        [...rendered].sort(),
        "用 <RichText> 的欄位要在 trip-schema.ts 的說明裡帶 MARKDOWN_HINT，沒用的不能帶：trip:validate 和給 Gemini 的規則都照 schema 走",
    ).toEqual([...MARKDOWN_PATHS].sort());
});

test("javascript: 連結不會成為可點連結，整段維持字面文字", async () => {
    await openDayOne(MD_YAML);

    await screen.findByText("[惡意連結](javascript:alert(1)) 不可點");
    expect(screen.queryByRole("link", { name: "惡意連結" })).toBeNull();
});

test("裸網址不再自動變成連結", async () => {
    await openDayOne(
        FIXTURE_YAML.replace(
            "        desc: 第一天的測試事件",
            "        desc: '第一天的測試事件 https://example.com/bare'",
        ),
    );

    await screen.findByText("第一天的測試事件 https://example.com/bare");
    expect(screen.queryByRole("link", { name: /example\.com/ })).toBeNull();
});

test("links 與 mapLink 的 javascript: 目標不會進到 DOM", async () => {
    // These two hrefs come from the same imported YAML as the Markdown links, so they go through
    // the same sanitizeHref: for links the whole chip disappears, and mapLink falls back to
    // searching by localName.
    await openDayOne(
        FIXTURE_YAML.replace(
            "        desc: 第一天的測試事件",
            [
                "        desc: 第一天的測試事件",
                "        localName: テスト場所",
                "        mapLink: 'javascript:alert(1)'",
                "        links:",
                "          - label: 惡意チップ",
                "            url: 'javascript:alert(2)'",
                "          - label: 正常官網",
                "            url: 'https://example.com/ok'",
            ].join("\n"),
        ),
    );

    const ok = await screen.findByRole("link", { name: "正常官網" });
    expect(ok.getAttribute("href")).toBe("https://example.com/ok");
    expect(screen.queryByRole("link", { name: "惡意チップ" })).toBeNull();
    expect(document.querySelectorAll("a[href^='javascript:']")).toHaveLength(0);
    // The Map chip is still there, only searching by localName instead of using the rejected
    // mapLink.
    expect(screen.getByRole("link", { name: "Map" }).getAttribute("href")).toMatch(
        /^https:\/\/www\.google\.com\/maps\/search/,
    );
});

test("links 的 tel: / mailto: 仍可用，chip 換成電話、信封圖示，也不開新分頁", async () => {
    await openDayOne(
        FIXTURE_YAML.replace(
            "        desc: 第一天的測試事件",
            [
                "        desc: 第一天的測試事件",
                "        links:",
                "          - label: 訂位電話",
                "            url: 'tel:+81312345678'",
                "          - label: 客服信箱",
                "            url: 'mailto:help@example.com'",
            ].join("\n"),
        ),
    );

    // Moving to an allowlist must not lose the phone and email chips.
    const tel = await screen.findByRole("link", { name: "訂位電話" });
    expect(tel.getAttribute("href")).toBe("tel:+81312345678");
    expect(tel.querySelector("svg.lucide-phone")).not.toBeNull();
    const mail = screen.getByRole("link", { name: "客服信箱" });
    expect(mail.getAttribute("href")).toBe("mailto:help@example.com");
    expect(mail.querySelector("svg.lucide-mail")).not.toBeNull();
    // Calling and mailing are handed to the system's apps; a new tab would only show a blank page
    // first.
    expect(tel.hasAttribute("target")).toBe(false);
    expect(mail.hasAttribute("target")).toBe(false);
});

test("附件連到 Drive 的檢視頁，fileId 怎麼寫都只落在網址路徑裡", async () => {
    await openDayOne(
        FIXTURE_YAML.replace(
            "        desc: 第一天的測試事件",
            [
                "        desc: 第一天的測試事件",
                "        attachments:",
                "          - label: 電子票",
                "            fileId: 1juB6WFuxH-cCvKaMGW_M4CBRs-cVyA1n",
                "          - label: 怪檔",
                "            fileId: 'x/../../?q=1#h'",
            ].join("\n"),
        ),
    );

    const ticket = await screen.findByRole("link", { name: "電子票" });
    expect(ticket.getAttribute("href")).toBe(
        "https://drive.google.com/file/d/1juB6WFuxH-cCvKaMGW_M4CBRs-cVyA1n/view",
    );
    expect(ticket.getAttribute("target")).toBe("_blank");
    expect(screen.getByRole("link", { name: "怪檔" }).getAttribute("href")).toBe(
        "https://drive.google.com/file/d/x%2F..%2F..%2F%3Fq%3D1%23h/view",
    );
});

test("整趟行程的附件在總覽頁列出，同樣連到 Drive", async () => {
    await launchApp(
        FIXTURE_YAML.replace(
            "  hotels: []",
            [
                "  hotels: []",
                "  attachments:",
                "    - label: 保險 英文證明",
                "      fileId: f-insurance",
            ].join("\n"),
        ),
    );

    const insurance = await screen.findByRole("link", { name: "保險 英文證明" });
    expect(insurance.getAttribute("href")).toBe("https://drive.google.com/file/d/f-insurance/view");
});

test("用 | 寫成多行的說明會排成段落與條列", async () => {
    await openDayOne(
        FIXTURE_YAML.replace(
            "        desc: 第一天的測試事件",
            [
                "        desc: |-",
                "          先寄行李再出發：",
                "          - 櫃台在 **B1**",
                "          - 寄到 18:00",
            ].join("\n"),
        ),
    );

    const items = await screen.findAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual(["櫃台在 B1", "寄到 18:00"]);
    expect(screen.getByText("B1").tagName).toBe("STRONG");
    screen.getByText("先寄行李再出發：");
});

test("links 缺少 url 時在載入這關就被擋下，而不是渲染時炸掉", async () => {
    // The startup path reduces the message to one general text (src/lib/domain/trip.test.ts asserts
    // the exact ones). What has to be proved here is "stopped at validateYaml, not by undefined
    // reaching sanitizeLinkHref".
    await launchApp(
        FIXTURE_YAML.replace(
            "        desc: 第一天的測試事件",
            ["        desc: 第一天的測試事件", "        links:", "          - label: 官網"].join(
                "\n",
            ),
        ),
    );

    await screen.findByText("無法載入或解析行程資料。請開啟設定確認 YAML 語法。");
});

test("事件缺少 desc、待辦缺少 text 時只是空白，不會讓整頁掛掉", async () => {
    // Both fields are optional in normalizeTripData; without one, only a line of text should be
    // missing. Now that a parser is used, a throw would take the whole day panel / prepare page
    // with it.
    const { user } = await openDayOne(
        FIXTURE_YAML.replace("        desc: 第一天的測試事件\n", "").replace(
            "  - text: 測試待辦項目",
            "  - checked: false",
        ),
    );
    await screen.findByText("測試事件一");

    await user.click(navTab("工具"));
    await screen.findByRole("heading", { name: "行前準備與打包" });
});
