// A line diff is enough for AI-proposed edits because both sides come out of the
// same `serializeToYaml` — there is no formatting noise for a word diff to see
// through, and this needs no dependency.

type DiffLineType = "equal" | "added" | "removed";

export interface DiffLine {
    type: DiffLineType;
    text: string;
}

// The trailing newline goes, or the serializer's final "\n" shows up as an empty
// diff line on both sides.
function splitLines(text: string): string[] {
    return text.replace(/\n$/, "").split("\n");
}

/**
 * A unified (git-style) diff: every line in order, removals before additions
 * within a change. O(m·n) in time and memory, which is fine for an itinerary and
 * would not be for a large file.
 */
export function diffLines(oldText: string, newText: string): DiffLine[] {
    const a = splitLines(oldText);
    const b = splitLines(newText);
    const m = a.length;
    const n = b.length;

    // dp[i][j] = length of the LCS of a[i..] and b[j..], filled from the end.
    const dp: number[][] = Array.from({ length: m }, () => new Array<number>(n).fill(0));
    // Past either end there is nothing left to share.
    const lcs = (i: number, j: number) => dp[i]?.[j] ?? 0;
    for (const [i, row] of [...dp.entries()].reverse()) {
        for (let j = n - 1; j >= 0; j--) {
            row[j] = a[i] === b[j] ? lcs(i + 1, j + 1) + 1 : Math.max(lcs(i + 1, j), lcs(i, j + 1));
        }
    }

    const out: DiffLine[] = [];
    let i = 0;
    let j = 0;
    let ai = a[i];
    let bj = b[j];
    while (ai !== undefined && bj !== undefined) {
        if (ai === bj) {
            out.push({ type: "equal", text: ai });
            ai = a[++i];
            bj = b[++j];
        } else if (lcs(i + 1, j) >= lcs(i, j + 1)) {
            out.push({ type: "removed", text: ai });
            ai = a[++i];
        } else {
            out.push({ type: "added", text: bj });
            bj = b[++j];
        }
    }
    for (const text of a.slice(i)) out.push({ type: "removed", text });
    for (const text of b.slice(j)) out.push({ type: "added", text });
    return out;
}

export function diffStats(lines: DiffLine[]): { added: number; removed: number; } {
    let added = 0;
    let removed = 0;
    for (const line of lines) {
        if (line.type === "added") added++;
        else if (line.type === "removed") removed++;
    }
    return { added, removed };
}
