import type { ReviewCategory, Severity } from "../schemas/config.js";
import type { ValidatedFinding } from "../schemas/findings.js";

const SEVERITY_ORDER: Record<Severity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3
};

const CATEGORY_ORDER: Record<ReviewCategory, number> = {
  security: 0,
  bug: 1,
  test: 2,
  performance: 3,
  quality: 4,
  docs: 5
};

function compareText(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

/** Rank publishable findings by severity, category, confidence, file, and line. */
export function rankFindings(findings: ValidatedFinding[]): ValidatedFinding[] {
  return findings
    .filter((finding) => finding.publishable)
    .sort((left, right) => {
      const severity = SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity];
      if (severity !== 0) {
        return severity;
      }
      const category = CATEGORY_ORDER[left.category] - CATEGORY_ORDER[right.category];
      if (category !== 0) {
        return category;
      }
      const confidence = right.confidence - left.confidence;
      if (confidence !== 0) {
        return confidence;
      }
      const file = compareText(left.file, right.file);
      if (file !== 0) {
        return file;
      }
      return left.line - right.line;
    });
}
