import { describe, expect, it } from "vitest";
import { parseDiff } from "./parseDiff.js";

const SINGLE_HUNK = [
  "@@ -1,3 +1,4 @@",
  " context one",
  "-old line",
  "+new line",
  "+another",
  " context two"
].join("\n");

describe("parseDiff", () => {
  it("parses a hunk header and its lines", () => {
    const [hunk] = parseDiff(SINGLE_HUNK, "src/a.ts");

    expect(hunk).toMatchObject({
      file: "src/a.ts",
      oldStart: 1,
      oldLines: 3,
      newStart: 1,
      newLines: 4,
      header: "@@ -1,3 +1,4 @@"
    });
    expect(hunk?.lines).toHaveLength(5);
  });

  it("marks only added lines as commentable and numbers them on the new side", () => {
    const [hunk] = parseDiff(SINGLE_HUNK, "src/a.ts");
    const added = hunk?.lines.filter((line) => line.type === "added") ?? [];

    expect(added).toEqual([
      { file: "src/a.ts", type: "added", content: "new line", newLine: 2, commentable: true },
      { file: "src/a.ts", type: "added", content: "another", newLine: 3, commentable: true }
    ]);
  });

  it("keeps removed lines on the old side and not commentable", () => {
    const [hunk] = parseDiff(SINGLE_HUNK, "src/a.ts");
    const removed = hunk?.lines.find((line) => line.type === "removed");

    expect(removed).toEqual({
      file: "src/a.ts",
      type: "removed",
      content: "old line",
      oldLine: 2,
      commentable: false
    });
  });

  it("keeps context lines with both line numbers and not commentable", () => {
    const [hunk] = parseDiff(SINGLE_HUNK, "src/a.ts");
    const context = hunk?.lines.filter((line) => line.type === "context") ?? [];

    expect(context[0]).toMatchObject({ content: "context one", oldLine: 1, newLine: 1, commentable: false });
    expect(context[1]).toMatchObject({ content: "context two", oldLine: 3, newLine: 4, commentable: false });
  });

  it("handles a new file whose old side is empty", () => {
    const [hunk] = parseDiff("@@ -0,0 +1,2 @@\n+first\n+second", "src/new.ts");

    expect(hunk).toMatchObject({ oldStart: 1, oldLines: 0, newStart: 1, newLines: 2 });
    expect(hunk?.lines.map((line) => line.newLine)).toEqual([1, 2]);
  });

  it("handles a deletion-only hunk", () => {
    const [hunk] = parseDiff("@@ -5,2 +4,0 @@\n-gone a\n-gone b", "src/old.ts");

    expect(hunk?.lines).toHaveLength(2);
    expect(hunk?.lines.every((line) => line.commentable === false)).toBe(true);
  });

  it("parses a multi-file patch and takes the path from the header", () => {
    const patch = [
      "diff --git a/a.ts b/a.ts",
      "--- a/a.ts",
      "+++ b/a.ts",
      "@@ -1,1 +1,2 @@",
      " existing",
      "+added a",
      "diff --git a/b.ts b/b.ts",
      "--- a/b.ts",
      "+++ b/b.ts",
      "@@ -1,1 +1,2 @@",
      " existing b",
      "+added b"
    ].join("\n");

    const hunks = parseDiff(patch);

    expect(hunks.map((hunk) => hunk.file)).toEqual(["a.ts", "b.ts"]);
    expect(hunks[1]?.lines.find((line) => line.type === "added")?.content).toBe("added b");
  });

  it("returns no hunks for an empty patch", () => {
    expect(parseDiff("")).toEqual([]);
    expect(parseDiff("   \n  ")).toEqual([]);
  });

  it("returns no hunks for text without a hunk header", () => {
    expect(parseDiff("this is not a diff")).toEqual([]);
  });

  it("keeps multiple hunks of one file in order", () => {
    const patch = [
      "@@ -1,1 +1,2 @@",
      " first",
      "+added first",
      "@@ -10,1 +11,2 @@",
      " tenth",
      "+added tenth"
    ].join("\n");

    const hunks = parseDiff(patch, "src/a.ts");

    expect(hunks).toHaveLength(2);
    expect(hunks.map((hunk) => hunk.newStart)).toEqual([1, 11]);
  });

  it("strips the diff marker from the content", () => {
    const [hunk] = parseDiff(SINGLE_HUNK, "src/a.ts");
    const contents = hunk?.lines.map((line) => line.content) ?? [];

    expect(contents).toEqual(["context one", "old line", "new line", "another", "context two"]);
  });
});
