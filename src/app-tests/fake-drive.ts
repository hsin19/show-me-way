import { yamlFingerprint } from "$lib/domain/utils";
import type { AppPage } from "./harness";

// A stateful fake Drive: it answers every googleapis.com endpoint, and the file contents live in
// the test process and really change with POST / PATCH / DELETE — so push → pull → conflict is a
// real round trip, not a canned response per call.

const FAKE_FOLDER_ID = "folder-showmeway";

export interface FakeFile {
    id: string;
    name: string;
    content: string;
    trashed?: boolean;
    /** Drive's appProperties.startDate — decides whether the switcher folds it away */
    startDate?: string;
    /** appProperties.showmewayTripId — what rebinding recognizes "the same trip" by */
    tripId?: string;
    /**
     * Other appProperties written by an upload / PATCH (share links travel here); null clears one
     */
    props?: Record<string, string>;
    /** The folder it is in; an initial file without one gets a folder of its own trip */
    parents?: string[];
    /**
     * The label Drive keeps, by default the text/yaml the app itself writes; another tool's may
     * differ
     */
    mimeType?: string;
}

/**
 * Attachments: files that arrive by resumable upload, kept apart from trip files and not in
 * `counts().uploads`
 */
interface FakeAttachment {
    id: string;
    name: string;
    parents: string[];
    size: number;
    trashed?: boolean;
}

/** Each trip's own folder: found by appProperties.showmewayTripId, not by its name */
interface FakeFolder {
    id: string;
    name: string;
    parents: string[];
    tripId?: string;
}

export interface FakeDrive {
    /** Changes the cloud side mid-test, as another device writing would */
    write: (id: string, content: string) => void;
    read: (id: string) => string | undefined;
    list: () => FakeFile[];
    /**
     * How often each endpoint was called: uploads and downloads prove nothing was sent before the
     * tap, listings that the round at startup has asked
     */
    counts: () => { uploads: number; downloads: number; listings: number };
    /** The appProperties written to a file — a share link is metadata, not part of the content */
    props: (id: string) => Record<string, string>;
    /** The trip folders under ShowMeWay, including those made for files put there beforehand */
    folders: () => FakeFolder[];
    /** Uploaded attachments */
    attachments: () => FakeAttachment[];
}

/**
 * Stands in for Drive's md5Checksum. The app never computes an md5 itself (`crypto.subtle` has no
 * MD5); it only compares this with the value it noted before to see whether it changed. So it just
 * has to change whenever the content does, and any hash will do; src's tsconfig has no node types,
 * so node:crypto is out. The prefix keeps it from ever equalling contentHash (the same
 * yamlFingerprint) — an app that compared the wrong two would not pass by luck.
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

/**
 * Answers googleapis.com on `page`. Install it before `goto`: the app lists files as soon as it
 * opens.
 */
export function installFakeDrive(page: AppPage, initial: FakeFile[] = []): FakeDrive {
    const folders = new Map<string, FakeFolder>();
    // The app only reads YAML inside trip folders, so files put here beforehand are in one too, as
    // on the real Drive.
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
    // Resumable upload: POST opens a job and returns an upload address, then PUT sends the content
    // there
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
            // Left out when not given: on the real Drive a file without a tripId is one that cannot
            // be told apart, not one with a placeholder id.
            ...(f.tripId ? { showmewayTripId: f.tripId } : {}),
            // Really computed, not hard-coded: the fake Drive recomputes it on every write, as the
            // real one would.
            contentHash: yamlFingerprint(f.content),
            ...(f.startDate ? { startDate: f.startDate } : {}),
            ...(f.props ?? {}),
        },
    });

    // Drive merges appProperties on write: keys not mentioned stay, keys set to null are cleared.
    const mergeProps = (f: FakeFile, incoming: Record<string, string | null> | undefined) => {
        if (!incoming) return;
        f.props ??= {};
        for (const [key, value] of Object.entries(incoming)) {
            if (value === null) delete f.props[key];
            else f.props[key] = value;
        }
    };

    // multipart/related: part[1] is the JSON metadata, part[2] is the YAML after the blank line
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

        // Four searches share files?q=: trip YAML, folders under ShowMeWay, one trip's folder, and
        // ShowMeWay itself.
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
        // Metadata-only PATCH: writing a share link or moving to the trash must not touch the
        // content, nor recompute contentHash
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
