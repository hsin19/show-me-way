import { describe, expect, it } from "vite-plus/test";
// The src tsconfig has no node types, so a Vite `?raw` import stands in for readFileSync.
// eslint-disable-next-line no-restricted-imports -- public/ fixture sits outside src/lib
import templateYaml from "../../../public/itinerary.yaml?raw";
// eslint-disable-next-line no-restricted-imports -- the generated schema sits outside src/lib
import generatedSchema from "../../../schema/showmeway-schema.json";
import { findUnexpectedKeys, type SchemaNode } from "./schema-keys";
import { parseYaml } from "./trip";

const SCHEMA: SchemaNode = {
    properties: {
        trip: { properties: { name: {} } },
        days: {
            items: { properties: { date: {}, timeline: { items: { properties: { title: {} } } } } },
        },
    },
};

describe("findUnexpectedKeys", () => {
    it("回報 schema 不認得的欄位，路徑含陣列索引", () => {
        const doc = {
            trip: { name: "t", nmae: "typo" },
            days: [{ date: "2026-01-01", timeline: [{ title: "a" }, { title: "b", mapLnk: "x" }] }],
        };
        expect(findUnexpectedKeys(doc, SCHEMA)).toEqual([
            "trip.nmae",
            "days[0].timeline[1].mapLnk",
        ]);
    });

    it("認得的欄位、空值與非物件的值都不回報", () => {
        expect(findUnexpectedKeys({ trip: { name: "t" }, days: [] }, SCHEMA)).toEqual([]);
        expect(findUnexpectedKeys("字串", SCHEMA)).toEqual([]);
        expect(findUnexpectedKeys(null, SCHEMA)).toEqual([]);
    });

    // Uses the real schema and template, so this walk fails as soon as the schema changes shape (to
    // $ref, for example), instead of recognizing nothing or letting everything through.
    it("範本行程沒有多餘欄位；手誤的欄位名稱會被抓到", () => {
        expect(findUnexpectedKeys(parseYaml(templateYaml), generatedSchema)).toEqual([]);
        expect(
            findUnexpectedKeys(
                parseYaml(templateYaml.replace("mapLink:", "mapLnk:")),
                generatedSchema,
            ),
        ).toEqual(["trip.hotels[0].mapLnk"]);
    });
});

describe("schema 與範本", () => {
    interface Node {
        description?: string;
        properties?: Record<string, Node>;
        items?: Node;
        anyOf?: Node[];
        oneOf?: Node[];
    }
    function fields(node: Node | undefined, path = ""): [string, Node][] {
        if (!node) return [];
        return [
            ...Object.entries(node.properties ?? {}).flatMap(([key, child]): [string, Node][] => {
                const at = path ? `${path}.${key}` : key;
                return [[at, child], ...fields(child, at)];
            }),
            ...fields(node.items, `${path}[]`),
            ...[...(node.anyOf ?? []), ...(node.oneOf ?? [])].flatMap((branch) =>
                fields(branch, path),
            ),
        ];
    }
    const schemaFields = fields(generatedSchema as Node);

    // Authors (people and agents) and the editor read these instead of a field table.
    it("每個欄位都有寫給作者看的 description", () => {
        expect(
            schemaFields.filter(([, node]) => !node.description?.trim()).map(([path]) => path),
            "在 trip-schema.ts 用 v.description 說明",
        ).toEqual([]);
    });

    // What the template does not show, nobody copying it learns about.
    it("範本行程用到 schema 的每個欄位", () => {
        const NOT_IN_TEMPLATE = new Set([
            "trip.id", // minted per device; a template carrying one would bind every copy to one Drive file
            "days[].timeline[].attachments", // written by the app's upload, which knows the Drive file id
        ]);
        const used = new Set<string>();
        const walk = (value: unknown, path: string): void => {
            if (Array.isArray(value)) value.forEach((item) => walk(item, `${path}[]`));
            else if (value && typeof value === "object") {
                for (const [key, child] of Object.entries(value)) {
                    const at = path ? `${path}.${key}` : key;
                    used.add(at);
                    walk(child, at);
                }
            }
        };
        walk(parseYaml(templateYaml), "");
        // A hotel carries exactly an event's fields, so the timeline shows those for both.
        const missing = schemaFields
            .map(([path]) => path)
            .filter(
                (path) =>
                    !used.has(path) &&
                    !used.has(path.replace(/^trip\.hotels\[\]/, "days[].timeline[]")),
            )
            .filter(
                (path) =>
                    ![...NOT_IN_TEMPLATE].some(
                        (skip) =>
                            path === skip ||
                            path.startsWith(`${skip}[]`) ||
                            path.startsWith(`${skip}.`),
                    ),
            );
        expect(missing, "在 public/itinerary.yaml 加一個用到它的例子").toEqual([]);
    });
});
