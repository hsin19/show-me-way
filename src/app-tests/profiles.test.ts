import { screen, waitFor } from "@testing-library/dom";
import { expect, test } from "vite-plus/test";
import { launchApp, navTab, status } from "./harness";

// The life of a trip profile: create → switch → delete (cancel first, then confirm). Creating and
// switching each trigger a load (isLoading unmounts the overview panel for a moment, which also
// closes the switcher), so every step waits for the screen to settle and opens the switcher again.

const expander = () => screen.getByRole("button", { name: /目前行程/ });

test("行程設定檔：建立、切換、刪除與取消刪除", async () => {
    const { user, reload } = await launchApp();
    await screen.findByRole("heading", { level: 2, name: "測試行程" });

    await user.click(navTab("工具"));
    await user.click(screen.getByRole("button", { name: "行程管理" }));

    // (1) Create: adding a trip stays on the `行程管理` page; going back to the trip tab shows the
    // template trip
    expect(expander().getAttribute("aria-expanded")).toBe("false");
    await user.click(expander());
    expect(expander().getAttribute("aria-expanded")).toBe("true");
    await user.click(screen.getByRole("button", { name: "新增行程" }));
    await waitFor(() => expect(status().textContent).toContain("已建立新行程"));

    await screen.findByRole("heading", { name: "行程管理" });
    await user.click(navTab("行程"));
    await screen.findByRole("heading", { level: 2, name: "下面一way-我的探索之旅" });
    expect(document.title).toBe("下面一way-我的探索之旅");

    // The original trip is parked as a profile (the tools tab remembered its `行程管理` sub-page)
    await user.click(navTab("工具"));
    await waitFor(() => expect(expander().getAttribute("aria-expanded")).toBe("false"));
    await user.click(expander());
    await user.click(await screen.findByRole("button", { name: /測試行程.*切換/ }));

    // (2) Switch: back to the original trip, which goes to the trip tab by itself
    await waitFor(() => expect(status().textContent).toContain("已切換"));
    await screen.findByRole("heading", { level: 2, name: "測試行程" });
    expect(document.title).toBe("測試行程");

    await user.click(navTab("工具"));
    await user.click(expander());
    await screen.findByRole("button", { name: /下面一way-我的探索之旅.*切換/ });

    // (3) Cancel a deletion: after pressing cancel in the inline confirm bar the row is still
    // there, and localStorage is untouched
    await user.click(screen.getByRole("button", { name: "刪除行程 下面一way-我的探索之旅" }));
    screen.getByText("要刪除行程「下面一way-我的探索之旅」嗎？此動作無法復原。");
    await user.click(screen.getByRole("button", { name: "取消" }));
    screen.getByRole("button", { name: /下面一way-我的探索之旅.*切換/ });
    expect(window.localStorage.getItem("showmeway_profiles")).toContain("我的探索之旅");

    // (4) Confirm the deletion: the row and its delete button both disappear
    await user.click(screen.getByRole("button", { name: "刪除行程 下面一way-我的探索之旅" }));
    await user.click(screen.getByRole("button", { name: "確定刪除" }));
    await waitFor(() => expect(status().textContent).toContain("已刪除"));
    expect(screen.queryByRole("button", { name: /下面一way-我的探索之旅.*切換/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "刪除行程 下面一way-我的探索之旅" })).toBeNull();

    // After a reload the active trip is still the test trip, and the deleted profile does not come
    // back
    await reload();
    await screen.findByRole("heading", { level: 2, name: "測試行程" });
    expect(window.localStorage.getItem("showmeway_profiles") ?? "").not.toContain("我的探索之旅");
});
