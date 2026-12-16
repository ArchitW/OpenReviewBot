import type { CommentableLine } from "../schemas/diff.js";
import {
  FindingSchema,
  type Finding,
  type ValidatedFinding
} from "../schemas/findings.js";
import type { ReviewableFile } from "../schemas/git.js";
import { findingFingerprint } from "./fingerprint.js";

export interface ValidationContext {
  changedFiles: ReviewableFile[];
  commentableLines: CommentableLine[];
  minConfidence: number;
}

function generatedId(index: number): string {
  return `orb_${String(index + 1).padStart(3, "0")}`;
}

function schemaErrors(value: unknown): string[] {
  const parsed = FindingSchema.safeParse(value);
  if (parsed.success) {
    return [];
  }
  return parsed.error.errors.map((issue) => {
    const field = issue.path.length > 0 ? issue.path.join(".") : "finding";
    return `${field}: ${issue.message}`;
  });
}

/**
 * Validate findings against the schema, changed files, commentable lines,
 * confidence threshold, and duplicate fingerprints.
 */
export function validateFindings(
  findings: Finding[],
  context: ValidationContext
): ValidatedFinding[] {
  const seenFingerprints = new Set<string>();
  const changedFileMap = new Map(context.changedFiles.map((file) => [file.path, file]));
  const commentableSet = new Set(
    context.commentableLines.map((line) => `${line.file}:${line.line}`)
  );
  const commentableContent = new Map(
    context.commentableLines.map((line) => [`${line.file}:${line.line}`, line.content])
  );

  return findings.map((finding, index) => {
    const errors = schemaErrors(finding);
    const file = typeof finding.file === "string" ? finding.file : "";
    const line = typeof finding.line === "number" ? finding.line : 0;
    const category = finding.category;
    const confidence = typeof finding.confidence === "number" ? finding.confidence : 0;

    const changedFile = changedFileMap.get(file);
    if (changedFile === undefined) {
      errors.push(`Finding file is not a changed file: ${file}`);
    } else if (!changedFile.reviewable) {
      errors.push(`Finding file is not reviewable: ${file}`);
    }

    if (!commentableSet.has(`${file}:${line}`)) {
      errors.push(`Finding line ${line} is not a commentable changed line in ${file}`);
    }

    if (confidence < context.minConfidence) {
      errors.push(
        `Finding confidence ${confidence} is below the minimum ${context.minConfidence}`
      );
    }

    const fingerprint = findingFingerprint({
      ...finding,
      file,
      line: line > 0 ? line : 1
    });
    if (seenFingerprints.has(fingerprint)) {
      errors.push(`Duplicate finding fingerprint: ${fingerprint}`);
    } else {
      seenFingerprints.add(fingerprint);
    }

    const lineContent = commentableContent.get(`${file}:${line}`);
    if (
      lineContent !== undefined &&
      /\[REDACTED_[A-Z_]+\]/.test(lineContent) &&
      category !== "security"
    ) {
      errors.push("Finding references a redacted secret outside the security category");
    }

    const valid = errors.length === 0;
    const publishable = valid && confidence >= context.minConfidence;

    return {
      ...finding,
      file,
      line,
      id: finding.id ?? generatedId(index),
      valid,
      validationErrors: errors,
      publishable
    };
  });
}

export { findingFingerprint, normalizeTitle } from "./fingerprint.js";
