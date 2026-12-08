import {
    expect,
    it,
} from "vitest";

const pkg = Object.values(import.meta.glob<{ scripts: Record<string, string>; }>("/package.json", { import: "default", eager: true }))[0];
const steps = (script = "") => script.split("&&").map(step => step.trim().replace(/^.*pnpm run /, ""));

// `ci` has no caller in this repo: the Cloudflare Pages build outside it runs `pnpm run ci`.
// It is `check` without e2e and without repairs, so each repairing step has a read-only twin.
it("pnpm run ci 是 check 的唯讀版，缺了或少一步都算錯", () => {
    const readOnly: Record<string, string> = { "schema:gen": "schema:check", "format": "format:check", "knip:fix": "knip:ci", "lint:fix": "lint" };
    const expected = steps(pkg?.scripts.check).filter(step => step !== "test:e2e").map(step => readOnly[step] ?? step);
    expect(new Set(steps(pkg?.scripts.ci)), "package.json 的 ci 要涵蓋 check 的每一步（唯讀版），Cloudflare Pages 靠它").toEqual(new Set(expected));
});

// Vitest only picks up `*.test.ts`; Playwright's `*.spec.ts` live in e2e/.
it("src/ 底下沒有不會被執行的 *.spec.ts", () => {
    expect(Object.keys(import.meta.glob("/src/**/*.spec.ts"))).toEqual([]);
});
