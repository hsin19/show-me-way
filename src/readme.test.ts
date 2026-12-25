import { findUnexpectedKeys } from "$lib/domain/schema-keys";
import {
    parseYaml,
    validateYaml,
} from "$lib/domain/trip";
import { lintItinerary } from "$lib/domain/trip-lint";
import {
    expect,
    it,
} from "vite-plus/test";
// eslint-disable-next-line no-restricted-imports -- repo files sit outside src/lib
import readme from "../README.md?raw";
// eslint-disable-next-line no-restricted-imports -- the generated schema sits outside src/lib
import schema from "../schema/showmeway-schema.json";

// The README's sample is what a reader copies. A field renamed in the schema still loads
// under its old name, so loading alone would not notice a stale one.
it("README 的最小範例照 schema 寫，載得進來也沒有提醒", () => {
    const sample = /```yaml\n([\s\S]*?)```/.exec(readme)?.[1];
    const doc = parseYaml(sample ?? "");
    expect(() => validateYaml(sample ?? "")).not.toThrow();
    expect(findUnexpectedKeys(doc, schema), "README 範例用了 schema 沒有的欄位").toEqual([]);
    expect(lintItinerary(doc)).toEqual({ problems: [], notes: [] });
});
