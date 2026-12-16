import type { Finding } from "../schemas/findings.js";

export function normalizeTitle(title: string): string {
  return title.trim().toLowerCase().replace(/\s+/g, " ");
}

/** Build the deduplication fingerprint: file:line:category:normalizedTitle. */
export function findingFingerprint(finding: Finding): string {
  return `${finding.file}:${finding.line}:${finding.category}:${normalizeTitle(finding.title)}`;
}
