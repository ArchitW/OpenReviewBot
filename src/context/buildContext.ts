import type { OpenReviewBotConfig } from "../schemas/config.js";
import type { CommentableLine } from "../schemas/diff.js";
import type { PullRequestContext, ReviewableFile } from "../schemas/git.js";
import { redactSecrets } from "../utils/redaction.js";

export interface ContextBuildInput {
  pr: PullRequestContext;
  reviewableFiles: ReviewableFile[];
  commentableLines: CommentableLine[];
  config: OpenReviewBotConfig;
}

export interface ContextChunk {
  index: number;
  total: number;
  diffText: string;
  commentableLines: CommentableLine[];
  files: ReviewableFile[];
}

export interface BuiltReviewContext {
  diffText: string;
  commentableLines: CommentableLine[];
  changedFilesList: string;
  chunks: ContextChunk[];
  chunked: boolean;
  totalFiles: number;
}

const TRUNCATION_MARKER = "\n... [truncated]";

function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  if (maxChars <= TRUNCATION_MARKER.length) {
    return text.slice(0, maxChars);
  }
  return `${text.slice(0, maxChars - TRUNCATION_MARKER.length)}${TRUNCATION_MARKER}`;
}

function fileSection(file: ReviewableFile): string {
  return [
    `File: ${file.path}`,
    `Status: ${file.status}`,
    "Patch:",
    "```diff",
    file.patch ?? "",
    "```"
  ].join("\n");
}

function formatChangedFile(file: ReviewableFile): string {
  return `- ${file.path} | ${file.status} | +${file.additions} -${file.deletions} | ${file.language ?? "Unknown"}`;
}

function maybeRedact(text: string, enabled: boolean): string {
  return enabled ? redactSecrets(text).redacted : text;
}

function redactLines(lines: CommentableLine[], enabled: boolean): CommentableLine[] {
  if (!enabled) {
    return lines.map((line) => ({ ...line }));
  }
  return lines.map((line) => ({
    ...line,
    content: redactSecrets(line.content).redacted
  }));
}

/**
 * Build review context from already-filtered files and commentable lines.
 *
 * The diff text is redacted when configured. If the combined text exceeds
 * review.max_diff_chars, files are grouped into chunks that each fit the limit.
 */
export function buildReviewContext(input: ContextBuildInput): BuiltReviewContext {
  const redact = input.config.privacy.redact_secrets;
  const maxChars = input.config.review.max_diff_chars;

  const changedFilesList = input.reviewableFiles.map(formatChangedFile).join("\n");
  const allLines = redactLines(input.commentableLines, redact);
  const entries = input.reviewableFiles.map((file) => {
    const section = maybeRedact(fileSection(file), redact);
    const lines = allLines.filter((line) => line.file === file.path);
    return { file, section, lines };
  });

  const fullDiffText = entries.map((entry) => entry.section).join("\n");
  const diffText = truncate(fullDiffText, maxChars);

  const chunkDiffs: string[] = [];
  const chunkFiles: ReviewableFile[][] = [];
  const chunkLines: CommentableLine[][] = [];
  let currentDiff = "";
  let currentFiles: ReviewableFile[] = [];
  let currentLines: CommentableLine[] = [];

  const flush = (): void => {
    if (currentFiles.length === 0 && currentDiff.length === 0) {
      return;
    }
    chunkDiffs.push(currentDiff);
    chunkFiles.push(currentFiles);
    chunkLines.push(currentLines);
    currentDiff = "";
    currentFiles = [];
    currentLines = [];
  };

  for (const entry of entries) {
    const section = truncate(entry.section, maxChars);
    const separator = currentDiff.length > 0 ? "\n" : "";
    if (currentDiff.length > 0 && currentDiff.length + separator.length + section.length > maxChars) {
      flush();
    }
    const prefix = currentDiff.length > 0 ? "\n" : "";
    currentDiff += `${prefix}${section}`;
    currentFiles.push(entry.file);
    currentLines.push(...entry.lines);
  }
  flush();

  const total = Math.max(1, chunkDiffs.length);
  const chunks: ContextChunk[] =
    chunkDiffs.length === 0
      ? [
          {
            index: 1,
            total: 1,
            diffText: "",
            commentableLines: [],
            files: []
          }
        ]
      : chunkDiffs.map((chunkDiff, index) => ({
          index: index + 1,
          total,
          diffText: chunkDiff,
          commentableLines: chunkLines[index] ?? [],
          files: chunkFiles[index] ?? []
        }));

  return {
    diffText,
    commentableLines: allLines,
    changedFilesList,
    chunks,
    chunked: chunks.length > 1,
    totalFiles: input.reviewableFiles.length
  };
}
