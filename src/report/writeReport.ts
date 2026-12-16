import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { PublishedComment } from "../schemas/comments.js";
import type { ValidatedFinding } from "../schemas/findings.js";
import type { PullRequestContext } from "../schemas/git.js";
import {
  ReviewReportSchema,
  type ReviewReport,
  type ReviewStats,
  type ReviewSummary,
  type SkippedFile
} from "../schemas/reports.js";
import { PROMPT_VERSION } from "../skills/prompts/base.js";
import { TOOL_VERSION } from "../version.js";

export const DEFAULT_REPORT_PATH = "openreviewbot-report.json";

export interface BuildReportInput {
  pr: PullRequestContext;
  model: string;
  summary: ReviewSummary;
  stats: ReviewStats;
  skippedFiles?: SkippedFile[];
  findings?: ValidatedFinding[];
  publishedComments?: PublishedComment[];
  errors?: string[];
  version?: string;
  promptVersion?: string;
  createdAt?: string;
}

/** Build a validated review report from pipeline results (Data Contracts 11.4). */
export function buildReport(input: BuildReportInput): ReviewReport {
  const report = {
    tool: "OpenReviewBot" as const,
    version: input.version ?? TOOL_VERSION,
    prompt_version: input.promptVersion ?? PROMPT_VERSION,
    provider: input.pr.provider,
    repository: `${input.pr.owner}/${input.pr.repo}`,
    pull_request: input.pr.number,
    pr_title: input.pr.title,
    head_sha: input.pr.headSha,
    model: input.model,
    risk_level: input.summary.risk_level,
    summary: input.summary,
    stats: input.stats,
    skipped_files: input.skippedFiles ?? [],
    findings: input.findings ?? [],
    published_comments: input.publishedComments ?? [],
    errors: input.errors ?? [],
    created_at: input.createdAt ?? new Date().toISOString()
  };

  return ReviewReportSchema.parse(report);
}

/** Write a JSON report to disk and create parent directories when needed. */
export async function writeReport(path: string, report: ReviewReport): Promise<void> {
  const validated = ReviewReportSchema.parse(report);
  const directory = dirname(path);
  if (directory.length > 0 && directory !== ".") {
    await mkdir(directory, { recursive: true });
  }
  await writeFile(path, `${JSON.stringify(validated, null, 2)}\n`, "utf8");
}
