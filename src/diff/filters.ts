import { basename } from "node:path";
import { minimatch } from "minimatch";
import { buildReviewableFiles } from "../git/reviewable.js";
import type { PathConfig } from "../schemas/config.js";
import {
  ReviewableFileSchema,
  type ChangedFile,
  type ReviewableFile
} from "../schemas/git.js";

const MATCH_OPTIONS = { dot: true } as const;

const GENERATED_DIRECTORIES = new Set(["dist", "build", "vendor", "node_modules"]);

const GENERATED_FILENAMES = new Set(["package-lock.json", "yarn.lock", "pnpm-lock.yaml"]);

const BINARY_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "bmp",
  "ico",
  "webp",
  "tif",
  "tiff",
  "psd",
  "pdf",
  "zip",
  "gz",
  "tgz",
  "tar",
  "bz2",
  "xz",
  "7z",
  "rar",
  "jar",
  "war",
  "ear",
  "class",
  "exe",
  "dll",
  "so",
  "dylib",
  "o",
  "a",
  "obj",
  "lib",
  "bin",
  "dat",
  "db",
  "sqlite",
  "sqlite3",
  "mp3",
  "wav",
  "ogg",
  "flac",
  "aac",
  "m4a",
  "mp4",
  "mov",
  "avi",
  "mkv",
  "webm",
  "wmv",
  "flv",
  "woff",
  "woff2",
  "ttf",
  "otf",
  "eot",
  "wasm",
  "pyc",
  "pyo"
]);

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  ts: "TypeScript",
  tsx: "TypeScript",
  mts: "TypeScript",
  cts: "TypeScript",
  js: "JavaScript",
  jsx: "JavaScript",
  mjs: "JavaScript",
  cjs: "JavaScript",
  json: "JSON",
  jsonc: "JSON",
  yml: "YAML",
  yaml: "YAML",
  md: "Markdown",
  markdown: "Markdown",
  mdx: "Markdown",
  py: "Python",
  rb: "Ruby",
  go: "Go",
  rs: "Rust",
  java: "Java",
  kt: "Kotlin",
  kts: "Kotlin",
  c: "C",
  h: "C",
  cpp: "C++",
  cc: "C++",
  cxx: "C++",
  hpp: "C++",
  hh: "C++",
  hxx: "C++",
  cs: "C#",
  php: "PHP",
  swift: "Swift",
  scala: "Scala",
  sh: "Shell",
  bash: "Shell",
  zsh: "Shell",
  ps1: "PowerShell",
  sql: "SQL",
  html: "HTML",
  htm: "HTML",
  css: "CSS",
  scss: "SCSS",
  less: "Less",
  sass: "Sass",
  xml: "XML",
  toml: "TOML",
  ini: "INI",
  vue: "Vue",
  svelte: "Svelte",
  proto: "Protocol Buffers",
  graphql: "GraphQL",
  gql: "GraphQL",
  lua: "Lua",
  dart: "Dart",
  r: "R",
  tf: "Terraform",
  tfvars: "Terraform"
};

const LANGUAGE_BY_FILENAME: Record<string, string> = {
  dockerfile: "Dockerfile",
  makefile: "Makefile"
};

function normalizePath(filePath: string): string {
  return filePath.replace(/\\/g, "/");
}

function extensionOf(filePath: string): string {
  const name = basename(normalizePath(filePath));
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
}

/** Guess the source language from the file name or extension. */
export function detectLanguage(filePath: string): string | undefined {
  const name = basename(normalizePath(filePath));
  const byName = LANGUAGE_BY_FILENAME[name.toLowerCase()];
  if (byName !== undefined) {
    return byName;
  }

  const extension = extensionOf(name);
  return extension.length > 0 ? LANGUAGE_BY_EXTENSION[extension] : undefined;
}

function hasBinaryExtension(filePath: string): boolean {
  return BINARY_EXTENSIONS.has(extensionOf(filePath));
}

function isBinaryFile(file: ChangedFile): boolean {
  if (hasBinaryExtension(file.path)) {
    return true;
  }
  return file.patch !== undefined && file.patch.includes("\u0000");
}

function isGeneratedPath(filePath: string): boolean {
  const segments = normalizePath(filePath).split("/");
  const name = basename(normalizePath(filePath)).toLowerCase();

  if (GENERATED_FILENAMES.has(name)) {
    return true;
  }
  if (name.endsWith(".lock") || name.endsWith(".min.js")) {
    return true;
  }
  return segments.slice(0, -1).some((segment) => GENERATED_DIRECTORIES.has(segment));
}

function matchingPattern(filePath: string, patterns: string[]): string | undefined {
  return patterns.find((pattern) => minimatch(filePath, pattern, MATCH_OPTIONS));
}

function skipped(
  file: ChangedFile,
  details: {
    language: string | undefined;
    isGenerated: boolean;
    isBinary: boolean;
    skipReason: string;
  }
): ReviewableFile {
  return ReviewableFileSchema.parse({
    ...file,
    reviewable: false,
    language: details.language,
    isGenerated: details.isGenerated,
    isBinary: details.isBinary,
    skipReason: details.skipReason
  });
}

/**
 * Apply path include/exclude rules and file checks to changed files.
 *
 * The result keeps the input order. A file is reviewable only when it passes
 * every rule, has a patch, and is not removed.
 */
export function filterFiles(files: ChangedFile[], config: PathConfig): ReviewableFile[] {
  const baseFiles = buildReviewableFiles(files);

  return files.map((file, index) => {
    const filePath = normalizePath(file.path);
    const language = detectLanguage(filePath);
    const isBinary = isBinaryFile({ ...file, path: filePath });
    const isGenerated = isGeneratedPath(filePath);
    const flags = { language, isGenerated, isBinary };

    if (isBinary) {
      return skipped(file, { ...flags, skipReason: "Binary file cannot be reviewed." });
    }

    if (matchingPattern(filePath, config.include) === undefined) {
      return skipped(file, {
        ...flags,
        skipReason: "Path does not match any include rule."
      });
    }

    const excludedBy = matchingPattern(filePath, config.exclude);
    if (excludedBy !== undefined) {
      return skipped(file, {
        ...flags,
        skipReason: `Excluded by path rule: ${excludedBy}`
      });
    }

    if (isGenerated) {
      return skipped(file, { ...flags, skipReason: "Generated file is not reviewable." });
    }

    const base = baseFiles[index];
    if (base === undefined || !base.reviewable) {
      return skipped(file, {
        ...flags,
        skipReason: base?.skipReason ?? "File is not reviewable."
      });
    }

    return ReviewableFileSchema.parse({
      ...file,
      ...flags,
      reviewable: true
    });
  });
}
