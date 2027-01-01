import { type Matcher, screen, waitFor } from "@testing-library/dom";
import { expect, test } from "vite-plus/test";
import { createPage, navTab, type RouteHandler, status } from "./harness";

// The AI chat tab (ChatPanel + gemini.ts). page.route answers both of Gemini's endpoints (the
// harness blocks every other external origin): GET /v1beta/models returns a one-page model list (it
// must never carry nextPageToken, or listGeminiModels keeps turning pages forever), and POST
// /v1beta/interactions returns one JSON body shaped like Interactions steps (the model's text plus
// an edit_itinerary function_call) — sendChatMessage reads res.json(), not a stream. Like the real
// Gemini, both accept only a key in the x-goog-api-key header and answer 400 otherwise: without
// that check, a key that was stored but never sent would pass too.

const MODELS_URL_PREFIX = "https://generativelanguage.googleapis.com/v1beta/models";
const INTERACTIONS_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";

const ONE_MODEL = {
    models: [
        {
            name: "models/gemini-2.5-flash",
            displayName: "Gemini 2.5 Flash",
            supportedGenerationMethods: ["generateContent"],
        },
    ],
};

/** The model calls edit_itinerary to add one todo: it sends that one edit, not the whole trip. */
function addTodo(text: string, id = "c1") {
    return {
        type: "function_call",
        id,
        name: "edit_itinerary",
        arguments: { edits: [{ op: "add_item", list: "todo", text }] },
    };
}

function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
    });
}

/** Gemini's answer to a key it does not accept, detail message included. */
function invalidKey(): Response {
    return json(
        {
            error: {
                code: 400,
                message: "API key not valid. Please pass a valid API key.",
                status: "INVALID_ARGUMENT",
            },
        },
        400,
    );
}

/** Runs `respond` only for a request carrying `key` in its header, as Gemini checks it. */
function keyed(key: string, respond: RouteHandler): RouteHandler {
    return (request) =>
        request.headers.get("x-goog-api-key") === key ? respond(request) : invalidKey();
}

// A browser navigates on a submit nobody prevented, which reloads the app and drops the
// chat mid-send; happy-dom only rewrites the URL, so a lost preventDefault on the key
// form or the composer would pass. The app's handlers sit on the form and run first;
// the throw fails the click that submitted.
document.addEventListener("submit", (event) => {
    if (!event.defaultPrevented)
        throw new Error("form submitted without preventDefault — a browser would reload the app");
});

/**
 * An element whose whole text, descendants included, is `text` — the way Playwright's
 * `getByText` reads a row. Testing Library's string matcher reads only an element's own
 * text nodes, and a diff line keeps its `+` / `-` marker in a child span.
 */
function wholeText(text: string): Matcher {
    return (_content, element) => element?.textContent.replace(/\s+/g, " ").trim() === text;
}

const composer = () => screen.getByLabelText<HTMLTextAreaElement>("輸入問題");
const modelSelect = () => screen.getByLabelText("選擇 AI 模型");

test("AI 聊天：儲存金鑰、AI 建議修改行程、套用後保留至重新載入", async () => {
    const page = createPage();
    page.route(
        MODELS_URL_PREFIX,
        keyed("test-key", () => json(ONE_MODEL)),
    );
    page.route(
        INTERACTIONS_URL,
        keyed("test-key", () =>
            json({
                steps: [
                    { type: "model_output", content: [{ type: "text", text: "已幫你加入待辦。" }] },
                    addTodo("換日幣"),
                ],
            }),
        ),
    );
    await page.goto("/");
    const { user } = page;

    await user.click(navTab("AI"));
    await screen.findByRole("heading", { name: "尚未設定 AI 金鑰" });
    await user.click(screen.getByRole("button", { name: "前往 App 設定" }));

    await screen.findByRole("heading", { name: "AI 助手設定 (Gemini API)" });
    await page.fill(screen.getByLabelText("Gemini API 金鑰"), "test-key");
    await user.click(screen.getByRole("button", { name: "儲存" }));
    await waitFor(() => expect(status().textContent).toContain("已儲存"));

    await user.click(navTab("AI"));
    await waitFor(() => expect(modelSelect().textContent).toContain("Gemini 2.5 Flash"));

    await page.fill(composer(), "把待辦加上換日幣");
    await user.click(screen.getByRole("button", { name: "送出" }));

    await screen.findByText("已幫你加入待辦。");
    screen.getByText("AI 建議修改行程");

    // Opens DiffView. Asserts with a pattern, not the exact number of hunks. For hunk navigation
    // only the counter's text is asserted, not the scroll position: happy-dom has no layout to
    // measure, and in a browser jump()'s explicit smooth scroll is not held back by reducedMotion
    // either. Without CSS the content of a closed <details> is in the DOM as well, so being open is
    // read from `open`, not from whether the content can be seen.
    const summary = screen.getByText("查看變更");
    await user.click(summary);
    expect(summary.closest("details")?.open).toBe(true);
    screen.getByText(/共 \d+ 處變更/);
    await user.click(screen.getByRole("button", { name: "下一處變更" }));
    screen.getByText(/第 1 \/ \d+ 處/);
    screen.getByText(wholeText("+ - text: 換日幣"));

    await user.click(screen.getByRole("button", { name: "套用變更" }));
    await waitFor(() => expect(status().textContent).toContain("已套用"));
    screen.getByText("已套用變更");

    await user.click(navTab("工具"));
    await user.click(screen.getByRole("button", { name: "準備" }));
    screen.getByRole("checkbox", { name: "換日幣" });

    // Reload: proves it was written to showmeway_user_yaml and does not just live in memory.
    await page.reload();
    await user.click(navTab("工具"));
    await screen.findByRole("checkbox", { name: "換日幣" });
});

test("AI 聊天：先套用後一則建議，再套用較早的那則，兩個修改都留著", async () => {
    const page = createPage();
    window.localStorage.setItem("showmeway_gemini_api_key", "test-key");
    page.route(
        MODELS_URL_PREFIX,
        keyed("test-key", () => json(ONE_MODEL)),
    );
    let call = 0;
    page.route(
        INTERACTIONS_URL,
        keyed("test-key", () => {
            call++;
            return json({ steps: [addTodo(call === 1 ? "換日幣" : "買轉接頭", `c${call}`)] });
        }),
    );
    await page.goto("/");
    const { user } = page;

    // Sends two edit requests in a row: both cards propose changes to the original trip.
    await user.click(navTab("AI"));
    await page.fill(await screen.findByLabelText("輸入問題"), "加換日幣");
    await user.click(screen.getByRole("button", { name: "送出" }));
    await screen.findByRole("button", { name: "套用變更" });
    await page.fill(composer(), "加買轉接頭");
    await user.click(screen.getByRole("button", { name: "送出" }));
    await waitFor(() =>
        expect(screen.getAllByRole("button", { name: "套用變更" })).toHaveLength(2),
    );

    // Applies the second one first, so the trip no longer matches the first one's snapshot. Whether
    // the card that was tapped is the one applied shows in what was saved.
    await user.click(screen.getAllByRole("button", { name: "套用變更" })[1]!);
    await screen.findByText("已套用變更");
    expect(window.localStorage.getItem("showmeway_user_yaml")).toContain("text: 買轉接頭");

    // The earlier card reruns its edit on the current trip instead of overwriting it with the old
    // snapshot, so there is nothing to confirm again.
    await user.click(screen.getByRole("button", { name: "套用變更" }));
    await waitFor(() => expect(screen.getAllByText("已套用變更")).toHaveLength(2));

    await user.click(navTab("工具"));
    await user.click(screen.getByRole("button", { name: "準備" }));
    screen.getByRole("checkbox", { name: "買轉接頭" });
    screen.getByRole("checkbox", { name: "換日幣" });
});

test("AI 聊天：行程改過之後這則修改對不上了，就停下來說明，不套用", async () => {
    const page = createPage();
    window.localStorage.setItem("showmeway_gemini_api_key", "test-key");
    page.route(
        MODELS_URL_PREFIX,
        keyed("test-key", () => json(ONE_MODEL)),
    );
    let call = 0;
    page.route(
        INTERACTIONS_URL,
        keyed("test-key", () => {
            call++;
            const edits =
                call === 1
                    ? [
                          {
                              op: "update_item",
                              list: "todo",
                              text: "測試待辦項目",
                              yaml: "text: 換日幣",
                          },
                      ]
                    : [{ op: "remove_item", list: "todo", text: "測試待辦項目" }];
            return json({
                steps: [
                    {
                        type: "function_call",
                        id: `c${call}`,
                        name: "edit_itinerary",
                        arguments: { edits },
                    },
                ],
            });
        }),
    );
    await page.goto("/");
    const { user } = page;

    await user.click(navTab("AI"));
    await page.fill(await screen.findByLabelText("輸入問題"), "待辦改成換日幣");
    await user.click(screen.getByRole("button", { name: "送出" }));
    await screen.findByRole("button", { name: "套用變更" });
    await page.fill(composer(), "刪掉那個待辦");
    await user.click(screen.getByRole("button", { name: "送出" }));
    await waitFor(() =>
        expect(screen.getAllByRole("button", { name: "套用變更" })).toHaveLength(2),
    );

    await user.click(screen.getAllByRole("button", { name: "套用變更" })[0]!);
    await screen.findByText("已套用變更");
    // The `測試待辦項目` the second card wants to delete has been renamed by now.
    await user.click(screen.getByRole("button", { name: "套用變更" }));
    expect((await screen.findByText(/這些修改對不上了/)).textContent).toContain(
        "清單裡找不到「測試待辦項目」",
    );
    expect(window.localStorage.getItem("showmeway_user_yaml")).toContain("text: 換日幣");
});

test("AI 聊天：修改對不到行程時直接說明，不給套用按鈕", async () => {
    const page = createPage();
    window.localStorage.setItem("showmeway_gemini_api_key", "test-key");
    page.route(
        MODELS_URL_PREFIX,
        keyed("test-key", () => json(ONE_MODEL)),
    );
    page.route(
        INTERACTIONS_URL,
        keyed("test-key", () =>
            json({
                steps: [
                    {
                        type: "function_call",
                        id: "c1",
                        name: "edit_itinerary",
                        arguments: {
                            edits: [
                                { op: "remove_event", date: "2099-01-01", title: "不存在的事件" },
                            ],
                        },
                    },
                ],
            }),
        ),
    );
    await page.goto("/");
    const { user } = page;

    await user.click(navTab("AI"));
    await page.fill(await screen.findByLabelText("輸入問題"), "刪掉那個行程");
    await user.click(screen.getByRole("button", { name: "送出" }));

    await screen.findByText(
        /AI 給的修改無法套用。第 1 項修改（刪除事件）沒辦法套用：2099-01-01 找不到「不存在的事件」/,
    );
    expect(screen.queryByRole("button", { name: "套用變更" })).toBeNull();
});

test("AI 聊天：回覆裡的 Markdown 排成標題、條列與連結，提問照打的樣子顯示", async () => {
    const page = createPage();
    window.localStorage.setItem("showmeway_gemini_api_key", "test-key");
    page.route(
        MODELS_URL_PREFIX,
        keyed("test-key", () => json(ONE_MODEL)),
    );
    page.route(
        INTERACTIONS_URL,
        keyed("test-key", () =>
            json({
                steps: [
                    {
                        type: "model_output",
                        content: [
                            {
                                type: "text",
                                text: "### 交通時間\n* **去程**：約 13.5 小時\n  * 華航 CI075\n* 報到看 [Etihad](https://www.etihad.com)\n* [惡意](javascript:alert(1))",
                            },
                        ],
                    },
                ],
            }),
        ),
    );
    await page.goto("/");
    const { user } = page;

    await user.click(navTab("AI"));
    await page.fill(await screen.findByLabelText("輸入問題"), "交通要多久？**很趕**嗎");
    await user.click(screen.getByRole("button", { name: "送出" }));

    await screen.findByRole("heading", { name: "交通時間" });
    expect(screen.getAllByRole("listitem")).toHaveLength(4);
    expect(screen.getByText("去程").tagName).toBe("STRONG");
    // The indented item belongs under `去程`, not on the same level.
    expect(screen.getByText("華航 CI075").closest("ul")?.closest("li")?.textContent).toContain(
        "去程",
    );
    expect(screen.getByRole("link", { name: "Etihad" }).getAttribute("href")).toBe(
        "https://www.etihad.com",
    );
    expect(document.querySelectorAll("a[href^='javascript:']")).toHaveLength(0);
    // What the user types is not treated as Markdown.
    screen.getByText("交通要多久？**很趕**嗎");
});

test("AI 聊天：切到別的分頁再回來，對話和還沒送出的草稿都在；按開新對話才清掉", async () => {
    const page = createPage();
    window.localStorage.setItem("showmeway_gemini_api_key", "test-key");
    page.route(
        MODELS_URL_PREFIX,
        keyed("test-key", () => json(ONE_MODEL)),
    );
    page.route(
        INTERACTIONS_URL,
        keyed("test-key", () =>
            json({
                steps: [
                    { type: "model_output", content: [{ type: "text", text: "第二天去明洞。" }] },
                ],
            }),
        ),
    );
    await page.goto("/");
    const { user } = page;

    await user.click(navTab("AI"));
    const newChat = () => screen.getByRole("button", { name: "開新對話" });
    await screen.findByLabelText("輸入問題");
    expect(newChat().hasAttribute("disabled")).toBe(true);
    await page.fill(composer(), "第二天去哪？");
    await user.click(screen.getByRole("button", { name: "送出" }));
    await screen.findByText("第二天去明洞。");
    await page.fill(composer(), "那第三天");

    await user.click(navTab("工具"));
    await user.click(navTab("AI"));
    await screen.findByText("第二天去明洞。");
    screen.getByText("第二天去哪？");
    expect(composer().value).toBe("那第三天");

    await user.click(newChat());
    expect(screen.queryByText("第二天去明洞。")).toBeNull();
    expect(composer().value).toBe("");
    screen.getByText("試著問問看，或直接用說的編輯行程：");
});

test("AI 聊天：下一輪送出的對話紀錄告訴模型它上一輪的修改有沒有套用，畫面上不顯示", async () => {
    const page = createPage();
    window.localStorage.setItem("showmeway_gemini_api_key", "test-key");
    page.route(
        MODELS_URL_PREFIX,
        keyed("test-key", () => json(ONE_MODEL)),
    );
    const sent: { input: { type: string; content: { text: string }[] }[] }[] = [];
    page.route(
        INTERACTIONS_URL,
        keyed("test-key", async (request) => {
            sent.push((await request.json()) as (typeof sent)[number]);
            return json(
                sent.length === 1
                    ? {
                          steps: [
                              {
                                  type: "model_output",
                                  content: [{ type: "text", text: "加好了。" }],
                              },
                              addTodo("換日幣"),
                          ],
                      }
                    : {
                          steps: [
                              {
                                  type: "model_output",
                                  content: [{ type: "text", text: "還有呢？" }],
                              },
                          ],
                      },
            );
        }),
    );
    await page.goto("/");
    const { user } = page;

    await user.click(navTab("AI"));
    await page.fill(await screen.findByLabelText("輸入問題"), "待辦加換日幣");
    await user.click(screen.getByRole("button", { name: "送出" }));
    await user.click(await screen.findByRole("button", { name: "套用變更" }));
    await screen.findByText("已套用變更");
    await page.fill(composer(), "還有要準備的嗎");
    await user.click(screen.getByRole("button", { name: "送出" }));
    await screen.findByText("還有呢？");

    const replayedReply = sent[1]!.input[1]!.content[0]!.text;
    expect(replayedReply).toContain("加好了。");
    expect(replayedReply).toContain(
        "（App 紀錄：修改提案為 add_item todo「換日幣」。使用者已套用，目前的行程資料已包含這些變更。）",
    );
    expect(screen.queryByText(/App 紀錄/)).toBeNull();
});

test("AI 聊天：等回覆時切到別的分頁，請求照常跑完；切回來先看到等待中，回覆到了就出現", async () => {
    const page = createPage();
    window.localStorage.setItem("showmeway_gemini_api_key", "test-key");
    page.route(
        MODELS_URL_PREFIX,
        keyed("test-key", () => json(ONE_MODEL)),
    );
    let release!: () => void;
    const answered = new Promise<void>((resolve) => (release = resolve));
    page.route(
        INTERACTIONS_URL,
        keyed("test-key", async () => {
            await answered;
            return json({
                steps: [
                    { type: "model_output", content: [{ type: "text", text: "第二天去明洞。" }] },
                ],
            });
        }),
    );
    await page.goto("/");
    const { user } = page;

    await user.click(navTab("AI"));
    await page.fill(await screen.findByLabelText("輸入問題"), "第二天去哪？");
    await user.click(screen.getByRole("button", { name: "送出" }));
    await user.click(navTab("工具"));
    await user.click(navTab("AI"));

    screen.getByText("第二天去哪？");
    expect(composer().disabled).toBe(true);
    expect(screen.getByRole("button", { name: "開新對話" }).hasAttribute("disabled")).toBe(true);

    release();
    await screen.findByText("第二天去明洞。");
    await waitFor(() => expect(composer().disabled).toBe(false));
});

test("AI 聊天：等待中顯示正在做什麼；按中止就停，問題放回輸入框、不算錯誤", async () => {
    const page = createPage();
    window.localStorage.setItem("showmeway_gemini_api_key", "test-key");
    page.route(
        MODELS_URL_PREFIX,
        keyed("test-key", () => json(ONE_MODEL)),
    );
    page.route(
        INTERACTIONS_URL,
        keyed("test-key", () => new Promise<Response>(() => {})),
    );
    await page.goto("/");
    const { user } = page;

    await user.click(navTab("AI"));
    await page.fill(await screen.findByLabelText("輸入問題"), "第二天去哪？");
    await user.click(screen.getByRole("button", { name: "送出" }));
    await screen.findByText(/^等待回覆中…/);

    await user.click(screen.getByRole("button", { name: "中止回覆" }));
    await waitFor(() => expect(composer().value).toBe("第二天去哪？"));
    expect(screen.queryByText(/等待回覆中/)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    screen.getByRole("button", { name: "送出" });
});

test("AI 聊天：Gemini 無法連線時顯示錯誤並保留提問", async () => {
    // The key is stored and the model list loads → straight to the chat; only sending fails. The
    // model list has to be mocked: if it cannot load, the key counts as unusable and the whole tab
    // is blocked (see the next test).
    const page = createPage();
    window.localStorage.setItem("showmeway_gemini_api_key", "test-key");
    page.route(
        MODELS_URL_PREFIX,
        keyed("test-key", () => json(ONE_MODEL)),
    );
    // The first send fails (the handler throws, as a dropped connection does); the retry succeeds.
    let interactionCalls = 0;
    page.route(
        INTERACTIONS_URL,
        keyed("test-key", () => {
            interactionCalls++;
            if (interactionCalls === 1) throw new TypeError("Failed to fetch");
            return json({
                steps: [
                    { type: "model_output", content: [{ type: "text", text: "第二天去明洞。" }] },
                ],
            });
        }),
    );
    await page.goto("/");
    const { user } = page;

    await user.click(navTab("AI"));
    await page.fill(await screen.findByLabelText("輸入問題"), "第二天去哪？");
    await user.click(screen.getByRole("button", { name: "送出" }));

    expect((await screen.findByRole("alert")).textContent).toContain("無法連線到 Gemini");
    // The failed question goes back to the input box (left in the thread, it would be replayed as a
    // past turn that never got a reply)
    expect(composer().value).toBe("第二天去哪？");
    expect(screen.queryByText(/第二天去哪？/)).toBeNull();

    // One-tap retry: on success the error goes, the question is back in the thread and the reply
    // shows
    await user.click(screen.getByRole("button", { name: "重試" }));
    await screen.findByText("第二天去明洞。");
    screen.getByText("第二天去哪？");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(composer().value).toBe("");
});

test("AI 聊天：金鑰被拒時擋住整個分頁，不讓使用者送出注定失敗的提問", async () => {
    const page = createPage();
    window.localStorage.setItem("showmeway_gemini_api_key", "bad-key");
    // The model list is the only way a key is validated; Gemini has no separate verify endpoint.
    page.route(MODELS_URL_PREFIX, invalidKey);
    await page.goto("/");
    const { user } = page;

    await user.click(navTab("AI"));

    // A blocking error: both the translated message and the original details have to show
    await screen.findByRole("heading", { name: "AI 金鑰無法使用" });
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("API 金鑰無效或權限不足，請確認金鑰是否正確。");
    expect(alert.textContent).toContain("API key not valid.");

    // The chat UI does not appear at all, so there is no input box to send from by mistake
    expect(screen.queryByLabelText(/輸入問題/)).toBeNull();
    expect(screen.queryByLabelText(/選擇 AI 模型/)).toBeNull();
    screen.getByRole("button", { name: "前往 App 設定" });

    // Retrying calls models again (listGeminiModels drops its in-memory cache on failure)
    let calls = 0;
    page.route(MODELS_URL_PREFIX, () => {
        calls++;
        return json(ONE_MODEL);
    });
    await user.click(screen.getByRole("button", { name: "重試" }));
    await waitFor(() => expect(modelSelect().textContent).toContain("Gemini 2.5 Flash"));
    expect(calls).toBe(1);
});
