import { load } from "js-yaml";
import vitePlus from "vite-plus/package.json";
import { expect, it } from "vite-plus/test";
// eslint-disable-next-line no-restricted-imports -- repo files sit outside src/lib
import nodeVersion from "../.node-version?raw";

interface Workflow {
    jobs: Record<string, { uses?: string; steps?: { uses?: string; run?: string }[] }>;
}
interface DependabotGroup {
    "applies-to"?: string;
    patterns: string[];
    "exclude-patterns"?: string[];
}

const pkg = Object.values(
    import.meta.glob<{ scripts: Record<string, string>; devDependencies: Record<string, string> }>(
        "/package.json",
        { import: "default", eager: true },
    ),
)[0];
const workspace = load(
    Object.values(
        import.meta.glob<string>("/pnpm-workspace.yaml", {
            query: "?raw",
            import: "default",
            eager: true,
        }),
    )[0]!,
) as { catalog: Record<string, string> };
const github = import.meta.glob<string>("/.github/**/*.yml", {
    query: "?raw",
    import: "default",
    eager: true,
    exhaustive: true,
});
const workflow = (name: string) =>
    Object.values((load(github[`/.github/workflows/${name}.yml`]!) as Workflow).jobs);
const actionsIn = (name: string) =>
    workflow(name)
        .flatMap((job) => [job, ...(job.steps ?? [])])
        .flatMap(({ uses }) => (uses && !uses.startsWith("./") ? [uses.replace(/@.*/, "")] : []));
const steps = (script: string) =>
    (pkg?.scripts[script] ?? "").split("&&").map((step) => step.trim().replace(/^.*pnpm run /, ""));
/** `test:ci` counts as `test` only while it is `pnpm run test` with more flags. */
const withoutCiFlags = (step: string) => {
    const base = step.replace(/:.*/, "");
    return pkg?.scripts[step]?.startsWith(`pnpm run ${base} `) ? base : step;
};

/** What `check` runs: the scripts check:slim hands to run-checks, and those it adds itself. */
const checks = steps("check")
    .flatMap((step) =>
        step === "check:slim"
            ? (pkg?.scripts[step]?.split('run-checks "pnpm run" ')[1]?.split(" ") ?? [])
            : step,
    )
    // `then` is no script: what follows it waits for what comes before it.
    .filter((step) => step !== "then");

// `ci` has no other caller in this repo: the Cloudflare Pages build outside it runs `pnpm run ci`.
it("check 就是 ci 加上 lint:repo 和 e2e，其他檢查和 build 都在 ci 裡", () => {
    expect(
        checks.toSorted(),
        "repo 外的 Cloudflare Pages 建置跑的是 `pnpm run ci`：名字不能改。那裡沒有 uv 和瀏覽器，所以 ci 沒有 lint:repo 和 e2e，其他步驟要跟 check:slim 一樣",
    ).toEqual([...steps("ci"), "lint:repo", "test:e2e"].sort());
});

// check.yml spells the steps out one by one, so that a red step names what failed.
it("check.yml 跑的就是 pnpm run check 的每一步", () => {
    const ran = workflow("check")
        .flatMap((job) => job.steps ?? [])
        .flatMap((step) => /^pnpm run (\S+)/.exec(step.run ?? "")?.[1] ?? [])
        .map(withoutCiFlags);
    expect(
        ran.sort(),
        "check.yml 要和 package.json 的 check:slim 加上 check 自己跑的一致，不然本機過的 PR 上不會過，或反過來。CI 專用的寫法（例如 test:ci）要是 `pnpm run test <參數>`",
    ).toEqual(checks.toSorted());
});

it("fix 修的每一樣，check 都有一步只檢查、不改檔案", () => {
    const readOnly: Record<string, string> = {
        "schema:gen": "schema:check",
        "knip:fix": "knip:ci",
        "lint:fix": "lint",
        format: "format:check",
        "lint:repo --fix": "lint:repo",
    };
    const repairs = steps("fix");
    expect(
        checks.filter((step) => repairs.includes(step)),
        "check 和 CI 不能改檔案，會改檔案的步驟只放 fix",
    ).toEqual([]);
    expect(
        checks,
        "fix 會修、check 卻不檢查的東西，CI 永遠抓不到。替它加一個只檢查的步驟，並補進上面的對照表",
    ).toEqual(expect.arrayContaining(repairs.map((step) => readOnly[step] ?? step)));
});

it("catalog 裡的 vite 和 vitest 是這版 Vite+ 綁定的版本", () => {
    const { vite, vitest } = vitePlus.dependencies;
    expect(
        workspace.catalog,
        "升 Vite+ 時手動改 pnpm-workspace.yaml 的 catalog，四個版本一起換，對照 `npm view vite-plus@<新版本> dependencies`。不要用 `vp migrate`：它會拿 Oxlint 換掉 ESLint，.svelte 裡的錯就抓不到了",
    ).toMatchObject({ vite, vitest, "@vitest/coverage-v8": vitest });
});

it("@types/node 的 major 跟著 .node-version", () => {
    expect(
        /\d+/.exec(pkg?.devDependencies["@types/node"] ?? "")?.[0],
        "升 Node 時 @types/node 要一起升：Dependabot 不會升它的 major",
    ).toBe(nodeVersion.trim());
});

// A green PR is merged unattended, and one bumping an action no PR runs is green whatever it breaks.
it.each(["version-updates", "security-updates"])(
    "只有 deploy.yml 用的 action，%s 落在不會自動合併的 -manual 組",
    (kind) => {
        const { updates } = load(github["/.github/dependabot.yml"]!) as {
            updates: { "package-ecosystem": string; groups: Record<string, DependabotGroup> }[];
        };
        const groups = Object.entries(
            updates.find((update) => update["package-ecosystem"] === "github-actions")!.groups,
        );
        const holds = (list: string[] | undefined, action: string) =>
            list?.some((pattern) => pattern === "*" || pattern === action) ?? false;
        // Dependabot puts a dependency in the first group that takes it.
        const groupOf = (action: string) =>
            groups.find(
                ([, group]) =>
                    (group["applies-to"] ?? "version-updates") === kind &&
                    holds(group.patterns, action) &&
                    !holds(group["exclude-patterns"], action),
            )?.[0];

        const onPr = [...actionsIn("check"), ...actionsIn("pr")];
        const all = [...new Set([...onPr, ...actionsIn("deploy")])];
        expect(
            all.filter((action) => groupOf(action)?.endsWith("-manual")).sort(),
            "dependabot.yml 的 -manual 組要剛好是 PR 檢查跑不到的 action",
        ).toEqual(all.filter((action) => !onPr.includes(action)).sort());
    },
);

// Vitest only picks up `*.test.ts`; Playwright's `*.spec.ts` live in e2e/.
it("src/ 底下沒有不會被執行的 *.spec.ts", () => {
    expect(Object.keys(import.meta.glob("/src/**/*.spec.ts"))).toEqual([]);
});
