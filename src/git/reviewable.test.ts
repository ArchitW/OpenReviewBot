import { describe, expect, it } from "vitest";
import type { ChangedFile } from "../schemas/git.js";
import { buildReviewableFiles } from "./reviewable.js";

function changedFile(overrides: Partial<ChangedFile> = {}): ChangedFile {
  return {
    path: "src/a.ts",
    status: "modified",
    additions: 3,
    deletions: 1,
    changes: 4,
    patch: "@@ -1,2 +1,3 @@",
    ...overrides
  };
}

describe("buildReviewableFiles", () => {
  it("marks a file with a patch as reviewable", () => {
    const [file] = buildReviewableFiles([changedFile()]);

    expect(file).toMatchObject({
      path: "src/a.ts",
      reviewable: true,
      isGenerated: false,
      isBinary: false
    });
    expect(file?.skipReason).toBeUndefined();
  });

  it("keeps the diff facts and URLs", () => {
    const [file] = buildReviewableFiles([
      changedFile({
        rawUrl: "https://raw.example.com/a.ts",
        blobUrl: "https://blob.example.com/a.ts"
      })
    ]);

    expect(file?.additions).toBe(3);
    expect(file?.deletions).toBe(1);
    expect(file?.changes).toBe(4);
    expect(file?.rawUrl).toBe("https://raw.example.com/a.ts");
    expect(file?.blobUrl).toBe("https://blob.example.com/a.ts");
  });

  it("marks a removed file as not reviewable", () => {
    const [file] = buildReviewableFiles([
      changedFile({ status: "removed", additions: 0, deletions: 4, changes: 4, patch: undefined })
    ]);

    expect(file?.reviewable).toBe(false);
    expect(file?.skipReason).toContain("removed");
  });

  it("marks a file without a patch as not reviewable", () => {
    const [file] = buildReviewableFiles([changedFile({ patch: undefined })]);

    expect(file?.reviewable).toBe(false);
    expect(file?.skipReason).toContain("did not return a patch");
  });

  it("treats an empty patch as missing", () => {
    const [file] = buildReviewableFiles([changedFile({ patch: "   " })]);

    expect(file?.reviewable).toBe(false);
    expect(file?.skipReason).toContain("did not return a patch");
  });

  it("keeps a renamed file reviewable when it has a patch", () => {
    const [file] = buildReviewableFiles([
      changedFile({ status: "renamed", previousPath: "src/old.ts" })
    ]);

    expect(file?.reviewable).toBe(true);
    expect(file?.previousPath).toBe("src/old.ts");
  });

  it("keeps the input order", () => {
    const files = buildReviewableFiles([
      changedFile({ path: "b.ts" }),
      changedFile({ path: "a.ts" }),
      changedFile({ path: "c.ts", patch: undefined })
    ]);

    expect(files.map((file) => file.path)).toEqual(["b.ts", "a.ts", "c.ts"]);
  });
});
