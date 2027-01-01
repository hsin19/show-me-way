import { expect, FIXTURE_YAML, seedItinerary, test } from "./fixtures";

// The one Markdown case that needs a real browser: a link inside a checklist row
// must not tick the row, and that is the HTML spec's label activation (see
// RichText.svelte), which happy-dom does not implement — there the click always
// reaches the checkbox. The rest of the Markdown rendering is covered in-process by
// src/app-tests/markdown.test.ts.
const MD_YAML = FIXTURE_YAML.replace(
    "  - text: 測試待辦項目",
    [
        "  - text: '測試待辦項目 [線上表單](https://example.com/todo-form)'",
        "  - text: 純文字待辦",
    ].join("\n"),
);

test("待辦項目的連結可點，且點下去不會把項目勾掉", async ({ page }) => {
    // fixtures.ts aborts every request that is not to localhost, so the opened tab would stop at an
    // aborted navigation. This has to be registered on the context (not the page) — a popup is
    // another page and inherits only the context's routes; the one registered later wins, so this
    // 200 covers the fixture's abort. Only then does the popup always come up, and a failure is a
    // failed assertion rather than a timeout.
    await page
        .context()
        .route("**/todo-form", (route) =>
            route.fulfill({ status: 200, contentType: "text/html", body: "<p>form</p>" }),
        );
    await seedItinerary(page, MD_YAML);
    await page.goto("/");
    await page.locator("nav").getByRole("button", { name: "工具", exact: true }).click();

    const item = page.getByRole("checkbox", { name: "測試待辦項目 線上表單" });
    await expect(item).not.toBeChecked();

    const link = page.getByRole("link", { name: "線上表單" });
    await expect(link).toHaveAttribute("href", "https://example.com/todo-form");

    // The whole row is a <label>, which passes a tap anywhere on to the checkbox — the link has to
    // stop that, or opening a reference URL would also tick the todo.
    const popup = page.context().waitForEvent("page");
    await link.click();
    await (await popup).close();
    await expect(item).not.toBeChecked();

    // Tapping the text still has to tick it: on a phone the whole row is the tap area, and links
    // must not cost that. Checked with a plain-text item, so the tap cannot land on a link.
    const plain = page.getByRole("checkbox", { name: "純文字待辦" });
    await page.getByText("純文字待辦", { exact: true }).click();
    await expect(plain).toBeChecked();
});
