import { THEME_KEY } from "$lib/stores/theme.svelte";
import { describe, expect, it } from "vite-plus/test";

// Rules about files rather than behavior: the palette lives in app.css alone, and the few
// places outside CSS that must repeat a value of it stay equal to it. A failure names the
// file and what to change; nothing here runs the app.

const FILES: Record<string, string> = import.meta.glob(
    [
        "/src/**/*.svelte",
        "/src/lib/ui/**/*.ts",
        "/src/app.css",
        "/index.html",
        "/vite.config.ts",
        "/pwa-assets.config.ts",
        "/public/icon.svg",
        "/src/lib/infra/storage/app-storage.ts",
    ],
    { query: "?raw", import: "default", eager: true },
);
const file = (path: string): string => {
    const text = FILES[path];
    if (text === undefined) throw new Error(`${path} 不存在`);
    return text;
};

const css = file("/src/app.css");

/** `--color-*` names declared directly in the block that opens with `opener`. */
function colorTokens(opener: string): Map<string, string> {
    const start = css.indexOf(opener);
    if (start < 0) throw new Error(`app.css 找不到 ${opener}`);
    let depth = 0;
    let end = start;
    for (let i = css.indexOf("{", start); i < css.length; i++) {
        if (css[i] === "{") depth++;
        else if (css[i] === "}" && --depth === 0) {
            end = i;
            break;
        }
    }
    return new Map(
        [...css.slice(start, end).matchAll(/--color-([\w-]+):\s*([^;]+);/g)].map(
            ([, name = "", value = ""]) => [name, value.trim()],
        ),
    );
}

const dark = colorTokens("@theme {");
const light = colorTokens(':root[data-theme="light"] {');

describe("設計 token", () => {
    it("淺色主題重新宣告每一個深色 token（scrim 除外，它在兩個主題都維持近黑）", () => {
        const darkNames = [...dark.keys()].filter((name) => name !== "scrim").sort();
        expect(
            [...light.keys()].sort(),
            'src/app.css 的 @theme 與 :root[data-theme="light"] 要宣告同一組 --color-*',
        ).toEqual(darkNames);
    });

    it("元件裡沒有寫死的顏色：一律用 app.css 的 token", () => {
        const rules: [RegExp, string][] = [
            [/(?<![&\w])#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})\b/gi, "hex 色碼"],
            [/\b(?:rgba?|hsla?|hwb|oklch|oklab|lab|lch|color-mix)\(/gi, "CSS 色彩函式"],
            [
                /\b(?:bg|text|border(?:-[trblxyse])?|ring|ring-offset|inset-ring|fill|stroke|from|via|to|outline|divide|decoration|accent|caret|placeholder|shadow|inset-shadow|text-shadow)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|white|black)\b/g,
                "Tailwind 原生色票",
            ],
        ];
        const found: string[] = [];
        for (const [path, text] of Object.entries(FILES)) {
            if (!path.endsWith(".svelte") && !path.startsWith("/src/lib/ui/")) continue;
            // Comments are cut out (newlines kept, so line numbers hold): `// PR #124` is not a color.
            const code = text.replace(
                /<!--[\s\S]*?-->|\/\*[\s\S]*?\*\/|(^|[^:\w])\/\/.*$/gm,
                (comment, lead: string | undefined) => (lead ?? "") + comment.replace(/[^\n]/g, ""),
            );
            code.split("\n").forEach((line, index) => {
                for (const [pattern, kind] of rules) {
                    for (const match of line.matchAll(pattern))
                        found.push(`${path.slice(1)}:${index + 1} ${kind} ${match[0]}`);
                }
            });
        }
        expect(
            found,
            "改用 token（bg-card-bg、text-accent、bg-tint-2…），透明度用 token/N；新顏色先在 app.css 兩個主題各加一個 token",
        ).toEqual([]);
    });

    it("深色 bg-main 與 index.html、PWA manifest、icon 的底色一致", () => {
        const bgMain = dark.get("bg-main")?.toLowerCase();
        expect(bgMain).toMatch(/^#[0-9a-f]{6}$/);
        // Each copy is counted, so one of two going stale (or changing format) cannot hide behind the other.
        const copies: [string, RegExp, number][] = [
            ["/index.html", /<meta name="theme-color" content="([^"]*)"/g, 1],
            ["/vite.config.ts", /(?:background_color|theme_color): ["']([^"']*)["']/g, 2],
            ["/pwa-assets.config.ts", /background: ["']([^"']*)["']/g, 2],
            ["/public/icon.svg", /<rect width="512" height="512" fill="([^"]*)"/g, 1],
        ];
        for (const [path, pattern, count] of copies) {
            const values = [...file(path).matchAll(pattern)].map(([, value = ""]) =>
                value.toLowerCase(),
            );
            expect(
                values,
                `${path.slice(1)} 的 ${count} 處底色都要等於 app.css 的 --color-bg-main`,
            ).toEqual(Array<string>(count).fill(bgMain ?? ""));
        }
    });
});

describe("儲存鍵", () => {
    // index.html's pre-paint script runs before any module can, so it spells the key out.
    it("index.html 的首繪腳本讀的是 appStorage 命名空間加上 THEME_KEY", () => {
        const namespace = /namespacedWebStorage\("([^"]+)"\)/.exec(
            file("/src/lib/infra/storage/app-storage.ts"),
        )?.[1];
        expect(namespace).toBeTruthy();
        expect(file("/index.html")).toContain(`localStorage.getItem("${namespace}${THEME_KEY}")`);
    });
});
