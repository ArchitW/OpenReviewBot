import { z } from "zod";
import { SeveritySchema } from "./config.js";
import { ValidatedFindingSchema } from "./findings.js";
import { PublishedCommentSchema } from "./comments.js";

// Review Stats
export const ReviewStatsSchema = z.object({
  files_changed: z.number().int().min(0),
  files_reviewed: z.number().int().min(0),
  files_skipped: z.number().int().min(0),
  diff_chars: z.number().int().min(0),
  findings_total: z.number().int().min(0),
  findings_valid: z.number().int().min(0),
  findings_published: z.number().int().min(0)
});
export type ReviewStats = z.infer<typeof ReviewStatsSchema>;

// Skipped File
export const SkippedFileSchema = z.object({
  path: z.string(),
  reason: z.string()
});
export type SkippedFile = z.infer<typeof SkippedFileSchema>;

// Review Summary
export const ReviewSummarySchema = z.object({
  risk_level: SeveritySchema,
  text: z.string(),
  changed_areas: z.array(z.string()).default([]),
  review_focus: z.array(z.string()).default([]),
  test_observations: z.array(z.string()).default([])
});
export type ReviewSummary = z.infer<typeof ReviewSummarySchema>;

// Review Report
export const ReviewReportSchema = z.object({
  tool: z.literal("OpenReviewBot"),
  version: z.string(),
  prompt_version: z.string().optional(),
  provider: z.enum(["github"]),
  repository: z.string(),
  pull_request: z.number().int().positive(),
  pr_title: z.string(),
  head_sha: z.string(),
  model: z.string(),
  risk_level: SeveritySchema,
  summary: ReviewSummarySchema,
  stats: ReviewStatsSchema,
  skipped_files: z.array(SkippedFileSchema).default([]),
  findings: z.array(ValidatedFindingSchema).default([]),
  published_comments: z.array(PublishedCommentSchema).default([]),
  errors: z.array(z.string()).default([]),
  created_at: z.string()
});
export type ReviewReport = z.infer<typeof ReviewReportSchema>;
