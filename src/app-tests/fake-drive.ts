import { yamlFingerprint } from "$lib/domain/utils";
import type { AppPage } from "./harness";

// 一個「有狀態的假 Drive」：所有 googleapis.com 端點都由它接手，檔案內容存在測試進程裡、
// 會隨 POST / PATCH / DELETE 真的變動 —— 所以 push → pull → conflict 是真的往返一輪，
// 而不是每個呼叫各回一份罐頭。

const FAKE_FOLDER_ID = "folder-showmeway";

export interface FakeFile {
    id: string;
    name: string;
    content: string;
    trashed?: boolean;
    /** 對應 Drive appProperties.startDate —— 決定切換器要不要把它摺起來 */
    startDate?: string;
    /** 對應 appProperties.showmewayTripId —— 重新綁定就是靠它認出「同一趟行程」 */
    tripId?: string;
    /** 上傳／PATCH 寫進來的其他 appProperties（分享連結就走這裡），null 代表清掉 */
    props?: Record<string, string>;
    /** 所在的資料夾；沒指定的初始檔案會各自放進一個屬於它那趟行程的資料夾 */
    parents?: string[];
    /** Drive 記的標籤，預設是 app 自己寫的 text/yaml；別的工具寫進來的可能是別的 */
    mimeType?: string;
}

/** 附件：分段上傳（resumable）進來的檔案，跟行程檔分開記，不算進 `counts().uploads` */
interface FakeAttachment {
    id: string;
    name: string;
    parents: string[];
    size: number;
    trashed?: boolean;
}

/** 每趟行程自己的資料夾：靠 appProperties.showmewayTripId 找，不是靠名稱 */
interface FakeFolder {
    id: string;
    name: string;
    parents: string[];
    tripId?: string;
}

export interface FakeDrive {
    /** 測試中途改雲端那一側，模擬另一台裝置寫入 */
    write: (id: string, content: string) => void;
    read: (id: string) => string | undefined;
    list: () => FakeFile[];
    /** 每個端點被打了幾次：上傳、下載用來驗「按下去之前什麼都沒送」，清單用來確定開啟時那一輪已經問過 */
    counts: () => { uploads: number; downloads: number; listings: number };
    /** 檔案上被寫進去的 appProperties —— 分享連結是 metadata，不在內容裡 */
    props: (id: string) => Record<string, string>;
    /** ShowMeWay 底下的行程資料夾，包括替預先放好的檔案建的 */
    folders: () => FakeFolder[];
    /** 上傳進來的附件 */
    attachments: () => FakeAttachment[];
}

/**
 * Drive 的 md5Checksum 的替身。app 自己從不算 md5（`crypto.subtle` 沒有 MD5），只拿它跟
 * 自己記下的值比「變了沒」，所以只要內容一變它就跟著變，哪種雜湊都一樣；src 的 tsconfig
 * 沒有 node 型別，用不到 node:crypto。加前綴讓它跟 contentHash（同一個 yamlFingerprint）
 * 永遠不相等 —— app 若把兩者拿錯來比，不會碰巧通過。
 */
export function md5Of(content: string): string {
    return `md5-${yamlFingerprint(content)}`;
}

function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
    });
}

/** 在 `page` 上接手 googleapis.com。要在 `goto` 之前裝：app 一開啟就會列清單。 */
export function installFakeDrive(page: AppPage, initial: FakeFile[] = []): FakeDrive {
    const folders = new Map<string, FakeFolder>();
    // app 只讀行程資料夾裡的 YAML，所以預先放好的檔案也要在一個裡面，跟真的 Drive 一樣。
    const files = new Map(
        initial.map((f) => {
            if (f.parents) return [f.id, { ...f }];
            const folder = {
                id: `folder-of-${f.id}`,
                name: f.name.replace(/\.yaml$/, ""),
                parents: [FAKE_FOLDER_ID],
                tripId: f.tripId,
            };
            folders.set(folder.id, folder);
            return [f.id, { ...f, parents: [folder.id] }];
        }),
    );
    let nextId = 1;
    let uploads = 0;
    const attachments: FakeAttachment[] = [];
    // 分段上傳：POST 開一個工作拿到上傳位址，再 PUT 內容到那個位址
    const sessions = new Map<string, { name: string; parents: string[] }>();
    let downloads = 0;
    let listings = 0;

    const meta = (f: FakeFile) => ({
        id: f.id,
        name: f.name,
        modifiedTime: "2099-01-01T00:00:00.000Z",
        size: String(new TextEncoder().encode(f.content).length),
        md5Checksum: md5Of(f.content),
        trashed: !!f.trashed,
        appProperties: {
            // 沒指定就不帶：真的 Drive 上，沒記 tripId 的檔案就是「看不出是哪趟」，不是某個佔位 id。
            ...(f.tripId ? { showmewayTripId: f.tripId } : {}),
            // 真的算，不是寫死：假 Drive 每次被寫入都會重算，行為才跟真的 Drive 一致。
            contentHash: yamlFingerprint(f.content),
            ...(f.startDate ? { startDate: f.startDate } : {}),
            ...(f.props ?? {}),
        },
    });

    // Drive 的 appProperties 是合併寫入：沒提到的 key 留著，值為 null 的 key 被清掉。
    const mergeProps = (f: FakeFile, incoming: Record<string, string | null> | undefined) => {
        if (!incoming) return;
        f.props ??= {};
        for (const [key, value] of Object.entries(incoming)) {
            if (value === null) delete f.props[key];
            else f.props[key] = value;
        }
    };

    // multipart/related：part[1] 是 JSON metadata，part[2] 是空行之後的 YAML
    const parseMultipart = (body: string, boundary: string) => {
        const parts = body.split(`--${boundary}`);
        const head = parts[1]!;
        const metadata = JSON.parse(head.slice(head.indexOf("{"), head.lastIndexOf("}") + 1)) as {
            name?: string;
            parents?: string[];
            appProperties?: Record<string, string | null>;
        };
        const media = parts[2]!;
        const content = media.slice(media.indexOf("\r\n\r\n") + 4).replace(/\r\n$/, "");
        return {
            name: metadata.name ?? "未命名行程.yaml",
            parents: metadata.parents,
            content,
            appProperties: metadata.appProperties,
        };
    };

    page.route("https://www.googleapis.com/", async (request) => {
        const url = new URL(request.url);
        const method = request.method;

        if (url.pathname === "/oauth2/v3/userinfo") {
            return json({ email: "tester@example.com", name: "測試者" });
        }

        if (
            url.pathname.startsWith("/upload/drive/v3/files") &&
            url.searchParams.get("uploadType") === "resumable"
        ) {
            const body = JSON.parse(await request.text()) as { name: string; parents?: string[] };
            const session = `session-${nextId++}`;
            sessions.set(session, { name: body.name, parents: body.parents ?? [] });
            return new Response(null, {
                status: 200,
                headers: {
                    Location: `https://www.googleapis.com/upload/drive/v3/files?upload_id=${session}`,
                },
            });
        }
        const session = sessions.get(url.searchParams.get("upload_id") ?? "");
        if (session && method === "PUT") {
            const attachment = {
                id: `attachment-${nextId++}`,
                ...session,
                size: (await request.arrayBuffer()).byteLength,
            };
            attachments.push(attachment);
            return json({ id: attachment.id });
        }

        if (url.pathname.startsWith("/upload/drive/v3/files")) {
            uploads++;
            const boundary = (request.headers.get("content-type") ?? "").split("boundary=")[1]!;
            const { name, parents, content, appProperties } = parseMultipart(
                await request.text(),
                boundary,
            );
            const id = method === "PATCH" ? url.pathname.split("/").pop()! : `file-new-${nextId++}`;
            files.set(id, { ...files.get(id), id, name, content, ...(parents ? { parents } : {}) });
            mergeProps(files.get(id)!, appProperties);
            return json(meta(files.get(id)!));
        }

        // 行程 YAML、ShowMeWay 底下的資料夾、某趟行程的資料夾、ShowMeWay 本身，四種搜尋共用 files?q=。
        if (url.pathname === "/drive/v3/files" && url.searchParams.has("q")) {
            const q = url.searchParams.get("q")!;
            const parents = [...q.matchAll(/'([^']+)' in parents/g)].map((m) => m[1]!);
            if (q.includes("mimeType = 'text/yaml'")) {
                listings++;
                const mimeTypes = [...q.matchAll(/mimeType = '([^']+)'/g)].map((m) => m[1]!);
                return json({
                    files: [...files.values()]
                        .filter(
                            (f) =>
                                !f.trashed &&
                                f.parents?.some((p) => parents.includes(p)) &&
                                mimeTypes.includes(f.mimeType ?? "text/yaml"),
                        )
                        .map(meta),
                });
            }
            if (parents.length > 0) {
                return json({
                    files: [...folders.values()]
                        .filter((f) => f.parents.some((p) => parents.includes(p)))
                        .map((f) => ({ id: f.id })),
                });
            }
            const tripId = /key='showmewayTripId' and value='([^']*)'/.exec(q)?.[1];
            if (tripId !== undefined) {
                return json({
                    files: [...folders.values()]
                        .filter((f) => f.tripId === tripId)
                        .map((f) => ({ id: f.id })),
                });
            }
            return json({ files: [{ id: FAKE_FOLDER_ID, name: "ShowMeWay" }] });
        }

        if (url.pathname === "/drive/v3/files" && method === "POST") {
            const body = JSON.parse(await request.text()) as {
                name: string;
                parents?: string[];
                appProperties?: { showmewayTripId?: string };
            };
            if (!body.appProperties?.showmewayTripId) return json({ id: FAKE_FOLDER_ID });
            const folder = {
                id: `folder-trip-${nextId++}`,
                name: body.name,
                parents: body.parents ?? [],
                tripId: body.appProperties.showmewayTripId,
            };
            folders.set(folder.id, folder);
            return json({ id: folder.id });
        }

        const fileId = url.pathname.replace("/drive/v3/files/", "");
        const attachment = attachments.find((a) => a.id === fileId);
        if (attachment && method === "PATCH") {
            const body = JSON.parse((await request.text()) || "{}") as { trashed?: boolean };
            if (body.trashed) attachment.trashed = true;
            return json({ id: attachment.id });
        }
        const file = files.get(fileId);
        if (!file) return json({ error: { message: "not found" } }, 404);
        if (url.searchParams.get("alt") === "media") {
            downloads++;
            return new Response(file.content, { headers: { "Content-Type": "text/yaml" } });
        }
        // metadata-only PATCH：分享連結的寫入、丟進垃圾桶，都不該動到內容，也不該重算 contentHash
        if (method === "PATCH") {
            const body = JSON.parse((await request.text()) || "{}") as {
                appProperties?: Record<string, string | null>;
                trashed?: boolean;
            };
            mergeProps(file, body.appProperties);
            if (body.trashed) file.trashed = true;
        }
        return json(meta(file));
    });

    return {
        write: (id, content) => {
            const f = files.get(id);
            if (f) f.content = content;
        },
        read: (id) => files.get(id)?.content,
        list: () => [...files.values()],
        counts: () => ({ uploads, downloads, listings }),
        props: (id) => files.get(id)?.props ?? {},
        folders: () => [...folders.values()],
        attachments: () => [...attachments],
    };
}
