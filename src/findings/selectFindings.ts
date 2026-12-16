import type { ValidatedFinding } from "../schemas/findings.js";

/** Take up to maxComments publishable findings from a ranked list. */
export function selectFindings(
  ranked: ValidatedFinding[],
  maxComments: number
): ValidatedFinding[] {
  const limit = Math.max(0, Math.floor(maxComments));
  return ranked.filter((finding) => finding.publishable).slice(0, limit);
}
