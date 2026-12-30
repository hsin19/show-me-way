import { expect, it } from "vite-plus/test";

const pkg = Object.values(
    import.meta.glob<{ scripts: Record<string, string> }>("/package.json", {
        import: "default",
        eager: true,
    }),
)[0];
const steps = (script: string) =>
    (pkg?.scripts[script] ?? "").split("&&").map((step) => step.trim().replace(/^.*pnpm run /, ""));
/** What `check` runs: the scripts check:slim hands to `repolint run`, and those it adds itself. */
const checks = steps("check")
    .flatMap((step) =>
        step === "check:slim"
            ? (pkg?.scripts[step]?.split('repolint run "pnpm run" ')[1]?.split(" ") ?? [])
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
