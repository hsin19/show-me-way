import { load } from "js-yaml";
import vitePlus from "vite-plus/package.json";
import {
    expect,
    it,
} from "vite-plus/test";
// eslint-disable-next-line no-restricted-imports -- repo files sit outside src/lib
import nodeVersion from "../.node-version?raw";

interface Workflow {
    jobs: Record<string, { uses?: string; steps?: { uses?: string; run?: string; }[]; }>;
}
interface DependabotGroup {
    "applies-to"?: string;
    "patterns": string[];
    "exclude-patterns"?: string[];
}

const pkg = Object.values(import.meta.glob<{ scripts: Record<string, string>; devDependencies: Record<string, string>; }>("/package.json", { import: "default", eager: true }))[0];
const workspace = load(Object.values(import.meta.glob<string>("/pnpm-workspace.yaml", { query: "?raw", import: "default", eager: true }))[0]!) as { catalog: Record<string, string>; };
const github = import.meta.glob<string>("/.github/**/*.yml", { query: "?raw", import: "default", eager: true, exhaustive: true });
const workflow = (name: string) => Object.values((load(github[`/.github/workflows/${name}.yml`]!) as Workflow).jobs);
const actionsIn = (name: string) => workflow(name).flatMap(job => [job, ...job.steps ?? []]).flatMap(({ uses }) => uses && !uses.startsWith("./") ? [uses.replace(/@.*/, "")] : []);
const steps = (script = "") => script.split("&&").map(step => step.trim().replace(/^.*pnpm run /, ""));

// `ci` has no caller in this repo: the Cloudflare Pages build outside it runs `pnpm run ci`.
// It is `check` without e2e and without repairs, so each repairing step has a read-only twin.
it("pnpm run ci 是 check 的唯讀版，缺了或少一步都算錯", () => {
    const readOnly: Record<string, string> = { "schema:gen": "schema:check", "format": "format:check", "knip:fix": "knip:ci", "lint:fix": "lint" };
    const expected = steps(pkg?.scripts.check).filter(step => step !== "test:e2e").map(step => readOnly[step] ?? step);
    expect(new Set(steps(pkg?.scripts.ci)), "package.json 的 ci 要涵蓋 check 的每一步（唯讀版），Cloudflare Pages 靠它").toEqual(new Set(expected));
});

// check.yml spells the steps out one by one, so that a red step names what failed.
it("check.yml 跑的就是 pnpm run ci 的每一步，加上 e2e", () => {
    const ran = workflow("check").flatMap(job => job.steps ?? []).flatMap(step => /^pnpm run (\S+)/.exec(step.run ?? "")?.[1] ?? []);
    const expected = [...steps(pkg?.scripts.ci).map(step => step === "test" ? "test:ci" : step), "test:e2e"];
    expect(ran.sort(), "check.yml 要和 package.json 的 ci 一致，不然本機過的 PR 上不會過，或反過來").toEqual(expected.sort());
});

it("catalog 裡的 vite 和 vitest 是這版 Vite+ 綁定的版本", () => {
    const { vite, vitest } = vitePlus.dependencies;
    expect(
        workspace.catalog,
        "升 Vite+ 時手動改 pnpm-workspace.yaml 的 catalog，四個版本一起換，對照 `npm view vite-plus@<新版本> dependencies`。不要用 `vp migrate`：它會拿 Oxlint 換掉 ESLint，.svelte 裡的錯就抓不到了",
    ).toMatchObject({ vite, vitest, "@vitest/coverage-v8": vitest });
});

it("@types/node 的 major 跟著 .node-version", () => {
    expect(/\d+/.exec(pkg?.devDependencies["@types/node"] ?? "")?.[0], "升 Node 時 @types/node 要一起升：Dependabot 不會升它的 major").toBe(nodeVersion.trim());
});

// A green PR is merged unattended, and one bumping an action no PR runs is green whatever it breaks.
it.each(["version-updates", "security-updates"])("只有 deploy.yml 用的 action，%s 落在不會自動合併的 -manual 組", kind => {
    const { updates } = load(github["/.github/dependabot.yml"]!) as { updates: { "package-ecosystem": string; "groups": Record<string, DependabotGroup>; }[]; };
    const groups = Object.entries(updates.find(update => update["package-ecosystem"] === "github-actions")!.groups);
    const holds = (list: string[] | undefined, action: string) => list?.some(pattern => pattern === "*" || pattern === action) ?? false;
    // Dependabot puts a dependency in the first group that takes it.
    const groupOf = (action: string) => groups.find(([, group]) => (group["applies-to"] ?? "version-updates") === kind && holds(group.patterns, action) && !holds(group["exclude-patterns"], action))?.[0];

    const onPr = [...actionsIn("check"), ...actionsIn("pr")];
    const all = [...new Set([...onPr, ...actionsIn("deploy")])];
    expect(all.filter(action => groupOf(action)?.endsWith("-manual")).sort(), "dependabot.yml 的 -manual 組要剛好是 PR 檢查跑不到的 action").toEqual(all.filter(action => !onPr.includes(action)).sort());
});

// Vitest only picks up `*.test.ts`; Playwright's `*.spec.ts` live in e2e/.
it("src/ 底下沒有不會被執行的 *.spec.ts", () => {
    expect(Object.keys(import.meta.glob("/src/**/*.spec.ts"))).toEqual([]);
});
