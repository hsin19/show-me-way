import { yamlFingerprint } from "$lib/domain/utils";
import type { TripSyncRecord } from "$lib/infra/http/gdrive";
import { FIXTURE_YAML } from "$lib/testing/fixture-trip";
import { screen, waitFor, within } from "@testing-library/dom";
import type { UserEvent } from "@testing-library/user-event";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { type FakeFile, installFakeDrive, md5Of } from "./fake-drive";
import { type AppPage, createPage, firstDayChip, navTab, openTripManagement } from "./harness";

// Google Drive sync. The stateful fake Drive in ./fake-drive.ts answers every googleapis.com
// endpoint, so push → pull → conflict is a real round trip, not a canned response per call.
//
// Most tests put a valid token cache into localStorage first, so `getValidToken` hits the cache and
// GIS is never loaded. Only the tests of signing in, reconnecting and an expired token have to
// replace the GIS script with a stub: as soon as the background finds the token expired it loads
// GIS, and the expiry notice waits for that too.
//
// No page-error assertions: an error escaping a component fails the whole vitest run.

const CLOUD_FILE_ID = "file-cloud-1";
const PROFILE_ID = "p-app";
const EXPIRED_NOTICE = "Google 雲端登入已過期，無法檢查行程更新";

/** Replaces FIXTURE_YAML's trip name, to tell which of the contents is on screen */
function yamlNamed(name: string): string {
    return FIXTURE_YAML.replace("name: 測試行程", `name: ${name}`);
}

/** This trip's copy in the cloud, identical to the local one. */
const CLOUD_COPY: FakeFile = {
    id: CLOUD_FILE_ID,
    name: "測試行程.yaml",
    content: FIXTURE_YAML,
    tripId: "t-fixture",
};
/**
 * Both sides matched at the last sync (`localHash` is a real fingerprint, which is what makes it
 * "unchanged here").
 */
const IN_SYNC: TripSyncRecord = {
    fileId: CLOUD_FILE_ID,
    remoteMd5: md5Of(FIXTURE_YAML),
    localHash: yamlFingerprint(FIXTURE_YAML),
};
/**
 * localHash is an old one → this device counts as edited too, so the button starts as `上傳`, not
 * `同步`.
 */
const LOCALLY_EDITED: TripSyncRecord = { ...IN_SYNC, localHash: "stale-fingerprint" };

/**
 * Starts out `已連線`; call it after `createPage` and before `goto`. It plants a token cache, not a
 * fake window.google, so GIS is not involved at all; with a `record`, the trip is already bound to
 * a cloud file.
 */
function seedConnected(options: { expiredToken?: boolean; record?: TripSyncRecord } = {}): void {
    const storage = window.localStorage;
    storage.setItem(
        "showmeway_gdrive_user",
        JSON.stringify({ email: "tester@example.com", name: "測試者" }),
    );
    storage.setItem(
        "showmeway_gdrive_token",
        JSON.stringify({
            token: "app-test-token",
            expiresAt: Date.now() + (options.expiredToken ? -3600_000 : 3600_000),
        }),
    );
    if (options.record)
        storage.setItem("showmeway_gdrive_trips", JSON.stringify({ [PROFILE_ID]: options.record }));
    storage.setItem("showmeway_active_profile", PROFILE_ID);
}

const GIS_SCRIPT_SRC = "https://accounts.google.com/gsi/client";

/**
 * Replaces the GIS SDK with a stub: the GIS script the app injects is answered from here instead of
 * the network (it defines window.google after a moment and fires load), and initTokenClient returns
 * a token with the drive.file scope at once, so both loadGoogleSignIn and requestGoogleAccessToken
 * (scope check included) really run. Until this is installed, happy-dom fires error for an external
 * script on the spot, just like a request the fixture blocks. Only the user's own tap asks it for a
 * token; the background at most loads the SDK ahead. `popups` is how many times a token was asked
 * for — the real GIS opens a window each time; `sdkRequested` is whether the app has injected the
 * GIS script, token or not.
 *
 * `popupClosed` reproduces GIS's `popup_closed`: `before-token` is the race seen on iOS, where the
 * window is judged closed first and the token still arrives a little later; `instead-of-token` is
 * the user really closing the window.
 */
function installGisStub(options: { popupClosed?: "before-token" | "instead-of-token" } = {}): {
    popups: () => number;
    sdkRequested: () => boolean;
} {
    let popups = 0;
    let sdkRequested = false;
    const google = {
        accounts: {
            oauth2: {
                initTokenClient: (config: {
                    callback: (resp: object) => void;
                    error_callback?: (err: unknown) => void;
                }) => ({
                    requestAccessToken: () => {
                        popups++;
                        const grant = () =>
                            config.callback({
                                access_token: "gis-token",
                                expires_in: 3600,
                                scope: "https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/userinfo.email",
                            });
                        if (!options.popupClosed) {
                            grant();
                            return;
                        }
                        config.error_callback?.(
                            Object.assign(new Error("Popup window closed"), {
                                type: "popup_closed",
                            }),
                        );
                        if (options.popupClosed === "before-token") setTimeout(grant, 50);
                    },
                }),
            },
        },
    };
    const head = document.head;
    const append = head.appendChild.bind(head);
    const served = vi
        .spyOn(head, "appendChild")
        .mockImplementation(<T extends Node>(node: T): T => {
            if (!(node instanceof HTMLScriptElement) || node.src !== GIS_SCRIPT_SRC)
                return append(node);
            sdkRequested = true;
            // A download takes a moment, and the button says `準備 Google 登入…` for that long.
            setTimeout(() => {
                Object.defineProperty(window, "google", { configurable: true, value: google });
                node.dispatchEvent(new Event("load"));
            }, 50);
            return node;
        });
    // Tests in one file share a window: without this cleanup, the next one already has GIS before
    // it taps.
    onTestFinished(() => {
        served.mockRestore();
        Reflect.deleteProperty(window, "google");
    });
    return { popups: () => popups, sdkRequested: () => sdkRequested };
}

/**
 * Opens `/` and waits for the trip to load: the nav is there from the start, but the `行程管理` page
 * can mount only after the trip has loaded.
 */
async function gotoLoaded(page: AppPage): Promise<void> {
    await page.goto("/");
    await waitFor(firstDayChip);
}

/**
 * Clicks and waits for it to really become `checked`: the box is redrawn from the store, not set by
 * the click.
 */
async function setChecked(user: UserEvent, box: HTMLInputElement, checked: boolean): Promise<void> {
    await user.click(box);
    await waitFor(() => expect(box.checked).toBe(checked));
}

/**
 * Lets the microtasks still queued after an anchor finish before asserting that something is
 * absent: the background check decides on its notice after the listing fails, a few awaits later,
 * so checking as soon as the anchor appears would get in first and pass for nothing.
 */
function settle(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

const expander = () => screen.getByRole("button", { name: /目前行程/ });
const yamlEditor = () => screen.getByLabelText<HTMLTextAreaElement>("行程資料 (YAML)");

test("連線 Google：走完 GIS 流程並把行程建立成雲端檔", async () => {
    const page = createPage();
    const drive = installFakeDrive(page);
    const gis = installGisStub();
    await gotoLoaded(page);
    const { user } = page;

    await user.click(navTab("工具"));
    await user.click(screen.getByRole("button", { name: "App 設定" }));
    await screen.findByText("未連線");
    // At the first sign-in GIS is not loaded yet, so this tap only loads it — by the time it had
    // loaded, the tap would long have expired and the window would be blocked. The tap after that
    // opens the window.
    await user.click(screen.getByRole("button", { name: "登入 Google" }));
    await screen.findByRole("button", { name: "準備 Google 登入…" });
    expect(gis.popups()).toBe(0);
    await user.click(await screen.findByRole("button", { name: "登入 Google" }));

    await screen.findByText("已連線");
    screen.getByText("測試者 (tester@example.com)");

    await openTripManagement(user);
    await user.click(
        await screen.findByRole("button", { name: "上傳此行程至 Google Drive (建立新檔案)" }),
    );
    await screen.findByText(/已建立雲端備份/);

    expect(drive.list()).toHaveLength(1);
    expect(drive.list()[0]?.content).toContain("name: 測試行程");
    // It goes into the trip's own folder, which starts with the year and month of departure and is
    // recognized by trip.id.
    expect(drive.folders()).toHaveLength(1);
    const [folder] = drive.folders();
    expect(folder).toMatchObject({
        name: "209901 測試行程",
        parents: ["folder-showmeway"],
        tripId: "t-fixture",
    });
    expect(drive.list()[0]?.parents).toEqual([folder?.id]);
    // Only the tap that connected opened a window: the upload uses the token stored back then.
    expect(gis.popups()).toBe(1);

    // Once bound, the switcher marks this trip as `已同步雲端`
    await screen.findByRole("button", { name: /目前行程.*已同步雲端/ });
});

// The slot of a fresh install (or after resetting to the default) only shows the template; storage
// has nothing. What is uploaded has to be the saved copy with its trip.id, or the cloud file cannot
// say which trip it is, and the button must not just close the panel either.
test("空的行程上傳：先存成這趟行程再傳，雲端檔帶著 trip.id", async () => {
    const page = createPage({ yaml: null });
    const drive = installFakeDrive(page);
    seedConnected();
    await gotoLoaded(page);
    const { user } = page;

    await openTripManagement(user);
    // The template reaches the editor asynchronously; until then the editor has nothing to save.
    await waitFor(() => expect(yamlEditor().value).toMatch(/trip:/));
    await user.click(
        await screen.findByRole("button", { name: "上傳此行程至 Google Drive (建立新檔案)" }),
    );
    await screen.findByText(/已建立雲端備份/);

    expect(drive.list()).toHaveLength(1);
    const stored = window.localStorage.getItem("showmeway_user_yaml");
    expect(drive.list()[0]?.content).toBe(stored);
    expect(stored).toMatch(/^ {2}id: \S+$/m);
    await screen.findByRole("button", { name: /目前行程.*已同步雲端/ });
});

test("重新綁定：登出再登入後靠 trip.id 認回雲端檔案，不是當成沒備份過", async () => {
    // Signing out keeps the trip but not the sync record — before the fix this showed `建立新檔案`, and
    // tapping it made one more duplicate cloud file.
    const page = createPage();
    const drive = installFakeDrive(page, [CLOUD_COPY]);
    seedConnected();
    await gotoLoaded(page);

    await openTripManagement(page.user);

    // Same content → it takes back a complete base for comparing, so the button stays at `同步`, not
    // `上傳`.
    await screen.findByRole("button", { name: "同步行程 (比對本地與雲端內容差異)" });
    expect(drive.counts().downloads).toBe(0);
    expect(drive.list()).toHaveLength(1);
});

test("按一下同步：雲端較新時先給下載按鈕，再按一次才真的換掉畫面上的行程", async () => {
    const cloudYaml = yamlNamed("雲端版行程");
    const page = createPage();
    const drive = installFakeDrive(page, [CLOUD_COPY]);
    // Both sides matched at the last sync.
    seedConnected({ record: IN_SYNC });
    await gotoLoaded(page);
    const { user } = page;

    await openTripManagement(user);
    const syncButton = await screen.findByRole("button", {
        name: "同步行程 (比對本地與雲端內容差異)",
    });
    // The cloud changes only after `行程管理` is open and the list is fetched: the button does not know
    // yet, and only this tap can find out.
    drive.write(CLOUD_FILE_ID, cloudYaml);
    await user.click(syncButton);

    // The first tap only checks: the button becomes `下載`, and the local content is not touched yet.
    await screen.findByText(/有新版本，可以下載更新/);
    expect(drive.counts().downloads).toBe(0);
    const downloadButton = screen.getByRole("button", { name: "下載雲端最新版本 (覆蓋本機)" });

    await user.click(downloadButton);

    await screen.findByText(/已載入雲端版本/);
    // It was really applied: the trip tab shows the new name, not just a toast that says so.
    await user.click(navTab("行程"));
    await screen.findByRole("heading", { name: "雲端版行程" });
    // It went into the backup ring before being replaced, so it can be restored.
    await openTripManagement(user);
    await screen.findByRole("button", { name: /測試行程.*還原/ });
});

// A file edited by hand on the Drive website, or pushed by another tool, does not look like what
// the app writes. The app stores only its own format, so after a download this reads as "changed
// here", and one upload brings the cloud back to the app's format — that is the repair; nothing
// else handles it.
test("雲端檔被手改過：下載後認得出來，按上傳才把雲端修回 app 的格式", async () => {
    const page = createPage();
    const drive = installFakeDrive(page, [CLOUD_COPY]);
    seedConnected({ record: IN_SYNC });
    await page.goto("/");
    const { user } = page;
    // The list from startup has already arrived and the file is edited by hand only afterwards:
    // comparing with that old list after the download would wrongly report a conflict.
    await screen.findByRole("heading", { level: 2, name: "測試行程" });
    await waitFor(() => expect(drive.counts().listings).toBeGreaterThan(0));
    drive.write(CLOUD_FILE_ID, `# 在 Drive 網頁上手改\n${yamlNamed("手改過的行程")}`);

    await openTripManagement(user);
    await user.click(screen.getByRole("button", { name: "同步行程 (比對本地與雲端內容差異)" }));
    await user.click(await screen.findByRole("button", { name: "下載雲端最新版本 (覆蓋本機)" }));
    await screen.findByText(/已載入雲端版本/);

    // Recognized: saved in the app's format it differs from what was downloaded, so the button
    // turns into an upload and coming back to the foreground suggests one — not a false report that
    // both sides changed — and nothing is sent before the tap. The foreground check gets to the
    // cloud half only after the notice appears, so let it finish before making sure there is no
    // conflict.
    await screen.findByRole("button", { name: "上傳本機異動到 Google Drive (覆蓋雲端版本)" });
    page.setVisibility("visible");
    await screen.findByText("行程有改動還沒上傳到 Google Drive");
    await settle();
    expect(screen.queryByText(/雲端與本機都有修改，請選擇要保留哪一份/)).toBeNull();
    expect(drive.counts().uploads).toBe(0);

    await user.click(await screen.findByRole("button", { name: "上傳" }));

    await waitFor(() => expect(drive.counts().uploads).toBe(1));
    expect(drive.read(CLOUD_FILE_ID)).toBe(yamlNamed("手改過的行程"));
    await screen.findByRole("button", { name: "同步行程 (比對本地與雲端內容差異)" });
});

test("按一下上傳：本機與雲端都改過時停下來問，且兩側都不動", async () => {
    const page = createPage();
    const drive = installFakeDrive(page, [CLOUD_COPY]);
    seedConnected({ record: LOCALLY_EDITED });
    await gotoLoaded(page);
    const { user } = page;

    await openTripManagement(user);
    const uploadButton = await screen.findByRole("button", {
        name: "上傳本機異動到 Google Drive (覆蓋雲端版本)",
    });
    // The cloud changes only after the list is fetched, so the button still says upload; only the
    // tap finds that both sides changed.
    drive.write(CLOUD_FILE_ID, yamlNamed("雲端版行程"));
    await user.click(uploadButton);

    await screen.findByRole("alertdialog", { name: /都改過/ });
    // Nothing was uploaded, and the cloud content is untouched.
    expect(drive.counts().uploads).toBe(0);
    expect(drive.read(CLOUD_FILE_ID)).toContain("name: 雲端版行程");

    await user.click(screen.getByRole("button", { name: "採用雲端版本" }));
    await user.click(screen.getByRole("button", { name: "採用雲端" }));

    await user.click(navTab("行程"));
    await screen.findByRole("heading", { name: "雲端版行程" });
});

test("衝突時選擇保留本機：雲端內容被本機取代", async () => {
    const page = createPage();
    // Before opening, another device had already changed the cloud, and this one has edits not
    // uploaded yet.
    const drive = installFakeDrive(page, [{ ...CLOUD_COPY, content: yamlNamed("雲端版行程") }]);
    seedConnected({ record: LOCALLY_EDITED });
    await gotoLoaded(page);
    const { user } = page;

    // The background listing already saw that both sides changed: `行程管理` opens on the conflict,
    // rather than first offering an upload button that reports one when tapped.
    await openTripManagement(user);
    await screen.findByRole("alertdialog", { name: /都改過/ });
    expect(
        screen.getByRole<HTMLButtonElement>("button", { name: "請先在上方解決雲端衝突" }).disabled,
    ).toBe(true);

    await user.click(screen.getByRole("button", { name: "保留本機版本" }));
    await user.click(screen.getByRole("button", { name: "覆蓋雲端" }));

    await screen.findByText(/已以本機版本覆蓋雲端/);
    expect(drive.read(CLOUD_FILE_ID)).toContain("name: 測試行程");
});

test("衝突時兩份都留：雲端版成為這趟行程，本機版另存成新行程", async () => {
    const page = createPage();
    const drive = installFakeDrive(page, [{ ...CLOUD_COPY, content: yamlNamed("雲端版行程") }]);
    seedConnected({ record: LOCALLY_EDITED });
    await gotoLoaded(page);
    const { user } = page;

    await openTripManagement(user);
    await screen.findByRole("alertdialog", { name: /都改過/ });

    await user.click(screen.getByRole("button", { name: /兩份都留/ }));
    await user.click(screen.getByRole("button", { name: "兩份都留" }));

    // The local copy stays on screen; it was renamed so the two can be told apart.
    await screen.findByRole("heading", { level: 2, name: "測試行程（本機版）" });
    // The cloud copy was not overwritten, and became another, parked trip.
    expect(drive.read(CLOUD_FILE_ID)).toContain("name: 雲端版行程");
    expect(drive.counts().uploads).toBe(0);

    await openTripManagement(user);
    await user.click(expander());
    await screen.findByRole("button", { name: /雲端版行程.*切換/ });

    // The two trips must have different identities, or they would fight over the same cloud file.
    const idOf = (yaml: string | null) => yaml?.match(/^\s+id:\s*(\S+)/m)?.[1] ?? null;
    const parked = JSON.parse(window.localStorage.getItem("showmeway_profiles") ?? "[]") as {
        yaml: string;
    }[];
    const active = idOf(window.localStorage.getItem("showmeway_user_yaml"));
    // The binding stays with the original slot, so the cloud version keeps t-fixture; the local
    // version is the new trip.
    expect(parked.map((p) => idOf(p.yaml))).toEqual(["t-fixture"]);
    expect(active).toBeTruthy();
    expect(active).not.toBe("t-fixture");
});

test("雲端行程清單：載入為新行程，原行程仍可切回；刪除後該列消失", async () => {
    const page = createPage();
    installFakeDrive(page, [
        {
            id: CLOUD_FILE_ID,
            name: "另一趟旅行",
            content: yamlNamed("另一趟旅行").replace("id: t-fixture", "id: t-other"),
        },
    ]);
    seedConnected();
    await gotoLoaded(page);
    const { user } = page;

    await openTripManagement(user);
    await user.click(expander());
    await user.click(await screen.findByRole("button", { name: /另一趟旅行.*載入/ }));
    await user.click(screen.getByRole("button", { name: "確定載入" }));

    await screen.findByText(/已從 Google Drive 載入/);
    await user.click(navTab("行程"));
    await screen.findByRole("heading", { name: "另一趟旅行" });

    // The original trip is parked as a profile, not overwritten.
    await openTripManagement(user);
    await user.click(expander());
    const parked = await screen.findByRole("button", { name: /測試行程.*切換/ });
    // The cloud file is bound to the trip just loaded, not to the one on screen before: importing
    // swaps the active slot, so an id noted before loading now points to the parked original.
    screen.getByRole("button", { name: /目前行程.*另一趟旅行.*已同步雲端/ });
    expect(within(parked).queryByRole("img", { name: "已同步雲端" })).toBeNull();
});

test("雲端行程清單：別的工具寫過、標成 text/x-yaml 的行程照樣列出來", async () => {
    const page = createPage();
    installFakeDrive(page, [
        {
            id: CLOUD_FILE_ID,
            name: "另一趟旅行",
            content: yamlNamed("另一趟旅行").replace("id: t-fixture", "id: t-other"),
            mimeType: "text/x-yaml",
        },
    ]);
    seedConnected();
    await gotoLoaded(page);
    const { user } = page;

    await openTripManagement(user);
    await user.click(expander());
    await screen.findByRole("button", { name: /另一趟旅行.*載入/ });
});

// A share link is metadata: it is uploaded in appProperties, so another device on the same Google
// account can update the same link, while the YAML a recipient decrypts has neither the key nor the
// editToken.
const SHARE_KEY = "KKKKKKKKKKKKKKKKKKKKKK";
const SHARE_PROPERTY = `sh0rt1d.${SHARE_KEY}.edit-token`;

test("分享連結上傳：進 appProperties 而不是行程內容", async () => {
    const page = createPage();
    const drive = installFakeDrive(page);
    seedConnected();
    const [id, key, editToken] = SHARE_PROPERTY.split(".");
    window.localStorage.setItem(
        "showmeway_share_links",
        JSON.stringify({
            [PROFILE_ID]: {
                id,
                key,
                editToken,
                createdAt: "2026-09-04T00:00:00.000Z",
                updatedAt: "2026-09-04T00:00:00.000Z",
                expiresAt: null,
            },
        }),
    );
    await gotoLoaded(page);
    const { user } = page;

    await openTripManagement(user);
    await user.click(
        await screen.findByRole("button", { name: "上傳此行程至 Google Drive (建立新檔案)" }),
    );
    await screen.findByText(/已建立雲端備份/);

    const fileId = drive.list()[0]!.id;
    expect(drive.props(fileId).shareLink).toBe(SHARE_PROPERTY);
    // The file's content is what a recipient can get: neither the key nor the editToken may be in
    // it.
    expect(drive.read(fileId)).not.toContain(SHARE_KEY);
    expect(drive.read(fileId)).not.toContain("edit-token");
});

test("分享連結下載：另一台裝置從雲端認回同一條連結", async () => {
    const page = createPage();
    installFakeDrive(page, [
        { ...CLOUD_COPY, name: "測試行程", props: { shareLink: SHARE_PROPERTY, shareLinkAt: "" } },
    ]);
    // Bound to a cloud file, but with no record of a share link here — nobody ever shared from this
    // device.
    seedConnected({ record: IN_SYNC });
    await gotoLoaded(page);
    const { user } = page;

    await openTripManagement(user);
    // Opening the switcher refreshes the cloud list, and that is where the link is taken back.
    await user.click(expander());

    await screen.findByRole("button", { name: /目前行程.*已分享連結/ });
    await screen.findByRole("button", { name: "複製分享連結" });
    expect(window.localStorage.getItem("showmeway_share_links") ?? "").toContain("edit-token");
});

test("刪除雲端行程：確認後該列從清單消失", async () => {
    const page = createPage();
    const drive = installFakeDrive(page, [
        { id: CLOUD_FILE_ID, name: "待刪行程", content: yamlNamed("待刪行程") },
    ]);
    seedConnected();
    await gotoLoaded(page);
    const { user } = page;

    await openTripManagement(user);
    await user.click(expander());
    const row = () => screen.queryByRole("button", { name: /待刪行程.*載入/ });
    await screen.findByRole("button", { name: /待刪行程.*載入/ });

    await user.click(screen.getByRole("button", { name: "刪除雲端檔案 待刪行程" }));
    await user.click(screen.getByRole("button", { name: "確定刪除" }));

    await screen.findByText("已把行程移到 Google Drive 的垃圾桶");
    await waitFor(() => expect(row()).toBeNull());
    // Moved to the trash, not deleted for good: a mistake can still be undone for 30 days.
    expect(drive.list()).toEqual([expect.objectContaining({ id: CLOUD_FILE_ID, trashed: true })]);
});

// The sync record compares bytes: ticking and unticking leaves the trip unchanged, so it must not
// count as "changed here".
test("勾選待辦又取消：內容回到原樣，雲端按鈕維持同步而不是上傳", async () => {
    const page = createPage();
    installFakeDrive(page, [CLOUD_COPY]);
    seedConnected({ record: IN_SYNC });
    await gotoLoaded(page);
    const { user } = page;

    await user.click(navTab("工具"));
    const todo = await screen.findByRole<HTMLInputElement>("checkbox", { name: /測試待辦項目/ });
    await setChecked(user, todo, true);
    // The tick was really saved, so the later "back to how it was" does not pass just because
    // nothing was ever written.
    expect(window.localStorage.getItem("showmeway_user_yaml")).toContain("checked: true");
    await setChecked(user, todo, false);

    expect(window.localStorage.getItem("showmeway_user_yaml")).toBe(FIXTURE_YAML);
    await openTripManagement(user);
    await screen.findByRole("button", { name: "同步行程 (比對本地與雲端內容差異)" });
});

// PUBLISH_PROMPT_QUIET_MS in trip.svelte.ts. A fake clock skips the quiet period: only setTimeout /
// clearTimeout are faked, and shouldAdvanceTime keeps the fake clock moving with real time, so
// user-event's and Testing Library's own timers work as usual and only these 12 seconds are skipped
// in one go.
const PUBLISH_PROMPT_QUIET_MS = 12_000;
const PROMPT = "行程有改動還沒上傳到 Google Drive";

test("儲存完提示：連續操作只問一次，而且要按下去才上傳", async () => {
    const page = createPage();
    const drive = installFakeDrive(page, [CLOUD_COPY]);
    // Bound to a cloud file and both sides match, so the change that follows is the "edit not
    // uploaded yet".
    seedConnected({ record: IN_SYNC });
    await gotoLoaded(page);
    const { user } = page;

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    onTestFinished(() => void vi.useRealTimers());

    // Three persists: tick a todo, untick it, tick it again. Each restarts the quiet period, so
    // another change just before it runs out must not bring up the notice either.
    await user.click(navTab("工具"));
    const todo = await screen.findByRole<HTMLInputElement>("checkbox", { name: /測試待辦項目/ });
    await setChecked(user, todo, true);
    await setChecked(user, todo, false);
    await vi.advanceTimersByTimeAsync(PUBLISH_PROMPT_QUIET_MS - 1_000);
    await setChecked(user, todo, true);
    await vi.advanceTimersByTimeAsync(PUBLISH_PROMPT_QUIET_MS - 1_000);
    expect(screen.queryByText(PROMPT)).toBeNull();

    // It asks only once things are quiet, once for the whole series, and nothing is sent before it
    // asks.
    await vi.advanceTimersByTimeAsync(1_000);
    await screen.findByText(PROMPT);
    expect(screen.getAllByText(PROMPT)).toHaveLength(1);
    expect(drive.counts().uploads).toBe(0);

    await user.click(await screen.findByRole("button", { name: "上傳" }));

    await waitFor(() => expect(drive.counts().uploads).toBe(1));
    expect(drive.read(CLOUD_FILE_ID)).toContain("checked: true");
});

test("背景檢查：一開啟就發現雲端有新版，按下載才換掉行程", async () => {
    // Another device changed the cloud file after the last sync.
    const page = createPage();
    const drive = installFakeDrive(page, [{ ...CLOUD_COPY, content: yamlNamed("雲端版行程") }]);
    seedConnected({ record: IN_SYNC });
    await page.goto("/");

    // The list carries both checksums anyway, so this notice made no extra call to Drive and
    // downloaded nothing. A download started ahead along with the notice would go out a few awaits
    // later, so let it run before counting.
    await screen.findByText("雲端有這趟行程的新版本");
    await settle();
    expect(drive.counts().downloads).toBe(0);

    await page.user.click(await screen.findByRole("button", { name: "下載" }));

    await screen.findByRole("heading", { name: "雲端版行程" });
});

test("背景檢查已知雲端有新版：行程管理的按鈕直接是下載，不用先按同步", async () => {
    const page = createPage();
    const drive = installFakeDrive(page, [{ ...CLOUD_COPY, content: yamlNamed("雲端版行程") }]);
    seedConnected({ record: IN_SYNC });
    await gotoLoaded(page);
    const { user } = page;

    await openTripManagement(user);
    await user.click(await screen.findByRole("button", { name: "下載雲端最新版本 (覆蓋本機)" }));

    await screen.findByText(/已載入雲端版本/);
    expect(drive.counts().downloads).toBe(1);
    // Right after the download the list is not fetched again yet: the button must not read its own
    // download as a new cloud version or a conflict.
    expect(screen.queryByRole("alertdialog", { name: /都改過/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "下載雲端最新版本 (覆蓋本機)" })).toBeNull();
});

test("背景檢查：token 過期時提示重新連線，連上後才說雲端有新版", async () => {
    const page = createPage();
    installFakeDrive(page, [{ ...CLOUD_COPY, content: yamlNamed("雲端版行程") }]);
    seedConnected({ expiredToken: true, record: IN_SYNC });
    // GIS is there from the start and answers at once: if the background listing gets nothing, it
    // can only be because it did not ask.
    installGisStub();
    await page.goto("/");

    // With an expired token the background listing gets nothing, so at this point it cannot know
    // that the cloud has a new version.
    await screen.findByText(EXPIRED_NOTICE);
    expect(screen.queryByText("雲端有這趟行程的新版本")).toBeNull();

    await page.user.click(await screen.findByRole("button", { name: "重新連線" }));

    await screen.findByText("雲端有這趟行程的新版本");
});

test("背景檢查：過期提示一天只問一次，回到前景或重新開啟都不再問，隔天才又問", async () => {
    const page = createPage();
    installFakeDrive(page, [CLOUD_COPY]);
    seedConnected({ expiredToken: true, record: IN_SYNC });
    // The button in the notice is the sign-in tap, so the notice appears only once GIS has loaded.
    installGisStub();
    await page.goto("/");

    const notice = () => screen.queryByText(EXPIRED_NOTICE);
    await screen.findByText(EXPIRED_NOTICE);
    await page.user.click(await screen.findByRole("button", { name: "關閉通知" }));
    await waitFor(() => expect(notice()).toBeNull());

    // Coming back from another app: the background check runs as usual, but it has already asked
    // today. Wait for the warn of this round's failed listing — the notice is decided after it, and
    // waitForConsole returns only once the round after the warn has finished — then judge just
    // once: an assertion that retries could pass by waiting until a notice that did appear expires
    // by itself.
    let recheck = page.waitForConsole("Refresh cloud files failed");
    page.setVisibility("visible");
    await recheck;
    expect(notice()).toBeNull();

    // Coming back from Maps on iOS is often a cold start: reopening counts as the same day too.
    recheck = page.waitForConsole("Refresh cloud files failed");
    await page.reload();
    await recheck;
    expect(notice()).toBeNull();

    // Only Date is replaced: the timers keep running, so toasts and the background check do not
    // stop with it.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 24 * 3600_000 });
    onTestFinished(() => void vi.useRealTimers());
    await page.reload();
    await screen.findByText(EXPIRED_NOTICE);
});

test("背景檢查：token 過期但行程沒綁雲端時不提示", async () => {
    const page = createPage();
    installFakeDrive(page);
    seedConnected({ expiredToken: true });
    installGisStub();
    await gotoLoaded(page);

    // The reconnect row in the drawer means the background listing has already failed on the
    // expired token — if the notice were to appear, it would have by now.
    await page.user.click(screen.getByRole("button", { name: "切換行程選單" }));
    await screen.findByRole("button", { name: "雲端連線中斷，點此重新連線" });
    await settle();
    expect(screen.queryByText(EXPIRED_NOTICE)).toBeNull();
});

// The `切換行程` drawer on the main screen: below the local trips there is always exactly one cloud row
// — the list, reconnect, or sign in. It is tested here because it is the only entry allowed to go
// beyond cache-only to get a token.

test("切換行程抽屜：未登入時給的是登入入口", async () => {
    const page = createPage();
    installFakeDrive(page);
    await gotoLoaded(page);

    await page.user.click(screen.getByRole("button", { name: "切換行程選單" }));

    await screen.findByRole("button", { name: "登入 Google 取得雲端行程" });
});

test("切換行程抽屜：token 過期時顯示重新連線，連上後雲端行程才出現", async () => {
    const page = createPage();
    installFakeDrive(page, [
        { id: CLOUD_FILE_ID, name: "另一趟旅行", content: yamlNamed("另一趟旅行") },
    ]);
    seedConnected({ expiredToken: true });
    // GIS is there from the start and answers at once: staying at the reconnect row can only mean
    // the background did not ask.
    const gis = installGisStub();
    await gotoLoaded(page);
    const { user } = page;

    // The background refresh uses only the cached token and stops at this row when it has expired —
    // it does not ask GIS for one, so no window can open.
    await user.click(screen.getByRole("button", { name: "切換行程選單" }));
    const reconnect = await screen.findByRole("button", { name: "雲端連線中斷，點此重新連線" });
    expect(screen.queryByRole("button", { name: /另一趟旅行/ })).toBeNull();
    expect(gis.popups()).toBe(0);
    // But the SDK is loaded already: if it were downloaded only on the tap, the tap would expire
    // during the download and no window could open.
    expect(gis.sdkRequested()).toBe(true);

    // GIS is used only when the user taps.
    await user.click(reconnect);

    await screen.findByRole("button", { name: /另一趟旅行.*載入/ });
    expect(gis.popups()).toBe(1);
});

test("重新連線：GIS 先報視窗關閉、token 隨後才到，仍算連上", async () => {
    const page = createPage();
    installFakeDrive(page, [
        { id: CLOUD_FILE_ID, name: "另一趟旅行", content: yamlNamed("另一趟旅行") },
    ]);
    seedConnected({ expiredToken: true });
    installGisStub({ popupClosed: "before-token" });
    await gotoLoaded(page);
    const { user } = page;

    await user.click(screen.getByRole("button", { name: "切換行程選單" }));
    await user.click(await screen.findByRole("button", { name: "雲端連線中斷，點此重新連線" }));

    await screen.findByRole("button", { name: /另一趟旅行.*載入/ });
    expect(screen.queryByText(/連線失敗/)).toBeNull();
});

test("重新連線：視窗真的被關掉，等不到 token 就報連線失敗", async () => {
    const page = createPage();
    installFakeDrive(page);
    seedConnected({ expiredToken: true });
    installGisStub({ popupClosed: "instead-of-token" });
    await gotoLoaded(page);
    const { user } = page;

    await user.click(screen.getByRole("button", { name: "切換行程選單" }));
    await user.click(await screen.findByRole("button", { name: "雲端連線中斷，點此重新連線" }));

    await screen.findByText(/連線失敗.*Popup window closed/, {}, { timeout: 4000 });
    // Not stuck at `連線中…`: the button is back and can be tapped again.
    await screen.findByRole("button", { name: "雲端連線中斷，點此重新連線" });
});

test("登入：離線時按鈕直接說無法登入、不給按，恢復連線就回來", async () => {
    const page = createPage();
    installFakeDrive(page);
    installGisStub();
    await gotoLoaded(page);
    const { user } = page;

    await user.click(navTab("工具"));
    await user.click(screen.getByRole("button", { name: "App 設定" }));
    page.setOnline(false);

    const offline = await screen.findByRole<HTMLButtonElement>("button", {
        name: "離線中，無法登入",
    });
    expect(offline.disabled).toBe(true);

    page.setOnline(true);
    await screen.findByRole("button", { name: "登入 Google" });
});

test("登入：載不到 Google 登入模組時說明原因，按一下重試", async () => {
    const page = createPage();
    installFakeDrive(page);
    await gotoLoaded(page);
    const { user } = page;

    await user.click(navTab("工具"));
    await user.click(screen.getByRole("button", { name: "App 設定" }));
    // The stub is not installed yet: the GIS script fails to load like any blocked request.
    await user.click(screen.getByRole("button", { name: "登入 Google" }));
    const retry = await screen.findByRole("button", { name: "無法連到 Google，點此重試" });

    const gis = installGisStub();
    await user.click(retry);
    await user.click(await screen.findByRole("button", { name: "登入 Google" }));

    await screen.findByText("已連線");
    expect(gis.popups()).toBe(1);
});

test("切換行程抽屜：一個月前的雲端行程摺起來，載入後再開又摺回去", async () => {
    const page = createPage();
    installFakeDrive(page, [
        {
            id: "file-soon",
            name: "即將出發",
            content: yamlNamed("即將出發"),
            startDate: "2099-01-01",
        },
        {
            id: "file-old",
            name: "去年那趟",
            content: yamlNamed("去年那趟"),
            startDate: "2020-01-01",
        },
    ]);
    seedConnected();
    await gotoLoaded(page);
    const { user } = page;
    const drawerToggle = () => screen.getByRole("button", { name: "切換行程選單" });
    const earlierRow = () => screen.queryByRole("button", { name: /去年那趟.*載入/ });

    await user.click(drawerToggle());
    await screen.findByRole("button", { name: /即將出發.*載入/ });
    expect(earlierRow()).toBeNull();

    await user.click(screen.getByRole("button", { name: "載入更早的 1 筆行程" }));
    await screen.findByRole("button", { name: /去年那趟.*載入/ });
    expect(screen.queryByRole("button", { name: "載入更早的 1 筆行程" })).toBeNull();
    // Added after the others, not in their place: the recent one is still there.
    screen.getByRole("button", { name: /即將出發.*載入/ });

    // It only expands: closing and reopening folds it again, so the user does not have to.
    await user.click(drawerToggle());
    await user.click(drawerToggle());
    await screen.findByRole("button", { name: "載入更早的 1 筆行程" });
    expect(earlierRow()).toBeNull();
});

test("收件端把分享行程備份到自己的 Drive 後，另一台裝置載入會延續追蹤更新", async () => {
    const page = createPage();
    const drive = installFakeDrive(page);
    seedConnected();
    const originId = "up5tr3am";
    const originKey = "U".repeat(22);
    window.localStorage.setItem(
        "showmeway_trip_origins",
        JSON.stringify({
            [PROFILE_ID]: {
                receivedAt: "2026-09-04T00:00:00.000Z",
                updatedAt: "2026-09-04T00:00:00.000Z",
                id: originId,
                key: originKey,
                takenHash: yamlFingerprint(FIXTURE_YAML),
            },
        }),
    );
    await gotoLoaded(page);
    const { user } = page;

    await openTripManagement(user);
    // The `同步與分享` card in `行程管理` shows the recipient's `分享來源`, with checking for updates and
    // stopping tracking.
    screen.getByText("分享來源");
    await user.click(
        await screen.findByRole("button", { name: "上傳此行程至 Google Drive (建立新檔案)" }),
    );
    await screen.findByText(/已建立雲端備份/);

    const fileId = drive.list()[0]!.id;
    expect(drive.props(fileId).originLink).toBe(`${originId}.${originKey}`);
    // The file's content has no key, and never an editToken.
    expect(drive.read(fileId)).not.toContain(originKey);

    // Plays a brand-new device that signs in to the same Google account and loads this trip from
    // the cloud.
    const savedProps = drive.props(fileId);
    const savedContent = drive.read(fileId)!;
    window.localStorage.clear();
    window.localStorage.setItem("showmeway_pwa_install_dismissed", String(Date.now()));
    installFakeDrive(page, [
        {
            id: fileId,
            name: "測試行程.yaml",
            content: savedContent,
            tripId: "t-fixture",
            props: savedProps,
        },
    ]);
    seedConnected();
    await page.goto("/");
    await waitFor(firstDayChip);

    await openTripManagement(user);
    await user.click(expander());
    await user.click(await screen.findByRole("button", { name: /測試行程.*載入/ }));
    await user.click(screen.getByRole("button", { name: "確定載入" }));
    await screen.findByText(/已從 Google Drive 載入/);

    await openTripManagement(user);
    await screen.findByRole("button", { name: /目前行程.*來自分享/ });
    screen.getByText("分享來源");
    expect(window.localStorage.getItem("showmeway_trip_origins") ?? "").toContain(originId);
});

test("同步與分享卡片：Drive 與分享連結都落後時，一鍵「全部同步」兩邊一起更新（跨重整仍準確）", async () => {
    const page = createPage();
    const drive = installFakeDrive(page, [CLOUD_COPY]);
    seedConnected({ record: IN_SYNC });
    let hopUploaded = "";
    const hopBase = "https://hop.hsin19.com";
    page.route(`${hopBase}/`, async (request) => {
        const body = await request.text();
        if (request.method === "PUT") {
            hopUploaded = body;
            return Response.json({ id: "sh0rt1d", expiresAt: Date.now() + 365 * 86400_000 });
        }
        return new Response("not found", { status: 404 });
    });
    window.localStorage.setItem(
        "showmeway_share_links",
        JSON.stringify({
            [PROFILE_ID]: {
                id: "sh0rt1d",
                key: SHARE_KEY,
                editToken: "edit-token",
                createdAt: "2026-09-04T00:00:00.000Z",
                updatedAt: "2026-09-04T00:00:00.000Z",
                expiresAt: null,
                publishedHash: yamlFingerprint(FIXTURE_YAML),
                localBasisHash: yamlFingerprint(FIXTURE_YAML),
            },
        }),
    );
    // Plays reopening the app with a local edit already stored (proves publishedHash is persisted,
    // not kept in memory)
    const edited = yamlNamed("雙遠端新版");
    window.localStorage.setItem("showmeway_user_yaml", edited);
    await gotoLoaded(page);
    const { user } = page;

    await openTripManagement(user);
    screen.getByText("有本機修改尚未上傳");
    screen.getByText("尚未更新");
    await user.click(screen.getByRole("button", { name: "全部同步" }));

    await waitFor(() => expect(drive.counts().uploads).toBe(1));
    await waitFor(() => expect(hopUploaded.length).toBeGreaterThan(0));
    expect(drive.read(CLOUD_FILE_ID)).toContain("雙遠端新版");
    await screen.findByText("已是最新");
    expect(screen.queryByRole("button", { name: "全部同步" })).toBeNull();
});
