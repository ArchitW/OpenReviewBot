import type { Severity } from "../schemas/config.js";
import type { ValidatedFinding } from "../schemas/findings.js";
import type { ReviewReport } from "../schemas/reports.js";

export const EXIT_SUCCESS = 0;
export const EXIT_ERROR = 1;
export const EXIT_BLOCKING_FINDINGS = 2;

export interface JobStatusOptions {
  /** Dry runs never fail because of findings. */
  dryRun?: boolean;
  /** True when the review could not complete an LLM call. */
  hasLlmError?: boolean;
  /** When true, an LLM error fails the job with exit code 1. */
  strict?: boolean;
  log?: (message: string) => void;
}

/** Return publishable findings whose severity is listed in fail_on. */
export function findBlockingFindings(
  report: ReviewReport,
  failOnConfig: Severity[]
): ValidatedFinding[] {
  const failOn = new Set(failOnConfig);
  return report.findings.filter(
    (finding) => finding.publishable && failOn.has(finding.severity)
  );
}

/** Return true when the job must fail because of blocking findings. */
export function shouldFail(
  report: ReviewReport,
  failOnConfig: Severity[],
  options: Pick<JobStatusOptions, "dryRun"> = {}
): boolean {
  if (options.dryRun === true) {
    return false;
  }
  return findBlockingFindings(report, failOnConfig).length > 0;
}

/**
 * Determine the final process exit code:
 * - 2 when a publishable finding matches review.fail_on
 * - 1 when an LLM error occurred and config.strict is true
 * - 0 otherwise
 */
export function determineExitCode(
  report: ReviewReport,
  failOnConfig: Severity[],
  options: JobStatusOptions = {}
): number {
  const log = options.log ?? ((message: string) => console.warn(message));
  const blocking = findBlockingFindings(report, failOnConfig);

  if (!options.dryRun && blocking.length > 0) {
    const details = blocking
      .map(
        (finding) =>
          `${finding.id} ${finding.severity}/${finding.category} ${finding.file}:${finding.line} "${finding.title}"`
      )
      .join("; ");
    log(`OpenReviewBot job failure: ${blocking.length} blocking finding(s): ${details}`);
    return EXIT_BLOCKING_FINDINGS;
  }

  if (options.dryRun === true && blocking.length > 0) {
    log(
      `Dry run: ${blocking.length} blocking finding(s) found, but dry-run mode does not fail the job.`
    );
  }

  if (options.hasLlmError === true && options.strict === true) {
    log("OpenReviewBot strict mode: the LLM review failed, so the job fails with exit code 1.");
    return EXIT_ERROR;
  }

  log("OpenReviewBot job passed: no blocking findings matched review.fail_on.");
  return EXIT_SUCCESS;
}
