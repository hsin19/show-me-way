import { defineConfig, globalIgnores } from "eslint/config";
import { shared } from "./eslint.shared.js";
import svelteConfig from "./svelte.config.js";

const LUCIDE_BARREL = {
    name: "@lucide/svelte",
    message:
        "Import each icon by its deep path (@lucide/svelte/icons/<name>): the barrel drags the whole icon set through the compiler.",
};
const TRIP_BYTES =
    "Trip bytes reach a slot through writeActiveTrip / addTrip ($lib/services/save-trip): they store the canonical YAML that every sync and share hash is taken of.";
const NO_PARENT_PATHS = {
    group: ["../*"],
    message:
        "Use '$lib/...' instead of cross-directory relative paths ('../'). Sibling imports may use './'.",
};

export default defineConfig(
    globalIgnores(["dist/", "dev-dist/", "node_modules/", ".svelte-check/"]),
    shared({
        tsconfigRootDir: import.meta.dirname,
        // ESLint must serialize its config, and svelte.config.js decides `runes` with a
        // function; everything ESLint parses is the app's own code, so it is plainly true.
        svelteConfig: {
            ...svelteConfig,
            compilerOptions: { ...svelteConfig.compilerOptions, runes: true },
        },
    }),
    {
        // Test code by location rather than by name, so `shared` does not know it as such.
        files: ["src/app-tests/**/*.ts", "src/lib/testing/**/*.ts"],
        rules: { "@typescript-eslint/no-non-null-assertion": "off" },
    },
    {
        files: ["src/**/*.{ts,js,svelte}", "e2e/**/*.ts"],
        rules: {
            "no-restricted-imports": [
                "error",
                {
                    patterns: [
                        {
                            group: ["../*"],
                            message:
                                "Use '$lib/...' instead of cross-directory relative paths ('../'). Sibling imports may use './'.",
                        },
                    ],
                },
            ],
        },
    },
    {
        files: ["src/lib/domain/**/*.{ts,js}"],
        rules: {
            "no-restricted-imports": [
                "error",
                {
                    patterns: [
                        {
                            group: [
                                "../*",
                                "$lib/infra",
                                "$lib/infra/*",
                                "$lib/services",
                                "$lib/services/*",
                                "$lib/stores",
                                "$lib/stores/*",
                                "$lib/ui",
                                "$lib/ui/*",
                                "svelte",
                                "svelte/*",
                            ],
                            message:
                                "domain/ is a pure calculation layer: no svelte runtime and no outer modules ($lib/infra, $lib/services, $lib/stores, $lib/ui).",
                        },
                    ],
                },
            ],
        },
    },
    {
        // Re-lists "../*": a later block's no-restricted-imports replaces the earlier one whole.
        files: ["src/lib/services/**/*.{ts,js}"],
        rules: {
            "no-restricted-imports": [
                "error",
                {
                    patterns: [
                        {
                            group: [
                                "../*",
                                "$lib/stores",
                                "$lib/stores/*",
                                "$lib/ui",
                                "$lib/ui/*",
                                "svelte",
                                "svelte/*",
                            ],
                            message:
                                "services/ is plain TypeScript below the stores: no svelte runtime, and no $lib/stores or $lib/ui (toasts included; whatever asks the user is passed in).",
                        },
                    ],
                },
            ],
        },
    },
    {
        files: ["src/**/*.{ts,svelte}"],
        ignores: [
            "src/lib/infra/storage/app-storage.ts",
            "src/**/*.test.ts",
            "src/lib/testing/**",
            "src/app-tests/**",
        ],
        rules: {
            "no-restricted-globals": [
                "error",
                {
                    name: "localStorage",
                    message:
                        "Go through appStorage ($lib/infra/storage/app-storage), which owns the key namespace.",
                },
            ],
            "no-restricted-properties": [
                "error",
                ...["window", "globalThis", "self"].map((object) => ({
                    object,
                    property: "localStorage",
                    message:
                        "Go through appStorage ($lib/infra/storage/app-storage), which owns the key namespace.",
                })),
            ],
        },
    },
    {
        // Re-lists localStorage: a later block's no-restricted-globals replaces the earlier one whole.
        files: ["src/lib/domain/**/*.ts", "src/lib/services/**/*.ts"],
        ignores: ["src/**/*.test.ts"],
        rules: {
            "no-restricted-globals": [
                "error",
                {
                    name: "localStorage",
                    message:
                        "Go through appStorage ($lib/infra/storage/app-storage), which owns the key namespace.",
                },
                ...["fetch", "XMLHttpRequest", "WebSocket"].map((name) => ({
                    name,
                    message:
                        "Network access belongs in $lib/infra/http; domain/ and services/ take what it returns.",
                })),
            ],
            // Re-lists localStorage for the same reason; `globalThis.fetch` must not slip past the globals rule.
            "no-restricted-properties": [
                "error",
                ...["window", "globalThis", "self"].flatMap((object) => [
                    {
                        object,
                        property: "localStorage",
                        message:
                            "Go through appStorage ($lib/infra/storage/app-storage), which owns the key namespace.",
                    },
                    ...["fetch", "XMLHttpRequest", "WebSocket"].map((property) => ({
                        object,
                        property,
                        message:
                            "Network access belongs in $lib/infra/http; domain/ and services/ take what it returns.",
                    })),
                ]),
            ],
        },
    },
    {
        // A different rule name from the per-directory `no-restricted-imports` blocks, so neither replaces the other.
        files: ["src/**/*.{ts,svelte}"],
        rules: {
            "@typescript-eslint/no-restricted-imports": [
                "error",
                {
                    paths: [
                        LUCIDE_BARREL,
                        {
                            name: "$lib/infra/storage/profiles",
                            importNames: ["createProfile"],
                            message: TRIP_BYTES,
                        },
                    ],
                },
            ],
        },
    },
    // ui/ is cut by screen and shared/ holds generic leaves; itinerary/ borrowing
    // ProfileManager (TripOverview's drawer) is the one page-to-page import. Each block
    // re-lists "../*" for the same reason the services/ block does.
    ...[
        ["shared", ["itinerary", "tools", "ai", "privacy"]],
        ["itinerary", ["tools", "ai", "privacy"]],
        ["tools", ["itinerary", "ai", "privacy"]],
        ["ai", ["itinerary", "tools", "privacy"]],
        ["privacy", ["itinerary", "tools", "ai"]],
    ].map(([screen, others]) => ({
        files: [`src/lib/ui/${screen}/**/*.{ts,svelte}`],
        rules: {
            "no-restricted-imports": [
                "error",
                {
                    patterns: [
                        NO_PARENT_PATHS,
                        {
                            regex: `^\\$lib/ui/${screen === "itinerary" ? "(?!tools/settings/ProfileManager\\.svelte$)" : ""}(${others.join("|")})/`,
                            message: `ui/${screen}/ must not import another screen; move what both need into ui/shared/ (generic) or pass it in as props.`,
                        },
                    ],
                },
            ],
        },
    })),
    {
        // An app test reads the mounted app through the DOM, localStorage and the routes it
        // answered; importing a store or component would reach a different module instance
        // than the one harness.ts mounted. Type imports are fine.
        files: ["src/app-tests/**/*.test.ts"],
        rules: {
            "@typescript-eslint/no-restricted-imports": [
                "error",
                {
                    // Re-lists the lucide rule: this block replaces the src-wide one whole.
                    paths: [LUCIDE_BARREL],
                    patterns: [
                        {
                            group: [
                                "$lib/stores/*",
                                "$lib/ui/*",
                                "$lib/services/*",
                                "$lib/infra/*",
                            ],
                            allowTypeImports: true,
                            message:
                                "Drive the app through the DOM (harness.ts); read what it wrote instead of importing its modules.",
                        },
                    ],
                },
            ],
        },
    },
    {
        // One block, since a later no-restricted-syntax would replace this one whole.
        files: ["src/**/*.{ts,svelte}"],
        ignores: ["src/**/*.test.ts", "src/app-tests/**", "src/lib/testing/**"],
        rules: {
            "no-restricted-syntax": [
                "error",
                // Production serves from a subpath (BASE_PATH) while dev, preview and e2e run at `/`,
                // so a root-absolute asset path 404s only in production.
                // A template literal only from its first piece: `${repo}/main/x.json` is no root path.
                ...[
                    "Literal[value",
                    "SvelteLiteral[value",
                    "TemplateLiteral > TemplateElement:first-child[value.raw",
                ].map((node) => ({
                    selector: `${node}=/^\\/(?:[\\w.-]+\\/)*[\\w.-]+\\.(yaml|json|svg|png|webp|ico|webmanifest|html|txt)$/]`,
                    message:
                        "Reference bundled public/ assets relatively ('./name.ext' or import.meta.env.BASE_URL): production is served from a subpath.",
                })),
                {
                    selector:
                        "CallExpression[callee.object.name='appStorage'][callee.property.name='set'][arguments.0.name='USER_YAML_KEY']",
                    message: TRIP_BYTES,
                },
                {
                    // Epoch milliseconds are fine: a number, arithmetic, Date.UTC(…), or a name ending in Ms.
                    selector:
                        "NewExpression[callee.name='Date'][arguments.length=1]:not([arguments.0.raw=/^\\d/], [arguments.0.type='BinaryExpression'], [arguments.0.callee.object.name='Date'], [arguments.0.name=/Ms$/])",
                    message:
                        "Use parseLocalDate ($lib/domain/utils): new Date('2026-06-11') is UTC midnight, the previous day west of UTC.",
                },
                {
                    selector:
                        "CallExpression[callee.property.name=/^(slice|substring|split)$/][callee.object.callee.property.name='toISOString']",
                    message:
                        "Use toLocalIsoDate ($lib/domain/utils): toISOString() is the UTC day, which is yesterday until 08:00 in Taipei.",
                },
            ],
        },
    },
    {
        // http/ and storage/ also run in plain Node (`trip:sync`), where a rune does not exist.
        files: ["src/lib/infra/**/*.{ts,js}"],
        rules: {
            "no-restricted-imports": [
                "error",
                {
                    patterns: [
                        NO_PARENT_PATHS,
                        {
                            regex: "^\\$lib/(services|stores|ui)(/|$)",
                            message:
                                "infra/ talks to the outside for the layers above it; it must not depend on $lib/services, $lib/stores or $lib/ui. `pnpm run trip:sync` loads it in plain Node, where a store's runes crash on import: return or throw, and let the caller toast.",
                        },
                    ],
                },
            ],
        },
    },
    {
        files: ["src/lib/stores/**/*.{ts,js}"],
        rules: {
            "no-restricted-imports": [
                "error",
                {
                    patterns: [
                        NO_PARENT_PATHS,
                        {
                            regex: "^\\$lib/ui(/|$)",
                            message: "stores/ hold state for ui/; they must not import it.",
                        },
                    ],
                },
            ],
        },
    },
    {
        files: ["src/lib/config.ts"],
        rules: {
            "no-restricted-imports": [
                "error",
                {
                    patterns: [
                        {
                            group: ["../*", "./*", "$lib", "$lib/*"],
                            message:
                                "config.ts is a leaf every layer and plain Node import; it must not import anything from $lib.",
                        },
                    ],
                },
            ],
        },
    },
);
