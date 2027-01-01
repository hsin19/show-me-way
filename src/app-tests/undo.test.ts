import { FIXTURE_YAML } from "$lib/testing/fixture-trip";
import { screen, waitFor, within } from "@testing-library/dom";
import { expect, test } from "vite-plus/test";
import { checklist, launchApp, navTab } from "./harness";

// Deleting / undoing: TripStore.deleteWithUndo persists first, then offers undo in a toast with an
// `復原` action (role=status, a 4500 ms window); undo puts the snapshot back at its original index
// through insertAtClamped. No reload or tab switch is allowed between deleting and undoing — the
// toast's state lives only in memory.

// The seeded item is in the middle: deleting the first one could not tell "back where it was" from
// "always inserted at the top", and deleting the last one could not tell it from "always appended
// at the end".
const THREE_TODOS_YAML = FIXTURE_YAML.replace(
    "  - text: 測試待辦項目\n",
    "  - text: 第一個待辦\n  - text: 測試待辦項目\n  - text: 最後一個待辦\n",
);

const seededItem = () => screen.getByRole("checkbox", { name: "測試待辦項目" });

const todoOrder = () =>
    within(checklist("待辦事項"))
        .getAllByRole("checkbox")
        .map((box) => box.closest("label")?.textContent.trim());

test("清單項目刪除後可復原並保留原本位置", async () => {
    // Checks the premise: if the fixture writes its todo another way and this test is not changed
    // along, it no longer deletes the middle one.
    expect(THREE_TODOS_YAML).toContain("第一個待辦");

    const { user, reload } = await launchApp(THREE_TODOS_YAML);

    await user.click(navTab("工具"));
    await screen.findByRole("heading", { name: "行前準備與打包" });
    expect(todoOrder()).toEqual(["第一個待辦", "測試待辦項目", "最後一個待辦"]);

    // Delete the seeded item (the aria-label of the trash button in the row is `刪除項目`)
    await user.click(within(seededItem().closest("li")!).getByRole("button", { name: "刪除項目" }));
    await waitFor(() =>
        expect(screen.queryByRole("checkbox", { name: "測試待辦項目" })).toBeNull(),
    );
    // The deletion itself has to be written back: undoing persists again, so looking only at the
    // result after undoing would hide a deletion that was never saved.
    expect(window.localStorage.getItem("showmeway_user_yaml")).not.toContain("測試待辦項目");

    // The toast has an `復原` action — click it at once (within the 4500 ms window)
    const toast = screen.getByRole("status");
    await waitFor(() => expect(toast.textContent).toContain("已刪除"));
    await user.click(within(toast).getByRole("button", { name: "復原" }));

    // insertAtClamped should put the item back at its original index 1 (the middle)
    await waitFor(seededItem);
    expect(todoOrder()).toEqual(["第一個待辦", "測試待辦項目", "最後一個待辦"]);

    // The undone result is persisted to the YAML, so it is still there after a reload
    await reload();
    await user.click(navTab("工具"));
    await waitFor(seededItem);
    expect(todoOrder()).toEqual(["第一個待辦", "測試待辦項目", "最後一個待辦"]);
});
