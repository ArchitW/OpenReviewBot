import {
  CommentableLineSchema,
  type CommentableLine
} from "../schemas/diff.js";
import type { ReviewableFile } from "../schemas/git.js";
import { parseDiff } from "./parseDiff.js";

/**
 * Build the map of lines that accept an inline comment.
 *
 * Only added lines on the new side of a reviewable file are commentable in the
 * MVP. Removed files and files without a patch are skipped.
 */
export function buildCommentableLines(files: ReviewableFile[]): CommentableLine[] {
  const lines: CommentableLine[] = [];

  for (const file of files) {
    if (!file.reviewable || file.status === "removed" || file.patch === undefined) {
      continue;
    }

    for (const hunk of parseDiff(file.patch, file.path)) {
      for (const line of hunk.lines) {
        if (!line.commentable || line.newLine === undefined) {
          continue;
        }
        lines.push({ file: file.path, line: line.newLine, content: line.content });
      }
    }
  }

  return CommentableLineSchema.array().parse(lines);
}
