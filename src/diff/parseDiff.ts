import parse from "parse-diff";
import { DiffHunkSchema, type DiffHunk, type DiffLine } from "../schemas/diff.js";

/**
 * parse-diff reports 0 for the start line of an empty side.
 * The contract requires a positive start line, so an empty side starts at 1.
 */
function startLine(value: number): number {
  return value > 0 ? value : 1;
}

/** The diff text carries a one-character marker: "+", "-", or a space. */
function lineContent(content: string): string {
  return content.length > 0 ? content.slice(1) : "";
}

/**
 * Parse a unified diff patch into hunks and lines.
 *
 * Only lines on the new (RIGHT) side of an added line are commentable.
 * `file` labels hunks that arrive without a file header, as GitHub patches do.
 */
export function parseDiff(patch: string, file = ""): DiffHunk[] {
  if (patch.trim().length === 0) {
    return [];
  }

  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(patch);
  } catch {
    // A malformed patch cannot be reviewed. The caller keeps the file as is.
    return [];
  }

  const hunks: DiffHunk[] = [];

  for (const parsedFile of parsed) {
    const filePath = parsedFile.to ?? parsedFile.from ?? file;

    for (const chunk of parsedFile.chunks) {
      const lines: DiffLine[] = chunk.changes.map((change) => {
        if (change.type === "add") {
          return {
            file: filePath,
            type: "added",
            content: lineContent(change.content),
            newLine: change.ln,
            commentable: true
          };
        }

        if (change.type === "del") {
          return {
            file: filePath,
            type: "removed",
            content: lineContent(change.content),
            oldLine: change.ln,
            commentable: false
          };
        }

        return {
          file: filePath,
          type: "context",
          content: lineContent(change.content),
          oldLine: change.ln1,
          newLine: change.ln2,
          commentable: false
        };
      });

      hunks.push(
        DiffHunkSchema.parse({
          file: filePath,
          oldStart: startLine(chunk.oldStart),
          oldLines: chunk.oldLines,
          newStart: startLine(chunk.newStart),
          newLines: chunk.newLines,
          header: chunk.content,
          lines
        })
      );
    }
  }

  return hunks;
}
