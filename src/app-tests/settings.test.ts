import { FIXTURE_YAML } from "$lib/testing/fixture-trip";
import { screen, waitFor } from "@testing-library/dom";
import type { UserEvent } from "@testing-library/user-event";
import { expect, test } from "vite-plus/test";
import { type AppPage, launchApp, navTab, openTripManagement, status } from "./harness";

// The `行程管理` page (SettingsPanel.svelte — a page inside the tools tab, not a modal): editing and
// saving YAML, restoring automatic backups, inline errors for invalid YAML, and an unsaved draft
// kept across tabs (settings-draft.svelte.ts). A successful save or restore goes back to the trip
// tab by itself.

const EDITED_YAML = FIXTURE_YAML.replace("name: 測試行程", "name: 改版行程");

const editor = () => screen.getByLabelText<HTMLTextAreaElement>("行程資料 (YAML)");

// Opens the settings page from the `行程管理` chip on the tools tab, and waits for SettingsPanel's
// onMount to put the existing YAML into the editor (fill too early and onMount's content overwrites
// it).
async function openSettings(user: UserEvent): Promise<void> {
    await openTripManagement(user);
    await waitFor(() => expect(editor().value).toMatch(/trip:/));
}

async function launchOnSettings(): Promise<AppPage> {
    const page = await launchApp();
    await screen.findByRole("heading", { level: 2, name: "測試行程" });
    await openSettings(page.user);
    return page;
}

test("設定：編輯 YAML 並儲存後套用新行程", async () => {
    const page = await launchOnSettings();
    const { user, fill } = page;
    await fill(editor(), EDITED_YAML);
    await user.click(screen.getByRole("button", { name: "儲存並解析" }));

    await waitFor(() => expect(status().textContent).toContain("儲存成功"));
    // A successful save goes back to the trip tab by itself
    await screen.findByRole("heading", { level: 2, name: "改版行程" });
    await waitFor(() => expect(document.title).toBe("改版行程"));
    // Changing the same trip (same trip.id) is what this button is for, so it must not ask whether
    // to replace it.
    expect(page.dialogs).toEqual([]);
});

// Another trip's YAML (a different trip.id) must not just replace the current trip: it would
// inherit its cloud file and share link.
test("設定：貼上另一趟行程的 YAML，確認後另存為新行程，原本那趟停放保留", async () => {
    const page = await launchOnSettings();
    const { user, fill } = page;
    page.answerDialogs(true);

    const otherTrip = EDITED_YAML.replace("id: t-fixture", "id: t-other");
    await fill(editor(), otherTrip);
    await user.click(screen.getByRole("button", { name: "儲存並解析" }));

    await waitFor(() =>
        expect(status().textContent).toContain("已另存為新行程「改版行程」，原本的行程已保留"),
    );
    await screen.findByRole("heading", { level: 2, name: "改版行程" });
    expect(page.dialogs).toEqual([expect.stringContaining("和目前的行程不是同一趟")]);
    // What is saved is that trip itself, not a copy with a new identity: its trip.id has to stay as
    // it is to match its own cloud file and share link.
    expect(window.localStorage.getItem("showmeway_user_yaml")).toBe(otherTrip);

    await user.click(navTab("工具"));
    await user.click(screen.getByRole("button", { name: /目前行程/ }));
    await screen.findByRole("button", { name: /測試行程.*切換/ });
});

test("備份還原：儲存後產生備份，還原回前一版行程", async () => {
    const { user, fill } = await launchOnSettings();

    // Save an edited version first — before replacing, the original `測試行程` is backed up
    // automatically
    await fill(editor(), EDITED_YAML);
    await user.click(screen.getByRole("button", { name: "儲存並解析" }));
    await screen.findByRole("heading", { level: 2, name: "改版行程" });

    // Open the settings page again: the backup area has a row and the empty-state text is gone. The
    // editor content openSettings waits for and the backup list are filled in by the same onMount,
    // so "gone" here is not just "not mounted yet".
    await openSettings(user);
    expect(screen.queryByText(/尚無自動備份/)).toBeNull();
    const restoreRows = screen.getAllByRole("button", { name: /還原/ });
    expect(restoreRows).toHaveLength(1);

    // Press `還原` to open the inline ConfirmBar, then press `確定還原`. The backup area holds every
    // trip's backups, so the confirmation names the trip in the backup, not the current `改版行程`.
    await user.click(restoreRows[0]!);
    screen.getByText("確定要還原「測試行程」的備份嗎？");
    await user.click(screen.getByRole("button", { name: "確定還原" }));

    await waitFor(() => expect(status().textContent).toContain("已還原"));
    // A successful restore goes back to the trip tab as well
    await screen.findByRole("heading", { level: 2, name: "測試行程" });
    await waitFor(() => expect(document.title).toBe("測試行程"));
});

test("無效 YAML：顯示行內驗證錯誤且停留在設定頁", async () => {
    const { user, fill } = await launchOnSettings();

    await fill(editor(), "days: []");
    await user.click(screen.getByRole("button", { name: "儲存並解析" }));

    await screen.findByText(/YAML 缺少必要的結構/);
    screen.getByRole("heading", { name: "行程管理" });
    // The rejected content stays in the editor for the user to fix; it is not replaced by the saved
    // copy.
    expect(editor().value).toBe("days: []");
    // The invalid content was not stored — the trip stays as it was
    expect(document.title).toBe("測試行程");
    expect(window.localStorage.getItem("showmeway_user_yaml")).toBe(FIXTURE_YAML);
});

test("未儲存草稿：切換分頁後再回來仍保留編輯內容", async () => {
    const { user, fill } = await launchOnSettings();
    await fill(editor(), "edited: true");

    // Go to the trip tab and back to the tools tab (which remembers the `行程管理` sub-page) — the
    // draft is still there
    await user.click(navTab("行程"));
    await screen.findByRole("heading", { level: 2, name: "測試行程" });

    await user.click(navTab("工具"));
    await screen.findByRole("heading", { name: "行程管理" });
    await waitFor(() => expect(editor().value).toBe("edited: true"));
});

// These affordances were once deleted in passing by an unrelated rewrite (the copy button, the
// attributes for typing on a phone, the note on the default trip), and types, lint and unit tests
// all notice nothing.
test("編輯器：複製鈕可用，且保留手機輸入必要屬性與說明", async () => {
    const page = await launchOnSettings();

    // The YAML keys are all lower case: automatic capitals from a phone's keyboard would make the
    // trip invalid right away.
    const textarea = document.querySelector("#yaml-editor");
    expect(textarea?.getAttribute("spellcheck")).toBe("false");
    expect(textarea?.getAttribute("autocapitalize")).toBe("off");

    // What is copied is the unsaved content of the editor, not the saved copy — edit it first, or
    // the two cannot be told apart.
    await page.fill(editor(), EDITED_YAML);
    // The whole name has to match: a partial match would hit `複製分享連結` too.
    await page.user.click(screen.getByRole("button", { name: "複製" }));
    await waitFor(() => expect(status().textContent).toContain("已複製編輯器中的 YAML"));
    expect(page.copiedText()).toBe(EDITED_YAML);

    // The note card: the way back to the default, and where the data goes. The link is a relative
    // path: the GitHub Pages site is under /show-me-way/, and a leading / is a 404 only there.
    expect(screen.getByRole("link", { name: "itinerary.yaml" }).getAttribute("href")).toBe(
        "./itinerary.yaml",
    );
    screen.getByText(/同步會把整份行程複製到你自己的 Drive/);
});
