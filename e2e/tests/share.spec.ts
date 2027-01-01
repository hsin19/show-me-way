import type { Page } from "@playwright/test";
import { captureClipboard, expect, readCopiedText, seedItinerary, test } from "./fixtures";

// The one share flow kept in a real browser, as an engine check: the share flows run
// in-process in src/app-tests/share.test.ts on Node's CompressionStream and
// SubtleCrypto, and this is where the app's own seal (deflate-raw + AES-GCM) and unseal
// run on WebKit — the engine the installed PWA uses — and on Chromium, through hop's
// CORS preflight, which a fetch stub never makes.

type HopStore = { uploaded: string };

/**
 * POST stores the body and GET returns it — which gives a real round trip through the app's own
 * encryption and decryption, with no server at all. A route on the page wins over the abort
 * fixtures.ts sets on the context.
 */
async function mockHop(page: Page, store: HopStore) {
    await page.route(
        (url) => url.origin === "https://hop.hsin19.com",
        (route) => {
            const json = (body: unknown) =>
                route.fulfill({
                    status: 200,
                    contentType: "application/json",
                    // fulfill does not add CORS by itself, and this is a cross-origin request.
                    headers: { "access-control-allow-origin": "*" },
                    body: JSON.stringify(body),
                });

            const method = route.request().method();
            // For a request with Authorization or JSON the browser sends a preflight first; on the
            // real hop, hono/cors answers these.
            if (method === "OPTIONS") {
                return route.fulfill({
                    status: 204,
                    headers: {
                        "access-control-allow-origin": "*",
                        "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
                        "access-control-allow-headers": "authorization,content-type",
                    },
                });
            }
            if (method === "POST") {
                store.uploaded = route.request().postData() ?? "";
                return json({
                    id: "abcd1234",
                    editToken: "edit-token",
                    expiresAt: Date.now() + 365 * 86400_000,
                });
            }
            return json({ id: "abcd1234", kind: "blob", payload: store.uploaded });
        },
    );
}

test("短連結匯入：收件端解密後正常匯入，網址片段被清除", async ({ page, context }) => {
    const hop: HopStore = { uploaded: "" };
    await captureClipboard(page);
    await mockHop(page, hop);
    await seedItinerary(page);
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 2, name: "測試行程" })).toBeVisible();

    await page.getByRole("button", { name: "更多", exact: true }).click();
    await page.getByRole("button", { name: "分享行程", exact: true }).click();
    await expect(page.getByRole("status")).toContainText("已加密上傳");
    const sharedUrl = await readCopiedText(page);
    expect(sharedUrl).toContain("#h=");
    // What leaves the device is ciphertext, not the trip.
    expect(hop.uploaded).not.toContain("測試行程");

    // Makes the local copy differ from the link's, or the receiving side sees "already the same
    // version" and skips. It changes the first day's title, which the overview shows, so the screen
    // tells which one landed. Both tabs share one localStorage.
    await page.evaluate(() => {
        const yaml = localStorage.getItem("showmeway_user_yaml")!;
        localStorage.setItem(
            "showmeway_user_yaml",
            yaml.replace("title: 測試區域一", "title: 舊版區域一"),
        );
    });

    // A new tab in the same context: this device already has the trip, so the first question is
    // about replacing the original.
    const receiver = await context.newPage();
    await mockHop(receiver, hop);
    receiver.on("dialog", (dialog) => void dialog.accept());
    await receiver.goto(sharedUrl);

    await expect(receiver.getByRole("status")).toContainText("已用分享連結更新行程");
    await expect(receiver.getByText("測試區域一").first()).toBeVisible();
    await expect(receiver.getByText("舊版區域一")).toHaveCount(0);
    expect(receiver.url()).not.toContain("#h=");
});
