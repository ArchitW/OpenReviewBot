import { describe, expect, it } from "vitest";
import { ReviewableFileSchema, type ReviewableFile } from "../schemas/git.js";
import { buildCommentableLines } from "./lineMapper.js";

const PATCH = [
  "@@ -1,3 +1,4 @@",
  " context one",
  "-old line",
  "+new line",
  "+another",
  " context two"
].join("\n");

function reviewableFile(overrides: Record<string, unknown> = {}): ReviewableFile {
  return ReviewableFileSchema.parse({
    path: "src/a.ts",
    status: "modified",
    additions: 2,
    deletions: 1,
    changes: 3,
    patch: PATCH,
    reviewable: true,
    ...overrides
  });
}

describe("buildCommentableLines", () => {
  it("returns one entry per added line", () => {
    expect(buildCommentableLines([reviewableFile()])).toEqual([
      { file: "src/a.ts", line: 2, content: "new line" },
      { file: "src/a.ts", line: 3, content: "another" }
    ]);
  });

  it("skips a file that is not reviewable", () => {
    expect(buildCommentableLines([reviewableFile({ reviewable: false, skipReason: "excluded" })])).toEqual([]);
  });

  it("skips a removed file", () => {
    expect(buildCommentableLines([reviewableFile({ status: "removed" })])).toEqual([]);
  });

  it("skips a file without a patch", () => {
    expect(buildCommentableLines([reviewableFile({ patch: undefined })])).toEqual([]);
  });

  it("collects lines from several files in input order", () => {
    const lines = buildCommentableLines([
      reviewableFile({ path: "src/a.ts" }),
      reviewableFile({ path: "src/b.ts", patch: "@@ -1,1 +1,1 @@\n+only b" }),
      reviewableFile({ path: "src/c.ts", reviewable: false, skipReason: "binary" })
    ]);

    expect(lines).toEqual([
      { file: "src/a.ts", line: 2, content: "new line" },
      { file: "src/a.ts", line: 3, content: "another" },
      { file: "src/b.ts", line: 1, content: "only b" }
    ]);
  });

  it("does not treat context or removed lines as commentable", () => {
    const lines = buildCommentableLines([
      reviewableFile({ path: "src/context.ts", patch: "@@ -1,2 +1,2 @@\n context\n-removed\n+added" })
    ]);

    expect(lines).toEqual([{ file: "src/context.ts", line: 2, content: "added" }]);
  });

  it("handles a renamed file under its new path", () => {
    const lines = buildCommentableLines([
      reviewableFile({ status: "renamed", previousPath: "src/old.ts", path: "src/new-path.ts" })
    ]);

    expect(lines.every((line) => line.file === "src/new-path.ts")).toBe(true);
  });

  it("returns no lines for an empty file list", () => {
    expect(buildCommentableLines([])).toEqual([]);
  });
});
