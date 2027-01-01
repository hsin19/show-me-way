import { hopBaseUrl } from "$lib/config";
import { encodeShareToken } from "$lib/domain/share";
import { FIXTURE_YAML } from "$lib/testing/fixture-trip";
import { screen, waitFor, within } from "@testing-library/dom";
import { afterEach, expect, test } from "vite-plus/test";
import { type AppPage, createPage, navTab, openTripManagement, status } from "./harness";

// Share-link flows (src/lib/domain/share.ts + maybeImportSharedItinerary in src/lib/stores/trip.svelte.ts):
// a `#s=<token>` hash carries a whole compressed itinerary. An unrecognised trip is
// imported non-destructively — the current trip is parked as a profile, never
// overwritten — while a link carrying a trip this device already holds (same trip.id)
// offers to replace that copy first, and a copy only behind that. The hash is always
// stripped afterwards so a refresh never re-prompts.
// Tokens are built with the app's own encodeShareToken (share.ts is pure;
// CompressionStream/btoa exist in Node 18+). Everything here runs on Node's codecs;
// e2e/tests/share.spec.ts keeps one short-link round trip on the real engines.

// Derived from FIXTURE_YAML with distinct names/dates, so assertions can tell
// the imported trip from the seeded one. The id has to differ too: this stands for
// someone else's trip, and sharing the seed's id would land on the replace-mine flow
// these tests are not about.
const SHARED_YAML = FIXTURE_YAML.replace("id: t-fixture", "id: t-shared")
    .replace("name: 測試行程", "name: 分享行程")
    .replaceAll("2099-01-01", "2099-02-01")
    .replaceAll("2099-01-02", "2099-02-02")
    .replace("測試區域一", "分享區域一")
    .replace("測試區域二", "分享區域二")
    .replace("測試事件一", "分享事件一")
    .replace("測試事件二", "分享事件二")
    .replace("第一天的測試事件", "分享行程的第一天事件")
    .replace("第二天的測試事件", "分享行程的第二天事件")
    .replace("測試待辦項目", "分享待辦項目");

const expander = () => screen.getByRole("button", { name: /目前行程/ });

/** `button`'s accessible name as a role query computes it. */
function buttonName(button: HTMLElement): string {
    let name = "";
    screen.getAllByRole("button", {
        name: (computed, element) => {
            if (element === button) name = computed;
            return element === button;
        },
    });
    return name;
}

test("分享連結匯入：接受後成為新行程，原行程保留可切回", async () => {
    const page = createPage();
    const token = await encodeShareToken(SHARED_YAML);

    // confirm() fires during startup, so the answer has to be given before goto.
    page.answerDialogs(true);
    await page.goto(`/#s=${token}`);

    await waitFor(() => expect(status().textContent).toContain("已匯入"));
    expect(page.dialogs).toEqual([
        "偵測到分享的行程，要匯入為新行程嗎？（目前行程會保留，可隨時切回）",
    ]);
    await screen.findByRole("heading", { level: 2, name: "分享行程" });
    // clearShareHash: after the import the URL no longer carries the token, so a refresh does not
    // ask again
    expect(page.url()).not.toContain("#s=");

    // The original trip is parked as a profile (the import destroys nothing): the switcher (on the
    // `行程管理` page) shows it and can switch back
    await openTripManagement(page.user);
    await page.user.click(expander());
    const parked = await screen.findByRole("button", { name: /測試行程.*切換/ });

    // Origin badge: the imported trip is marked `來自分享`, the one already here is not, and the icon
    // legend shows up with it
    expect(buttonName(expander())).toMatch(/來自分享/);
    expect(buttonName(parked)).not.toMatch(/來自分享/);
    screen.getByText("來自分享");
});

test("分享連結匯入：無原行程時直接匯入無彈窗", async () => {
    const page = createPage({ yaml: null });
    const token = await encodeShareToken(SHARED_YAML);

    await page.goto(`/#s=${token}`);

    await waitFor(() => expect(status().textContent).toContain("已匯入"));
    expect(page.dialogs).toHaveLength(0);
    await screen.findByRole("heading", { level: 2, name: "分享行程" });
});

test("分享連結匯入：取消後維持原行程，網址 token 仍被清除", async () => {
    const page = createPage();
    const token = await encodeShareToken(SHARED_YAML);

    page.answerDialogs(false);
    await page.goto(`/#s=${token}`);

    await screen.findByRole("heading", { level: 2, name: "測試行程" });
    expect(page.dialogs).toHaveLength(1);
    // Cancelling means nothing was done, so no notice should say something was. The import's notice
    // goes out before the trip loads, so if it is not there when the heading appears, it never will
    // be.
    expect(status().textContent).toBe("");
    expect(page.url()).not.toContain("#s=");
});

test("無效的分享 token：提示內容無效並照常載入原行程", async () => {
    const page = createPage();

    // The token has to pass parseShareLink's base64url character check (otherwise it is silently
    // ignored, with no toast) but fail to decompress → the "content is invalid" error path.
    await page.goto("/#s=not-a-valid-token");

    await waitFor(() => expect(status().textContent).toContain("分享連結內容無效"));
    await screen.findByRole("heading", { level: 2, name: "測試行程" });
    expect(page.url()).not.toContain("#s=");
});

/** The trip.id of every trip on this device: the active one, and each parked one. */
function localTripIds(): { active: string | null; parked: (string | null)[] } {
    const idOf = (yaml: string | null) => yaml?.match(/^\s+id:\s*(\S+)/m)?.[1] ?? null;
    const parked = JSON.parse(window.localStorage.getItem("showmeway_profiles") ?? "[]") as {
        yaml: string;
    }[];
    return {
        active: idOf(window.localStorage.getItem("showmeway_user_yaml")),
        parked: parked.map((p) => idOf(p.yaml)),
    };
}

function backupCount(): number {
    return (JSON.parse(window.localStorage.getItem("showmeway_yaml_backups") ?? "[]") as unknown[])
        .length;
}

/**
 * Makes the local copy differ from what the link holds. Otherwise the receiving side sees "already
 * the same version" and skips, and the replace / copy branches never run. It changes the first
 * day's title, which the overview shows, so the screen tells which of the two was loaded.
 */
function ageLocalCopy(): void {
    const yaml = window.localStorage.getItem("showmeway_user_yaml")!;
    window.localStorage.setItem(
        "showmeway_user_yaml",
        yaml.replace("title: 測試區域一", "title: 舊版區域一"),
    );
}

/**
 * The overview shows the version in the link, not the local one ageLocalCopy changed. Both have the
 * same name and id, so this is the only place that reveals a version that was stored but not
 * reloaded, or that what was stored is really the old one.
 */
async function expectLinkVersionOnScreen(): Promise<void> {
    await screen.findByText("測試區域一");
    expect(screen.queryByText("舊版區域一")).toBeNull();
}

// The first question has to be about replacing: someone who confirms thinking they are saving a
// copy would lose the original.
const REPLACE_QUESTION =
    "「測試行程」你已經有這趟行程了。要用連結裡的版本覆蓋原本那份嗎？（可以復原）";
const COPY_QUESTION = "那要另外匯入成一份副本嗎？原本那份會保留。";

/** The ⋯ beside the title of the overview's hero card → `分享行程`. */
async function shareTripFromMenu({ user }: AppPage): Promise<void> {
    await user.click(screen.getByRole("button", { name: "更多" }));
    await user.click(screen.getByRole("button", { name: "分享行程" }));
}

/**
 * Shares your own trip and returns the link. The receiving side deliberately calls goto again on
 * the same page, so localStorage is shared — exactly the case of "this device already has the trip
 * the link brings", i.e. a second tab in the same browser.
 */
async function shareOwnTrip(page: AppPage): Promise<string> {
    await page.goto("/");
    await screen.findByRole("heading", { level: 2, name: "測試行程" });

    // `分享行程` is inside the ⋯ beside the title of the overview's hero card (as each day's `分享今日行程`
    // is). The harness removes navigator.share, so this takes the clipboard fallback and shows a
    // toast.
    await shareTripFromMenu(page);
    await waitFor(() => expect(status().textContent).toContain("分享連結已複製"));

    const sharedUrl = page.copiedText();
    expect(sharedUrl).toContain("#s=");
    return sharedUrl;
}

test("分享行程按鈕：連結帶回同一趟行程時，第一個選項是覆蓋原本那份", async () => {
    const page = createPage();
    const sharedUrl = await shareOwnTrip(page);
    ageLocalCopy();
    const before = localTripIds();

    page.answerDialogs(true);
    await page.goto(sharedUrl);

    await waitFor(() => expect(status().textContent).toContain("已用分享連結更新行程"));
    expect(page.dialogs).toEqual([REPLACE_QUESTION]);
    await screen.findByRole("heading", { level: 2, name: "測試行程" });
    await expectLinkVersionOnScreen();

    // The same trip stays the same trip: no second copy, and the same identity — with a new one,
    // the file in the cloud would no longer recognize it.
    const after = localTripIds();
    expect(after.parked).toHaveLength(0);
    expect(after.active).toBe(before.active);
    // It went into the backup ring before being replaced, so `行程管理` can restore it.
    expect(backupCount()).toBeGreaterThan(0);
});

test("分享行程按鈕：拒絕覆蓋後可以改成另存副本，副本會拿到自己的 trip.id", async () => {
    const page = createPage();
    const sharedUrl = await shareOwnTrip(page);
    ageLocalCopy();
    const before = localTripIds();

    // Cancels the first question (replace), confirms the second (copy).
    page.answerDialogs(false, true);
    await page.goto(sharedUrl);

    await waitFor(() => expect(status().textContent).toContain("已匯入"));
    expect(page.dialogs).toEqual([REPLACE_QUESTION, COPY_QUESTION]);

    // Two copies sharing one trip.id would fight over the same cloud file, so a copy must get a new
    // identity.
    const after = localTripIds();
    expect(after.parked).toEqual([before.active]);
    expect(after.active).toBeTruthy();
    expect(after.active).not.toBe(before.active);
});

test("分享行程按鈕：兩問都拒絕時什麼都不動，網址 token 仍被清除", async () => {
    const page = createPage();
    const sharedUrl = await shareOwnTrip(page);
    ageLocalCopy();
    const before = localTripIds();
    const yamlBefore = window.localStorage.getItem("showmeway_user_yaml");
    const backupsBefore = backupCount();

    page.answerDialogs(false, false);
    await page.goto(sharedUrl);

    await screen.findByRole("heading", { level: 2, name: "測試行程" });
    await screen.findByText("舊版區域一");
    expect(page.dialogs).toEqual([REPLACE_QUESTION, COPY_QUESTION]);
    expect(localTripIds()).toEqual(before);
    // Replacing keeps trip.id, so an unchanged id does not prove nothing was written: the local
    // copy must not change by a single character, and the backup ring must not gain an entry.
    expect(window.localStorage.getItem("showmeway_user_yaml")).toBe(yamlBefore);
    expect(backupCount()).toBe(backupsBefore);
    expect(status().textContent).toBe("");
    expect(page.url()).not.toContain("#s=");
});

// People reopen a lasting link to "see whether anything changed", and mostly nothing has; asking to
// replace then only teaches them to press cancel.
test("分享行程按鈕：連結裡的版本和本機一樣時不問也不寫，直接提示已是最新", async () => {
    const page = createPage();
    const sharedUrl = await shareOwnTrip(page);
    const before = localTripIds();
    const backupsBefore = backupCount();

    page.answerDialogs(true, true);
    await page.goto(sharedUrl);

    await waitFor(() => expect(status().textContent).toContain("已經是連結裡的版本"));
    expect(page.dialogs).toHaveLength(0);
    expect(localTripIds()).toEqual(before);
    expect(backupCount()).toBe(backupsBefore);
    expect(page.url()).not.toContain("#s=");
});

// Every test above takes the inline fallback: the harness blocks all requests to other origins, so
// hop is unreachable and sharing falls back to #s=. The short link (#h=<id>.<key>) tests below set
// up a fake hop server with page.route inside the test (a route added later wins over the harness's
// block).

/** `sent` is every request hop received: method, URL, headers and body, a line each. */
type HopStore = { uploaded: string; puts: { auth: string | null; url: string }[]; sent: string[] };

// The methods and headers the real hop allows through hono/cors, plus those browsers never
// preflight. A request beyond these never reaches hop: the browser fails the fetch at the
// preflight. Intercepting fetch means no browser does that for us, so the fake hop does it itself —
// one extra header that hop does not accept, and the app breaks here.
const HOP_CORS_METHODS = ["GET", "HEAD", "POST", "PUT", "DELETE"];
const HOP_CORS_HEADERS = [
    "authorization",
    "content-type",
    "accept",
    "accept-language",
    "content-language",
];

const BLOB_ID = "abcd1234";

/**
 * POST stores the body and GET returns it — which gives a real round trip through the app's own
 * encryption and decryption, with no server at all. PUT likewise overwrites the stored body, and
 * notes the bearer it came with. A route added later wins over an earlier one, so the receiving
 * side setting this up again with other opts is the same as another tab having its own route.
 */
function mockHop(
    page: AppPage,
    store: HopStore,
    opts: { getFails?: boolean; corrupt?: boolean } = {},
): void {
    page.route(`${hopBaseUrl()}/`, async (request) => {
        // happy-dom's Headers keeps the case the app wrote; by the spec it should be lower case.
        const unlisted = [...request.headers.keys()].filter(
            (name) => !HOP_CORS_HEADERS.includes(name.toLowerCase()),
        );
        if (!HOP_CORS_METHODS.includes(request.method) || unlisted.length > 0)
            throw new TypeError(`blocked by hop's CORS: ${request.method} ${unlisted.join(", ")}`);
        const body = await request.text();
        store.sent.push(
            [
                request.method,
                request.url,
                ...[...request.headers].map(([name, value]) => `${name}: ${value}`),
                body,
            ].join("\n"),
        );
        const { pathname } = new URL(request.url);
        if (request.method === "POST" && pathname === "/api/v1/blobs") {
            store.uploaded = body;
            return Response.json({
                id: BLOB_ID,
                editToken: "edit-token",
                expiresAt: Date.now() + 365 * 86400_000,
            });
        }
        // The real hop has something only under the id it handed out. A fake hop that ignored the
        // path would still give the ciphertext to an app that sent the whole `<id>.<key>` as the id
        // — and by then hop would already have the key.
        if (pathname !== `/api/v1/blobs/${BLOB_ID}`)
            return new Response("not found", { status: 404 });
        if (request.method === "PUT") {
            store.uploaded = body;
            store.puts.push({ auth: request.headers.get("authorization"), url: request.url });
            return Response.json({ id: BLOB_ID, expiresAt: Date.now() + 365 * 86400_000 });
        }
        if (opts.getFails) throw new TypeError("hop unreachable");
        if (opts.corrupt) return Response.json({ payload: "AAAAAAAAAAAAAAAAAAAA" });
        return Response.json({ id: BLOB_ID, kind: "blob", payload: store.uploaded });
    });
}

/** The key half of a link's `#h=<id>.<key>`. */
const keyOf = (url: string) => url.split(".").pop()!;

async function shareOwnTripShort(page: AppPage, store: HopStore): Promise<string> {
    mockHop(page, store);
    await page.goto("/");
    await screen.findByRole("heading", { level: 2, name: "測試行程" });

    await shareTripFromMenu(page);
    await waitFor(() => expect(status().textContent).toContain("已加密上傳"));

    const sharedUrl = page.copiedText();
    expect(sharedUrl).toContain("#h=");
    return sharedUrl;
}

/** Renames the trip in the `行程管理` editor and saves, which goes back to the trip tab. */
async function renameTripInEditor(page: AppPage, name: string): Promise<void> {
    const editor = document.querySelector<HTMLTextAreaElement>("#yaml-editor")!;
    const next = editor.value.replace("name: 測試行程", `name: ${name}`);
    await page.fill(editor, next);
    await page.user.click(screen.getByRole("button", { name: "儲存並解析" }));
    await screen.findByRole("heading", { level: 2, name });
}

test("短連結分享：上傳的是密文，連結短到可以做成 QR code", async () => {
    const page = createPage();
    const hop: HopStore = { uploaded: "", puts: [], sent: [] };
    const sharedUrl = await shareOwnTripShort(page, hop);

    // This line is the invariant the whole feature rests on: what leaves the device is ciphertext,
    // not the trip.
    expect(hop.uploaded.length).toBeGreaterThan(0);
    expect(hop.uploaded).not.toContain("測試行程");
    expect(hop.uploaded).not.toContain("測試事件一");
    // The key may only be in the URL fragment: if any URL, header or body hop receives has it, hop
    // can decrypt the trip itself.
    expect(hop.sent.join("\n")).not.toContain(keyOf(sharedUrl));

    // The old inline links were thousands of characters long, too long for a QR code. The live
    // site's is https://trip.hsin19.com/#h=<8 chars>.<22 chars> ≈ 58 characters.
    expect(sharedUrl.length).toBeLessThan(100);
});

/**
 * A browser without the Clipboard API (a page not on HTTPS): all it can do is select the text and
 * call `execCommand("copy")`, a command happy-dom does not have. When the browser refuses to copy,
 * it only returns `false` and throws nothing.
 */
function copyOnlyBySelecting(allowed: boolean): { allowed: boolean; copied: string } {
    const browser = { allowed, copied: "" };
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    Object.defineProperty(document, "execCommand", {
        configurable: true,
        value: () => {
            const field = document.querySelector<HTMLTextAreaElement>("body > textarea")!;
            if (browser.allowed)
                browser.copied = field.value.slice(field.selectionStart, field.selectionEnd);
            return browser.allowed;
        },
    });
    return browser;
}

afterEach(() => void Reflect.deleteProperty(document, "execCommand"));

test("沒有 Clipboard API 時：改用選取的方式複製連結，不會說成無法產生", async () => {
    const page = createPage();
    const browser = copyOnlyBySelecting(true);
    mockHop(page, { uploaded: "", puts: [], sent: [] });
    await page.goto("/");
    await screen.findByRole("heading", { level: 2, name: "測試行程" });

    await shareTripFromMenu(page);
    await waitFor(() => expect(status().textContent).toContain("分享連結已複製"));
    expect(browser.copied).toContain("#h=");
    expect(document.querySelector("body > textarea")).toBeNull();
});

// A tap stops counting after a few seconds. If the upload is a little slow, the browser refuses to
// copy and the user has to tap again.
test("瀏覽器不准複製時：照實說，仍然告知行程已上傳，再點一次就複製到", async () => {
    const page = createPage();
    const browser = copyOnlyBySelecting(false);
    mockHop(page, { uploaded: "", puts: [], sent: [] });
    await page.goto("/");
    await screen.findByRole("heading", { level: 2, name: "測試行程" });

    await shareTripFromMenu(page);
    await waitFor(() => {
        expect(status().textContent).toContain("複製失敗");
        expect(status().textContent).toContain("行程已加密上傳");
    });
    expect(status().textContent).not.toContain("已複製");

    browser.allowed = true;
    await page.user.click(screen.getByRole("button", { name: "再試一次" }));
    await waitFor(() => expect(status().textContent).toContain("分享連結已複製"));
    expect(browser.copied).toContain("#h=");
});

// The heart of lasting share links: sharing again does not make another link, it overwrites the
// ciphertext of the same id with the editToken, so a printed QR code never goes out of date. The
// key is only in the URL fragment; neither the PUT's URL nor its headers may carry it.
test("再次分享同一趟行程：更新同一條連結而不是換一條，收件端拿到新版本", async () => {
    const page = createPage();
    const hop: HopStore = { uploaded: "", puts: [], sent: [] };
    const firstUrl = await shareOwnTripShort(page, hop);
    const firstUpload = hop.uploaded;

    // Rename it and share again.
    await openTripManagement(page.user);
    // The `行程管理` page shows this link and offers to update it; the switcher marks the trip as
    // having a share link too.
    screen.getByText(/最後更新/);
    expect(buttonName(expander())).toMatch(/已分享連結/);
    await renameTripInEditor(page, "測試行程二版");

    await shareTripFromMenu(page);
    await waitFor(() => expect(status().textContent).toContain("分享連結已更新"));

    const secondUrl = page.copiedText();
    expect(secondUrl).toBe(firstUrl);
    expect(hop.puts).toHaveLength(1);
    expect(hop.puts[0]!.auth).toBe("Bearer edit-token");
    expect(hop.uploaded).not.toBe(firstUpload);
    const key = keyOf(firstUrl);
    expect(hop.puts[0]!.url).not.toContain(key);
    expect(hop.uploaded).not.toContain("測試行程二版");

    // The same link opened on another device shows the new version.
    mockHop(page, hop);
    page.answerDialogs(true);
    await page.goto(secondUrl);
    // This localStorage already holds version two, so the title says version two even if the link
    // cannot be decrypted; only this notice proves that the original key decrypted the new version.
    await waitFor(() => expect(status().textContent).toContain("已經是連結裡的版本"));
    await screen.findByRole("heading", { level: 2, name: "測試行程二版" });
    // Creating, updating and the receiving side's read: none of the three requests carries the key.
    expect(hop.sent.join("\n")).not.toContain(key);
});

/**
 * Becomes a device that does not have this trip yet: clears this origin's data. The dismissal of
 * the install prompt has to be put back — createPage writes it only once, at the start, so clearing
 * loses it, and the prompt's timed toast would share the status area with the one the test wants to
 * read.
 */
function becomeFreshDevice(): void {
    window.localStorage.clear();
    window.localStorage.setItem("showmeway_pwa_install_dismissed", String(Date.now()));
}

// The receiving side's background check: after the sender updates the same link, this device has to
// ask on its next launch rather than wait for the user to open the URL again. The key is the half
// of the link kept on this device, so none of this needs the address bar to still carry it.
test("收件端背景檢查：對方更新連結後，重開就問要不要更新", async () => {
    const page = createPage();
    const hop: HopStore = { uploaded: "", puts: [], sent: [] };
    const sharedUrl = await shareOwnTripShort(page, hop);
    const firstUpload = hop.uploaded;

    // The sender renames it and shares again: same link, same key, new ciphertext.
    await openTripManagement(page.user);
    await renameTripInEditor(page, "測試行程二版");
    await shareTripFromMenu(page);
    await waitFor(() => expect(status().textContent).toContain("分享連結已更新"));
    const secondUpload = hop.uploaded;

    becomeFreshDevice();
    hop.uploaded = firstUpload;
    mockHop(page, hop);
    await page.goto(sharedUrl);
    await screen.findByRole("heading", { level: 2, name: "測試行程" });

    // After the sender published the new version, the receiving side reopens.
    hop.uploaded = secondUpload;
    await page.goto("/");

    await screen.findByText("「測試行程二版」的分享連結有新版本");
    // Only a notice: until it is tapped, this device still has the old one.
    screen.getByRole("heading", { level: 2, name: "測試行程" });

    await page.user.click(screen.getByRole("button", { name: "更新" }));

    await screen.findByRole("heading", { level: 2, name: "測試行程二版" });
});

test("收件端手動檢查：提示出現後本機也改過，按「更新」會回到行程管理問要保留哪一份", async () => {
    const page = createPage();
    const hop: HopStore = { uploaded: "", puts: [], sent: [] };
    const sharedUrl = await shareOwnTripShort(page, hop);
    const firstUpload = hop.uploaded;
    await openTripManagement(page.user);
    await renameTripInEditor(page, "測試行程二版");
    await shareTripFromMenu(page);
    await waitFor(() => expect(status().textContent).toContain("分享連結已更新"));
    const secondUpload = hop.uploaded;

    becomeFreshDevice();
    hop.uploaded = firstUpload;
    mockHop(page, hop);
    await page.goto(sharedUrl);
    await screen.findByRole("heading", { level: 2, name: "測試行程" });
    hop.uploaded = secondUpload;
    await openTripManagement(page.user);
    await page.user.click(screen.getByRole("button", { name: "檢查更新" }));
    // The background check at startup may show the same notice first; the manual check's result is
    // there only once the button changes back from `檢查中…`.
    await screen.findByRole("button", { name: "檢查更新" });
    await screen.findByText("「測試行程二版」的分享連結有新版本");

    // Saving stays on the trip page, and the notice is still there.
    await renameTripInEditor(page, "本機改的行程");
    await page.user.click(screen.getByRole("button", { name: "更新" }));

    const strip = await screen.findByRole("alertdialog", {
        name: /這台裝置也改過，請選擇要保留哪一份/,
    });
    await page.user.click(within(strip).getByRole("button", { name: /兩份都留/ }));
    await page.user.click(await screen.findByRole("button", { name: "兩份都留" }));

    await screen.findByRole("heading", { level: 2, name: "本機改的行程（本機版）" });
    await openTripManagement(page.user);
    await page.user.click(expander());
    await screen.findByRole("button", { name: /測試行程二版.*切換/ });
});

test("短連結匯入：收件端解密後正常匯入，網址片段被清除", async () => {
    const page = createPage();
    const hop: HopStore = { uploaded: "", puts: [], sent: [] };
    const sharedUrl = await shareOwnTripShort(page, hop);
    ageLocalCopy();

    mockHop(page, hop);
    page.answerDialogs(true);
    await page.goto(sharedUrl);

    await waitFor(() => expect(status().textContent).toContain("已用分享連結更新行程"));
    await screen.findByRole("heading", { level: 2, name: "測試行程" });
    await expectLinkVersionOnScreen();
    expect(page.url()).not.toContain("#h=");
    // Fetching the ciphertext back needs only the id: the key goes from the URL fragment straight
    // to decryption and never through hop.
    expect(hop.sent.join("\n")).not.toContain(keyOf(sharedUrl));
});

test("短連結匯入：取不到密文時保留網址片段 —— 金鑰只存在於那裡", async () => {
    const page = createPage();
    const hop: HopStore = { uploaded: "", puts: [], sent: [] };
    const sharedUrl = await shareOwnTripShort(page, hop);

    mockHop(page, hop, { getFails: true });
    await page.goto(sharedUrl);

    await waitFor(() => expect(status().textContent).toContain("請檢查網路"));
    // Clearing it would destroy the key the user just scanned in, and not even a refresh brings it
    // back.
    expect(page.url()).toContain("#h=");
    await screen.findByRole("heading", { level: 2, name: "測試行程" });
});

test("短連結匯入：密文無法解密時提示內容無效並清除網址片段", async () => {
    const page = createPage();
    const hop: HopStore = { uploaded: "", puts: [], sent: [] };
    const sharedUrl = await shareOwnTripShort(page, hop);

    mockHop(page, hop, { corrupt: true });
    await page.goto(sharedUrl);

    await waitFor(() => expect(status().textContent).toContain("分享連結內容無效"));
    // A refresh will not make it decryptable, so there is no point in keeping this link.
    expect(page.url()).not.toContain("#h=");
});

// Deleting or resetting a trip only makes this device forget the credential for updates; the
// ciphertext stays on hop and anyone with the link can still open it. If the confirmation did not
// say so, deleting would read like revoking. Trips without a share link keep the original
// confirmation (profiles.test.ts).
test("有分享連結的行程：刪除與重置的確認框說明連結不會失效", async () => {
    const page = createPage();
    const hop: HopStore = { uploaded: "", puts: [], sent: [] };
    await shareOwnTripShort(page, hop);

    // After adding a trip, `測試行程`, which has the link, is parked as a row in the list
    await openTripManagement(page.user);
    const expander = () => screen.getByRole("button", { name: /目前行程/ });
    await page.user.click(expander());
    await page.user.click(screen.getByRole("button", { name: "新增行程" }));
    await waitFor(() => expect(status().textContent).toContain("已建立新行程"));
    await screen.findByRole("heading", { name: "行程管理" });
    await page.user.click(navTab("行程"));
    await screen.findByRole("heading", { level: 2, name: "下面一way-我的探索之旅" });
    await page.user.click(navTab("工具"));
    await waitFor(() => expect(expander().getAttribute("aria-expanded")).toBe("false"));
    await page.user.click(expander());

    await page.user.click(await screen.findByRole("button", { name: "刪除行程 測試行程" }));
    screen.getByText(
        /要刪除行程「測試行程」嗎？此動作無法復原。分享連結不會因此失效，拿到連結的人仍可開啟最後一版/,
    );
    await page.user.click(screen.getByRole("button", { name: "取消" }));

    await page.user.click(screen.getByRole("button", { name: "App 設定" }));
    await page.user.click(screen.getByRole("button", { name: "重置全部本機資料" }));
    screen.getByText(/且無法復原。已建立的分享連結不會失效，但這台裝置之後無法再更新或撤銷它們/);
});

test("收件端勾選清單後手動檢查更新：保留個人勾選、不觸發衝突、可展開查看變更，也可停止追蹤", async () => {
    const page = createPage();
    const hop: HopStore = { uploaded: "", puts: [], sent: [] };
    const sharedUrl = await shareOwnTripShort(page, hop);
    const firstUpload = hop.uploaded;

    // The sender first ticks a todo of their own: the share link should stay `已是最新`, and the tick
    // must not reach the receiving side after an update.
    await page.user.click(navTab("工具"));
    const senderTodo = await screen.findByRole<HTMLInputElement>("checkbox", {
        name: /測試待辦項目/,
    });
    await page.user.click(senderTodo);
    await waitFor(() => expect(senderTodo.checked).toBe(true));
    await openTripManagement(page.user);
    screen.getByText("已是最新");

    // The sender renames the trip and updates the link.
    await renameTripInEditor(page, "測試行程二版");
    await shareTripFromMenu(page);
    await waitFor(() => expect(status().textContent).toContain("分享連結已更新"));
    const secondUpload = hop.uploaded;

    // Switch to a brand-new receiving device and import the first version.
    becomeFreshDevice();
    hop.uploaded = firstUpload;
    mockHop(page, hop);
    await page.goto(sharedUrl);
    await screen.findByRole("heading", { level: 2, name: "測試行程" });

    // The receiving side ticks a todo of its own.
    await page.user.click(navTab("工具"));
    const receiverTodo = await screen.findByRole<HTMLInputElement>("checkbox", {
        name: /測試待辦項目/,
    });
    expect(receiverTodo.checked).toBe(false);
    await page.user.click(receiverTodo);
    await waitFor(() => expect(receiverTodo.checked).toBe(true));

    // After the sender publishes version two, the receiving side taps `檢查更新` in `行程管理` right away
    // (without waiting for the 10-minute cooldown).
    hop.uploaded = secondUpload;
    await openTripManagement(page.user);
    await page.user.click(screen.getByRole("button", { name: "檢查更新" }));

    // This must not count as a conflict: it only asks whether to update, with a `查看變更` to expand.
    await screen.findByText(/要更新成對方的版本嗎/);
    await page.user.click(screen.getByText("查看變更"));
    screen.getByText(/name: 測試行程二版/);

    await page.user.click(screen.getByRole("button", { name: "採用對方版本" }));
    await page.user.click(screen.getByRole("button", { name: "採用對方" }));

    await screen.findByRole("heading", { level: 2, name: "測試行程二版" });
    // The todo the receiving side had ticked must still be ticked!
    await page.user.click(navTab("工具"));
    await page.user.click(screen.getByRole("button", { name: "準備" }));
    const afterTodo = await screen.findByRole<HTMLInputElement>("checkbox", {
        name: /測試待辦項目/,
    });
    expect(afterTodo.checked).toBe(true);

    // Stop tracking: back in `行程管理`, tapping `停止追蹤` and confirming removes the `來自分享` badge and the
    // `分享來源` row.
    await openTripManagement(page.user);
    await page.user.click(screen.getByRole("button", { name: "停止追蹤" }));
    await page.user.click(screen.getByRole("button", { name: "確定停止" }));
    await waitFor(() => expect(status().textContent).toContain("已停止追蹤分享連結的更新"));
    expect(screen.queryByText("分享來源")).toBeNull();
    expect(buttonName(expander())).not.toMatch(/來自分享/);
});
