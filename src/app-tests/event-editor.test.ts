import { serializeToYaml, validateYaml } from "$lib/domain/trip";
import { fireEvent, screen, waitFor, within } from "@testing-library/dom";
import { expect, test } from "vite-plus/test";
import { installFakeDrive } from "./fake-drive";
import { type AppPage, createPage, firstDayChip, launchApp, navTab, status } from "./harness";

// Edit mode: once the ⋯ beside a card's title → `編輯行程` is opened, the screen shows a draft of the
// whole trip in which every text is an input. Events can be inserted, deleted and moved up or down;
// the ✓ at the right of the date row saves it all to showmeway_user_yaml at once, and one undo
// takes all of it back. The bytes written are compared whole, in canonical form: a field nobody
// touched (breakfast's multi-line desc) must not change by a single byte, or every save would count
// as an edit. Lunch gives its time as text and the late flight as start / end; the two ways can be
// switched between.

const canonical = (yaml: string) => serializeToYaml(validateYaml(yaml));

const HOTEL = `    - title: 測試飯店
      start: '2099-03-01T15:00'
      end: '2099-03-02T11:00'
`;

const TRIP = (timeline: string, { hotels = HOTEL, trip = "", day = "", laterDays = "" } = {}) =>
    canonical(`trip:
  name: 編輯測試
  id: t-edit
${trip}  hotels:
${hotels}days:
  - date: '2099-03-01'
    title: 第一天
${day}    timeline:
${timeline}${laterDays}`);

const BREAKFAST = (time: string) =>
    `      - time: '${time}'
        title: 早餐
        desc: |
          第一行
          第二行
`;
const LUNCH = `      - time: '12:00'
        title: 午餐
`;
const FLIGHT = (start: string, end: string) =>
    `      - title: 晚班機
        start: '2099-03-01T${start}'
        end: '${end}'
`;

const ORIGINAL = TRIP(BREAKFAST("09:00") + LUNCH + FLIGHT("19:00", "2099-03-01T21:00"));

const stored = () => window.localStorage.getItem("showmeway_user_yaml");

/** Event titles in the order the open day shows them, outside edit mode. */
const order = () => screen.getAllByText(/^(早餐|午餐|晚班機|咖啡)$/).map((el) => el.textContent);

/** The same in edit mode, where every title is an input. */
const titleInputs = () => screen.queryAllByLabelText<HTMLInputElement>("標題");
const editing = () => titleInputs().map((el) => el.value);

/** An entry's editor in edit mode, found by what its title input holds. */
function card(title: string): HTMLElement {
    const panel = titleInputs()
        .find((el) => el.value === title)
        ?.closest<HTMLElement>(".panel");
    if (!panel) throw new Error(`no card editing ${title}`);
    return panel;
}

const finish = ({ user }: AppPage) => user.click(screen.getByRole("button", { name: "完成" }));

/** Edit mode sits in the row the open card's header ⋯ unfolds, beside share. */
async function startEditing({ user }: AppPage): Promise<void> {
    await user.click(screen.getByRole("button", { name: "更多" }));
    await user.click(screen.getByRole("button", { name: "編輯行程" }));
}

async function openDay(yaml = ORIGINAL): Promise<AppPage> {
    const page = await launchApp(yaml);
    await waitFor(firstDayChip);
    await page.user.click(firstDayChip());
    await screen.findByRole("heading", { name: "第一天" });
    return page;
}

async function editMode(yaml = ORIGINAL): Promise<AppPage> {
    const page = await openDay(yaml);
    await startEditing(page);
    await waitFor(() => expect(titleInputs().length).toBeGreaterThan(0));
    return page;
}

async function saved(page: AppPage): Promise<void> {
    await finish(page);
    await waitFor(() => expect(titleInputs()).toHaveLength(0));
}

test("改時間要等按完成才存、才依時間重排；沒動的欄位原樣保留，復原回到原本", async () => {
    const page = await editMode();

    await page.fill(within(card("早餐")).getByLabelText("時間"), "13:00");
    // While typing, the card does not move and nothing is written back yet.
    expect(editing()).toEqual(["早餐", "午餐", "晚班機"]);
    expect(stored()).toBe(ORIGINAL);

    await saved(page);
    expect(order()).toEqual(["午餐", "早餐", "晚班機"]);
    expect(stored()).toBe(TRIP(LUNCH + BREAKFAST("13:00") + FLIGHT("19:00", "2099-03-01T21:00")));

    await waitFor(() => expect(status().textContent).toContain("已儲存修改"));
    await page.user.click(within(status()).getByRole("button", { name: "復原" }));
    await waitFor(() => expect(order()).toEqual(["早餐", "午餐", "晚班機"]));
    expect(stored()).toBe(ORIGINAL);
});

test("一次改好幾張卡，按一次完成就一起存，一個復原全部退回", async () => {
    const page = await editMode();

    await page.fill(within(card("早餐")).getByLabelText("說明"), "改過的早餐");
    await page.fill(within(card("午餐")).getByLabelText("地址"), "Via Roma 1");
    await page.fill(within(card("午餐")).getByLabelText("標題"), "午餐改名");
    await saved(page);

    expect(stored()).toBe(
        TRIP(`      - time: '09:00'
        title: 早餐
        desc: 改過的早餐
      - time: '12:00'
        title: 午餐改名
        address: Via Roma 1
${FLIGHT("19:00", "2099-03-01T21:00")}`),
    );

    await waitFor(() => expect(status().textContent).toContain("已儲存修改"));
    await page.user.click(within(status()).getByRole("button", { name: "復原" }));
    await waitFor(() => expect(stored()).toBe(ORIGINAL));
});

test("時間可以在起訖時間和文字之間切換，切過去會帶入原本寫的時間", async () => {
    const page = await editMode();

    // Start and end times come first: that encourages the form the app can read.
    expect(
        within(within(card("午餐")).getByRole("group", { name: "時間寫法" }))
            .getAllByRole("button")
            .map((el) => el.textContent.trim()),
    ).toEqual(["起訖時間", "文字"]);
    await page.user.click(within(card("午餐")).getByRole("button", { name: "起訖時間" }));
    expect(within(card("午餐")).getByLabelText<HTMLInputElement>("開始").value).toBe("12:00");
    await page.fill(within(card("午餐")).getByLabelText("結束"), "13:30");

    await page.user.click(within(card("晚班機")).getByRole("button", { name: "文字" }));
    expect(within(card("晚班機")).getByLabelText<HTMLInputElement>("時間").value).toBe(
        "19:00 - 21:00",
    );

    await saved(page);
    expect(stored()).toBe(
        TRIP(`${BREAKFAST("09:00")}      - start: '2099-03-01T12:00'
        end: '2099-03-01T13:30'
        title: 午餐
      - time: '19:00 - 21:00'
        title: 晚班機
`),
    );
});

test("存不了的不放人走：卡片上說原因、toast 指出是哪一張，改好再按完成才存", async () => {
    const page = await editMode();

    await page.fill(within(card("早餐")).getByLabelText("標題"), "");
    // The card whose title was cleared can only be told by its description, so find the card upward
    // from there.
    const breakfast = screen.getByDisplayValue(/第一行/).closest<HTMLElement>(".panel")!;
    await page.user.click(within(card("午餐")).getByRole("button", { name: "文字" }));
    await page.fill(within(card("午餐")).getByLabelText("時間"), "");
    await finish(page);

    await waitFor(() => expect(status().textContent).toContain("「未命名事件」：標題不能空白"));
    expect(within(breakfast).getByRole("alert").textContent).toContain("標題不能空白");
    expect(within(card("午餐")).getByRole("alert").textContent).toContain("時間不能空白");
    expect(titleInputs()).toHaveLength(3);
    expect(stored()).toBe(ORIGINAL);

    await page.fill(within(breakfast).getByLabelText("標題"), "早餐");
    await page.fill(within(card("午餐")).getByLabelText("時間"), "12:00");
    await saved(page);
    expect(stored()).toBe(ORIGINAL);
});

test("起訖時間的結束早於開始時算到隔天，像紅眼班機", async () => {
    const page = await editMode();

    await page.fill(within(card("晚班機")).getByLabelText("開始"), "23:30");
    await page.fill(within(card("晚班機")).getByLabelText("結束"), "06:10");
    await saved(page);
    expect(stored()).toBe(TRIP(BREAKFAST("09:00") + LUNCH + FLIGHT("23:30", "2099-03-02T06:10")));
});

test("事件可以插入、刪除、上下移動；手動排的順序存檔時保留，新加的照時間就位，沒填的不存", async () => {
    const page = await editMode();

    await page.user.click(within(card("晚班機")).getByRole("button", { name: "上移" }));
    expect(editing()).toEqual(["早餐", "晚班機", "午餐"]);
    // The top one cannot move up, and the bottom one cannot move down.
    expect(
        within(card("早餐")).getByRole<HTMLButtonElement>("button", { name: "上移" }).disabled,
    ).toBe(true);
    expect(
        within(card("午餐")).getByRole<HTMLButtonElement>("button", { name: "下移" }).disabled,
    ).toBe(true);

    await page.user.click(within(card("午餐")).getByRole("button", { name: "刪除這個事件" }));
    expect(editing()).toEqual(["早餐", "晚班機"]);

    await page.user.click(within(card("早餐")).getByRole("button", { name: "在下方插入事件" }));
    expect(editing()).toEqual(["早餐", "", "晚班機"]);
    const inserted = titleInputs()[1]!.closest<HTMLElement>(".panel")!;
    await page.fill(within(inserted).getByLabelText("標題"), "咖啡");
    await page.fill(within(inserted).getByLabelText("開始"), "20:00");

    // One that was added but never filled in is simply dropped on save, without stopping anyone; a
    // single empty phone row counts as not filled in too.
    await page.user.click(screen.getByRole("button", { name: "新增事件" }));
    expect(editing()).toEqual(["早餐", "咖啡", "晚班機", ""]);
    const blank = titleInputs()[3]!.closest<HTMLElement>(".panel")!;
    await page.user.click(within(blank).getByRole("button", { name: "新增欄位" }));
    await page.user.click(within(blank).getByRole("button", { name: "電話" }));

    await saved(page);
    // The late flight was moved by hand and its time did not change, so it stays; coffee at 20:00
    // is wrong before the late flight at 19:00, so it goes to its place after it.
    expect(order()).toEqual(["早餐", "晚班機", "咖啡"]);
    expect(stored()).toBe(
        TRIP(`${BREAKFAST("09:00")}${FLIGHT("19:00", "2099-03-01T21:00")}      - start: '2099-03-01T20:00'
        title: 咖啡
`),
    );
});

test("事件的其他欄位：類型、當地名稱、條列、地點、連結都能加能改能刪", async () => {
    const page = await editMode();
    const lunch = () => card("午餐");

    // Fields not filled in are behind `新增欄位`; picking one takes it off the list.
    const add = async (name: string) => {
        await page.user.click(within(lunch()).getByRole("button", { name: "新增欄位" }));
        await page.user.click(within(lunch()).getByRole("button", { name }));
    };

    await page.user.selectOptions(within(lunch()).getByLabelText("類型"), "must-go");
    await add("當地名稱");
    await page.fill(within(lunch()).getByLabelText("當地名稱"), "Mercato Centrale");
    await add("條列");
    await page.fill(within(lunch()).getByLabelText("條列"), "記得帶現金");
    await add("連結");
    await page.fill(within(lunch()).getByLabelText("連結文字"), "官網");
    await page.fill(within(lunch()).getByLabelText("連結網址"), "https://example.com");
    // A place added and deleted again, or a bullet list added and never filled in, leaves no empty
    // shell behind.
    await add("地點");
    await page.user.click(within(lunch()).getByRole("button", { name: "刪除這個地點" }));
    await add("條列");

    await saved(page);
    expect(stored()).toBe(
        TRIP(`${BREAKFAST("09:00")}      - time: '12:00'
        title: 午餐
        type: must-go
        bullets:
          - 記得帶現金
        localName: Mercato Centrale
        links:
          - label: 官網
            url: https://example.com
${FLIGHT("19:00", "2099-03-01T21:00")}`),
    );
});

test("電話、Email 各有自己的新增鈕，只打號碼或信箱，存成 tel: / mailto:", async () => {
    const page = await editMode();
    const lunch = () => card("午餐");
    const add = async (name: string) => {
        await page.user.click(within(lunch()).getByRole("button", { name: "新增欄位" }));
        await page.user.click(within(lunch()).getByRole("button", { name }));
    };

    await add("電話");
    await page.fill(within(lunch()).getByLabelText("連結文字"), "訂位");
    // With a space in the number the chip would not show, so saving removes it.
    await page.fill(within(lunch()).getByLabelText("連結電話"), "+81 3 1234 5678");
    await add("Email");
    await page.fill(within(lunch()).getAllByLabelText("連結文字")[1]!, "客服");
    await page.fill(within(lunch()).getByLabelText("連結 Email"), "help@example.com");
    // A row without a number yet is a phone row too; saving it as it is leaves no empty shell with
    // only tel:.
    await add("電話");
    expect(within(lunch()).getAllByLabelText("連結電話")).toHaveLength(2);

    await saved(page);
    expect(stored()).toBe(
        TRIP(`${BREAKFAST("09:00")}      - time: '12:00'
        title: 午餐
        links:
          - label: 訂位
            url: tel:+81312345678
          - label: 客服
            url: mailto:help@example.com
${FLIGHT("19:00", "2099-03-01T21:00")}`),
    );
});

test("電話欄還沒填號碼就切到工具再回來，回來還是電話欄，填了號碼照樣存成 tel:", async () => {
    const page = await editMode();
    const lunch = () => card("午餐");

    await page.user.click(within(lunch()).getByRole("button", { name: "新增欄位" }));
    await page.user.click(within(lunch()).getByRole("button", { name: "電話" }));
    await page.fill(within(lunch()).getByLabelText("連結文字"), "訂位");
    // Leaving the tab and coming back rebuilds the whole edit card; only the draft survives.
    await page.user.click(navTab("工具"));
    await page.user.click(navTab("行程"));
    await waitFor(() =>
        expect(within(lunch()).getByLabelText<HTMLInputElement>("連結文字").value).toBe("訂位"),
    );
    await page.fill(within(lunch()).getByLabelText("連結電話"), "+81 3 1234 5678");

    await saved(page);
    expect(stored()).toBe(
        TRIP(`${BREAKFAST("09:00")}      - time: '12:00'
        title: 午餐
        links:
          - label: 訂位
            url: tel:+81312345678
${FLIGHT("19:00", "2099-03-01T21:00")}`),
    );
});

test("存檔被擋下時，只填了文字的電話欄還是電話欄，補上號碼再存照樣是 tel:", async () => {
    const page = await editMode();
    const lunch = () => card("午餐");

    await page.user.click(within(lunch()).getByRole("button", { name: "新增欄位" }));
    await page.user.click(within(lunch()).getByRole("button", { name: "電話" }));
    await page.fill(within(lunch()).getByLabelText("連結文字"), "訂位");
    await page.fill(within(card("早餐")).getByLabelText("標題"), "");
    const breakfast = screen.getByDisplayValue(/第一行/).closest<HTMLElement>(".panel")!;
    await finish(page);
    await waitFor(() => expect(status().textContent).toContain("標題不能空白"));

    await page.fill(within(lunch()).getByLabelText("連結電話"), "+81 3 1234 5678");
    await page.fill(within(breakfast).getByLabelText("標題"), "早餐");
    await saved(page);
    expect(stored()).toBe(
        TRIP(`${BREAKFAST("09:00")}      - time: '12:00'
        title: 午餐
        links:
          - label: 訂位
            url: tel:+81312345678
${FLIGHT("19:00", "2099-03-01T21:00")}`),
    );
});

test("已經存的 tel: 連結在編輯時是電話欄，只顯示號碼，改完還是 tel:", async () => {
    const withPhone = (url: string) =>
        TRIP(`${BREAKFAST("09:00")}      - time: '12:00'
        title: 午餐
        links:
          - label: 訂位
            url: '${url}'
${FLIGHT("19:00", "2099-03-01T21:00")}`);
    const page = await editMode(withPhone("tel:+81312345678"));

    const phone = within(card("午餐")).getByLabelText<HTMLInputElement>("連結電話");
    expect(phone.value).toBe("+81312345678");
    await page.fill(phone, "+81 3 8765 4321");

    await saved(page);
    expect(stored()).toBe(withPhone("tel:+81387654321"));
});

test("這一天的標題、節奏、天氣城市可以改，標題不能空白", async () => {
    const page = await editMode();

    await page.fill(screen.getByLabelText("今日節奏"), "慢慢走");
    await page.fill(screen.getByLabelText("天氣城市"), "Florence");
    await page.fill(screen.getByLabelText("這天的標題"), "");
    await finish(page);
    await waitFor(() => expect(status().textContent).toContain("這天的標題不能空白"));

    await page.fill(screen.getByLabelText("這天的標題"), "佛羅倫斯");
    await saved(page);
    expect(stored()).toBe(
        TRIP(BREAKFAST("09:00") + LUNCH + FLIGHT("19:00", "2099-03-01T21:00"), {
            day: "    pace: 慢慢走\n    city: Florence\n",
        }).replace("title: 第一天", "title: 佛羅倫斯"),
    );
});

test("總覽：行程名稱、城市、語言、地圖與住宿都能改，住宿可以新增和刪除", async () => {
    const page = await launchApp(ORIGINAL);
    await screen.findByRole("heading", { level: 2, name: "編輯測試" });
    await startEditing(page);

    await page.fill(await screen.findByLabelText("行程名稱"), "佛羅倫斯小旅行");
    await page.fill(screen.getByLabelText("天氣城市"), "Florence");
    await page.user.selectOptions(screen.getByLabelText("當地語言"), "ja");
    await page.user.selectOptions(screen.getByLabelText("地圖"), "naver");

    await page.fill(within(card("測試飯店")).getByLabelText("退房時間"), "10:00");
    await page.user.click(screen.getByRole("button", { name: "新增住宿" }));
    await page.fill(within(card("")).getByLabelText("標題"), "第二間飯店");
    // A new hotel continues from the previous one's checkout day.
    expect(within(card("第二間飯店")).getByLabelText<HTMLInputElement>("入住日期").value).toBe(
        "2099-03-02",
    );
    await page.user.click(within(card("測試飯店")).getByRole("button", { name: "刪除這個住宿" }));

    await saved(page);
    expect(stored()).toBe(
        TRIP(BREAKFAST("09:00") + LUNCH + FLIGHT("19:00", "2099-03-01T21:00"), {
            trip: "  lang: ja\n  mapProvider: naver\n  city: Florence\n",
            hotels: "    - title: 第二間飯店\n      start: '2099-03-02'\n      end: '2099-03-03'\n",
        }).replace("name: 編輯測試", "name: 佛羅倫斯小旅行"),
    );
});

const SECOND_DAY = (moved = "") =>
    `  - date: '2099-03-02'
    title: 第二天
    timeline:
      - time: '10:00'
        title: 皮蒂宮
${moved}`;
const dayChip = (n: number) => document.querySelectorAll<HTMLElement>("button[data-day]")[n]!;

test("事件可以搬到別天：時刻不變、日期跟著換，到了那天照時間就位", async () => {
    const TWO_DAYS = TRIP(BREAKFAST("09:00") + LUNCH + FLIGHT("19:00", "2099-03-01T21:00"), {
        laterDays: SECOND_DAY(),
    });
    const page = await editMode(TWO_DAYS);

    await page.user.selectOptions(within(card("晚班機")).getByLabelText("移到別天"), "2099-03-02");
    await waitFor(() => expect(status().textContent).toContain("已移到 03/02(一)"));
    await page.user.selectOptions(within(card("午餐")).getByLabelText("移到別天"), "2099-03-02");
    expect(editing()).toEqual(["早餐"]);

    await page.user.click(dayChip(1));
    await screen.findByLabelText("這天的標題");
    // Pitti Palace at 10:00, then lunch at 12:00, and the late flight at 19:00 last, whatever order
    // they were moved in.
    expect(editing()).toEqual(["皮蒂宮", "午餐", "晚班機"]);

    await saved(page);
    expect(stored()).toBe(
        TRIP(BREAKFAST("09:00"), {
            laterDays: SECOND_DAY(
                LUNCH +
                    FLIGHT("19:00", "2099-03-02T21:00").replace(
                        "2099-03-01T19:00",
                        "2099-03-02T19:00",
                    ),
            ),
        }),
    );
});

test("編輯中改了住宿日期，每一天的「回飯店休息」馬上跟著變，取消就回到原本", async () => {
    const page = await launchApp(ORIGINAL);
    await screen.findByRole("heading", { level: 2, name: "編輯測試" });
    await startEditing(page);

    await page.fill(within(card("測試飯店")).getByLabelText("退房日期"), "2099-03-03");
    await page.fill(within(card("測試飯店")).getByLabelText("入住日期"), "2099-03-02");
    await page.user.click(firstDayChip());
    await screen.findByLabelText("這天的標題");
    expect(screen.queryByText("回飯店休息")).toBeNull();

    page.answerDialogs(true);
    await page.user.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => expect(titleInputs()).toHaveLength(0));
    expect(screen.getByText("回飯店休息")).toBeTruthy();
});

/** Picks a date the way the native picker hands one over: whole, in one change. */
const pickDate = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
const dayChips = () => document.querySelectorAll("button[data-day]").length;

test("總覽的起訖日期：延長會補上自由活動的空白天，編輯中就能切過去改", async () => {
    const page = await launchApp(ORIGINAL);
    await screen.findByRole("heading", { level: 2, name: "編輯測試" });
    await startEditing(page);

    pickDate("結束日期", "2099-03-02");
    await waitFor(() => expect(dayChips()).toBe(2));
    await page.user.click(dayChip(1));
    expect(await screen.findByDisplayValue("自由活動")).toBeTruthy();

    await saved(page);
    expect(stored()).toBe(
        TRIP(BREAKFAST("09:00") + LUNCH + FLIGHT("19:00", "2099-03-01T21:00"), {
            laterDays: "  - date: '2099-03-02'\n    title: 自由活動\n    timeline: []\n",
        }),
    );
});

test("總覽的起訖日期：縮短掉有事件的天要先確認，結束早於開始會擋下來", async () => {
    const page = await launchApp(
        TRIP(BREAKFAST("09:00") + LUNCH + FLIGHT("19:00", "2099-03-01T21:00"), {
            laterDays: SECOND_DAY(),
        }),
    );
    await screen.findByRole("heading", { level: 2, name: "編輯測試" });
    await startEditing(page);

    pickDate("結束日期", "2099-02-28");
    await waitFor(() => expect(status().textContent).toContain("結束日不能早於開始日"));
    expect(screen.getByLabelText<HTMLInputElement>("結束日期").value).toBe("2099-03-02");

    page.answerDialogs(false, true);
    pickDate("開始日期", "2099-03-02");
    expect(page.dialogs).toEqual(["會拿掉 03/01(日) 這 1 天，連同上面的 3 個事件。確定嗎？"]);
    expect(dayChips()).toBe(2);
    expect(screen.getByLabelText<HTMLInputElement>("開始日期").value).toBe("2099-03-01");

    pickDate("開始日期", "2099-03-02");
    await waitFor(() => expect(dayChips()).toBe(1));
    await saved(page);
    expect(stored()).toBe(
        canonical(`trip:
  name: 編輯測試
  id: t-edit
  hotels:
${HOTEL}days:
${SECOND_DAY()}`),
    );
});

/** Edit mode on day 1, signed in to Drive with a token in hand, against a fake Drive. */
async function editModeOnDrive() {
    const page = createPage({ yaml: ORIGINAL });
    // Connected, with a token in hand: choosing the file has already used up the tap, so no sign-in
    // window may open.
    window.localStorage.setItem(
        "showmeway_gdrive_user",
        JSON.stringify({ email: "tester@example.com", name: "測試者" }),
    );
    window.localStorage.setItem(
        "showmeway_gdrive_token",
        JSON.stringify({ token: "app-test-token", expiresAt: Date.now() + 3600_000 }),
    );
    const drive = installFakeDrive(page);
    await page.goto("/");
    await waitFor(firstDayChip);
    await page.user.click(firstDayChip());
    await screen.findByRole("heading", { name: "第一天" });
    await startEditing(page);
    return { page, drive };
}

/** Picks `fileName` for `早餐` and uploads it under `name`, or under the file's own name. */
async function uploadTo(page: AppPage, fileName: string, name?: string) {
    await page.user.upload(
        within(card("早餐")).getByLabelText("選擇附件檔案"),
        new File(["%PDF-1.4"], fileName, { type: "application/pdf" }),
    );
    if (name !== undefined) await page.fill(within(card("早餐")).getByLabelText("上傳檔名"), name);
    await page.user.click(within(card("早餐")).getByRole("button", { name: "上傳" }));
    await waitFor(() => expect(status().textContent).toContain("已上傳"));
}

test("編輯中可以把車票上傳到這趟的 Drive 資料夾：先取名，檔名是日期加名稱，按完成後掛在那個事件上", async () => {
    const { page, drive } = await editModeOnDrive();

    await page.user.upload(
        within(card("早餐")).getByLabelText("選擇附件檔案"),
        new File(["%PDF-1.4"], "IMG_0123.pdf", { type: "application/pdf" }),
    );
    // The name starts as the original file name and is changed before uploading; Drive has nothing
    // until it is sent.
    expect(within(card("早餐")).getByLabelText<HTMLInputElement>("上傳檔名").value).toBe(
        "IMG_0123",
    );
    expect(drive.attachments()).toEqual([]);
    await uploadTo(page, "IMG_0123.pdf", "車票 去程");

    const tripFolder = drive.folders().find((folder) => folder.tripId === "t-edit");
    expect(drive.attachments().map(({ name, parents, size }) => ({ name, parents, size }))).toEqual(
        [{ name: "990301 車票 去程.pdf", parents: [tripFolder?.id], size: 8 }],
    );
    expect(within(card("早餐")).getByLabelText<HTMLInputElement>("附件名稱").value).toBe(
        "車票 去程",
    );

    await saved(page);
    expect(stored()).toBe(
        TRIP(`${BREAKFAST("09:00")}        attachments:
          - label: 車票 去程
            fileId: ${drive.attachments()[0]!.id}
${LUNCH}${FLIGHT("19:00", "2099-03-01T21:00")}`),
    );
    expect(drive.attachments()[0]!.trashed).toBeUndefined();
});

test("上傳了卻沒留在行程上的附件會從 Drive 丟進垃圾桶：放棄編輯，或存檔前刪掉", async () => {
    const { page, drive } = await editModeOnDrive();

    await uploadTo(page, "車票.pdf");
    page.answerDialogs(true);
    await page.user.click(screen.getByRole("button", { name: "取消" }));
    expect(page.dialogs).toEqual(["要放棄這次的修改嗎？這次上傳的附件也會從 Drive 刪掉。"]);
    await waitFor(() => expect(drive.attachments()[0]!.trashed).toBe(true));
    expect(stored()).toBe(ORIGINAL);

    await startEditing(page);
    await uploadTo(page, "訂位.pdf");
    await page.user.click(within(card("早餐")).getByRole("button", { name: "刪除這個附件" }));
    await saved(page);
    await waitFor(() => expect(drive.attachments()[1]!.trashed).toBe(true));
    expect(stored()).toBe(ORIGINAL);
});

test("沒連線 Google 時，上傳附件的按鈕先帶去連線", async () => {
    const page = await editMode();
    expect(within(card("早餐")).getByRole("button", { name: "連線 Google 後上傳" })).toBeTruthy();
    expect(page.dialogs).toEqual([]);
});

test("只有編輯模式才有輸入框，住宿節點不能改；草稿切分頁回來還在，取消前會先問", async () => {
    const page = await openDay();
    expect(titleInputs()).toHaveLength(0);
    expect(screen.getAllByRole("button", { name: "標記為已完成" })).toHaveLength(3);

    await startEditing(page);
    // The automatic `回飯店休息` stays text, and the check-in button is put away too.
    await waitFor(() => expect(titleInputs()).toHaveLength(3));
    expect(screen.getByText("回飯店休息")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "標記為已完成" })).toBeNull();
    // While editing, the title card's ⋯ is put away; the only ways out are the ✕ and ✓ at the right
    // of the date row.
    expect(screen.queryByRole("button", { name: "更多" })).toBeNull();

    await page.fill(within(card("早餐")).getByLabelText("說明"), "改過的說明");
    await page.user.click(navTab("工具"));
    await page.user.click(navTab("行程"));
    await waitFor(() =>
        expect(within(card("早餐")).getByLabelText<HTMLTextAreaElement>("說明").value).toBe(
            "改過的說明",
        ),
    );

    page.answerDialogs(false, true);
    await page.user.click(screen.getByRole("button", { name: "取消" }));
    expect(page.dialogs).toEqual(["要放棄這次的修改嗎？"]);
    expect(titleInputs()).toHaveLength(3);

    await page.user.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => expect(titleInputs()).toHaveLength(0));
    expect(stored()).toBe(ORIGINAL);

    // Nothing changed, so there is nothing to ask.
    await startEditing(page);
    await page.user.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => expect(titleInputs()).toHaveLength(0));
    expect(page.dialogs).toHaveLength(2);
});

test("總覽也能進編輯模式，切到某一天就能改；展開的那排再按一次就收起來", async () => {
    const page = await launchApp(ORIGINAL);
    await screen.findByRole("heading", { level: 2, name: "編輯測試" });

    // Sharing and editing are both inside the ⋯ beside the title: neither is used often, so the
    // title row is left to the reader.
    await page.user.click(screen.getByRole("button", { name: "更多" }));
    expect(screen.getByRole("button", { name: "分享行程" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "編輯行程" })).toBeTruthy();
    await page.user.click(screen.getByRole("button", { name: "更多" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "編輯行程" })).toBeNull());

    await startEditing(page);
    expect(await screen.findByLabelText("行程名稱")).toBeTruthy();
    expect(screen.getByRole("button", { name: "完成" })).toBeTruthy();

    await page.user.click(firstDayChip());
    await waitFor(() => expect(editing()).toEqual(["早餐", "午餐", "晚班機"]));
});
