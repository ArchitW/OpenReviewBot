import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, PathConfigSchema, type PathConfig } from "../schemas/config.js";
import type { ChangedFile } from "../schemas/git.js";
import { filterFiles } from "./filters.js";

function changedFile(overrides: Partial<ChangedFile> = {}): ChangedFile {
  return {
    path: "src/a.ts",
    status: "modified",
    additions: 3,
    deletions: 1,
    changes: 4,
    patch: "@@ -1,2 +1,3 @@\n+line",
    ...overrides
  };
}

function pathConfig(overrides: Partial<PathConfig> = {}): PathConfig {
  return PathConfigSchema.parse({ ...DEFAULT_CONFIG.paths, ...overrides });
}

describe("filterFiles", () => {
  it("keeps a matching source file and adds its language and flags", () => {
    const [file] = filterFiles([changedFile()], pathConfig());

    expect(file).toMatchObject({
      path: "src/a.ts",
      reviewable: true,
      language: "TypeScript",
      isGenerated: false,
      isBinary: false
    });
    expect(file?.skipReason).toBeUndefined();
  });

  it("keeps the diff facts and URLs", () => {
    const [file] = filterFiles(
      [
        changedFile({
          rawUrl: "https://raw.example.com/a.ts",
          blobUrl: "https://blob.example.com/a.ts"
        })
      ],
      pathConfig()
    );

    expect(file?.additions).toBe(3);
    expect(file?.deletions).toBe(1);
    expect(file?.changes).toBe(4);
    expect(file?.rawUrl).toBe("https://raw.example.com/a.ts");
    expect(file?.blobUrl).toBe("https://blob.example.com/a.ts");
  });

  it("keeps the input order", () => {
    const files = filterFiles(
      [changedFile({ path: "b.ts" }), changedFile({ path: "a.ts" }), changedFile({ path: "c.png" })],
      pathConfig()
    );

    expect(files.map((file) => file.path)).toEqual(["b.ts", "a.ts", "c.png"]);
  });

  it("skips a file that does not match an include pattern", () => {
    const [file] = filterFiles(
      [changedFile({ path: "docs/readme.md" })],
      pathConfig({ include: ["src/**"] })
    );

    expect(file?.reviewable).toBe(false);
    expect(file?.skipReason).toContain("include");
  });

  it("includes files matching any include pattern", () => {
    const files = filterFiles(
      [changedFile({ path: "src/a.ts" }), changedFile({ path: "apps/b.ts" })],
      pathConfig({ include: ["src/**", "apps/**"] })
    );

    expect(files.every((file) => file.reviewable)).toBe(true);
  });

  it("includes dotfiles under the default include pattern", () => {
    const [file] = filterFiles(
      [changedFile({ path: ".github/workflows/ci.yml" })],
      pathConfig()
    );

    expect(file?.reviewable).toBe(true);
    expect(file?.language).toBe("YAML");
  });

  it("skips a file that matches an exclude pattern and names the rule", () => {
    const [file] = filterFiles(
      [changedFile({ path: "package-lock.json" })],
      pathConfig()
    );

    expect(file?.reviewable).toBe(false);
    expect(file?.skipReason).toBe("Excluded by path rule: **/package-lock.json");
  });

  it("applies a custom exclude pattern", () => {
    const [file] = filterFiles(
      [changedFile({ path: "generated/client.ts" })],
      pathConfig({ exclude: ["generated/**"] })
    );

    expect(file?.reviewable).toBe(false);
    expect(file?.skipReason).toBe("Excluded by path rule: generated/**");
  });

  it("skips a binary file by extension and keeps its patch facts", () => {
    const [file] = filterFiles([changedFile({ path: "assets/logo.PNG", patch: undefined })], pathConfig());

    expect(file?.reviewable).toBe(false);
    expect(file?.isBinary).toBe(true);
    expect(file?.skipReason?.toLowerCase()).toContain("binary");
  });

  it("skips a file whose patch contains a null byte", () => {
    const [file] = filterFiles(
      [changedFile({ path: "src/data.ts", patch: "@@ -1 +1 @@\n+value\u0000here" })],
      pathConfig()
    );

    expect(file?.reviewable).toBe(false);
    expect(file?.isBinary).toBe(true);
    expect(file?.skipReason?.toLowerCase()).toContain("binary");
  });

  it("skips generated lock files", () => {
    const [file] = filterFiles(
      [changedFile({ path: "Cargo.lock" })],
      pathConfig({ exclude: [] })
    );

    expect(file?.reviewable).toBe(false);
    expect(file?.isGenerated).toBe(true);
    expect(file?.skipReason?.toLowerCase()).toContain("generated");
  });

  it("skips generated minified files", () => {
    const [file] = filterFiles(
      [changedFile({ path: "public/app.min.js" })],
      pathConfig({ exclude: [] })
    );

    expect(file?.reviewable).toBe(false);
    expect(file?.isGenerated).toBe(true);
    expect(file?.skipReason?.toLowerCase()).toContain("generated");
  });

  it.each([
    "dist/index.js",
    "build/index.js",
    "vendor/lib/index.js",
    "node_modules/pkg/index.js",
    "packages/app/dist/index.js"
  ])("skips the generated directory path %s", (path) => {
    const [file] = filterFiles([changedFile({ path })], pathConfig({ exclude: [] }));

    expect(file?.reviewable).toBe(false);
    expect(file?.isGenerated).toBe(true);
    expect(file?.skipReason?.toLowerCase()).toContain("generated");
  });

  it("skips a file with a missing patch", () => {
    const [file] = filterFiles([changedFile({ patch: undefined })], pathConfig());

    expect(file?.reviewable).toBe(false);
    expect(file?.skipReason).toContain("did not return a patch");
  });

  it("treats an empty patch as missing", () => {
    const [file] = filterFiles([changedFile({ patch: "   " })], pathConfig());

    expect(file?.reviewable).toBe(false);
    expect(file?.skipReason).toContain("did not return a patch");
  });

  it("skips a removed file", () => {
    const [file] = filterFiles(
      [changedFile({ status: "removed", additions: 0, deletions: 4, changes: 4, patch: undefined })],
      pathConfig()
    );

    expect(file?.reviewable).toBe(false);
    expect(file?.skipReason).toContain("removed");
  });

  it("keeps a renamed file reviewable when it has a patch", () => {
    const [file] = filterFiles(
      [changedFile({ status: "renamed", previousPath: "src/old.ts", path: "src/new.ts" })],
      pathConfig()
    );

    expect(file?.reviewable).toBe(true);
    expect(file?.previousPath).toBe("src/old.ts");
  });

  it.each([
    ["src/a.ts", "TypeScript"],
    ["src/a.tsx", "TypeScript"],
    ["src/a.js", "JavaScript"],
    ["src/a.py", "Python"],
    ["src/a.go", "Go"],
    ["src/a.rs", "Rust"],
    ["src/a.java", "Java"],
    ["src/a.md", "Markdown"],
    ["src/a.json", "JSON"],
    ["src/a.yml", "YAML"],
    ["src/a.sh", "Shell"]
  ])("detects the language for %s as %s", (path, language) => {
    const [file] = filterFiles([changedFile({ path })], pathConfig());

    expect(file?.language).toBe(language);
  });

  it("leaves the language undefined for an unknown extension", () => {
    const [file] = filterFiles([changedFile({ path: "src/a.xyz" })], pathConfig());

    expect(file?.language).toBeUndefined();
  });

  it("normalizes backslash path separators", () => {
    const [file] = filterFiles(
      [changedFile({ path: "dist\\index.js" })],
      pathConfig({ exclude: [] })
    );

    expect(file?.isGenerated).toBe(true);
    expect(file?.reviewable).toBe(false);
  });
});
