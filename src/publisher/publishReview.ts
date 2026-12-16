import type { GitProvider } from "../git/GitProvider.js";
import { GitHubProvider } from "../git/github/GitHubProvider.js";
import type { OpenReviewBotConfig } from "../schemas/config.js";
import type { SummaryComment } from "../schemas/comments.js";
import type { PublishedComment } from "../schemas/comments.js";
import type { ValidatedFinding } from "../schemas/findings.js";
import type { PullRequestContext } from "../schemas/git.js";
import type { SkippedFile } from "../schemas/reports.js";
import type { ReviewSummary } from "../schemas/reports.js";

export const SUMMARY_COMMENT_MARKER = "<!-- openreviewbot-summary -->";

export interface SummaryCommentInput {
  summary: ReviewSummary;
  model: string;
  filesReviewed: number;
  findings: ValidatedFinding[];
  skippedFiles?: SkippedFile[];
  failedFindings?: ValidatedFinding[];
}

type CommentConfigSource = Pick<OpenReviewBotConfig, "comments">;

function capitalize(value: string): string {
  return value.length === 0 ? value : `${value[0]?.toUpperCase() ?? ""}${value.slice(1)}`;
}

function bulletList(values: string[]): string {
  if (values.length === 0) {
    return "- None";
  }
  return values.map((value) => `- ${value}`).join("\n");
}

function findingsTable(input: SummaryCommentInput, includeConfidence: boolean): string {
  const rows = [
    ...input.findings,
    ...(input.failedFindings ?? []).map((finding) => ({ ...finding, title: `${finding.title} (not published)` }))
  ];

  if (rows.length === 0) {
    return "No high-confidence actionable findings were found in the reviewed diff.";
  }

  const header = includeConfidence
    ? "| Severity | Category | File | Line | Confidence | Title |\n|---|---|---|---:|---:|---|"
    : "| Severity | Category | File | Line | Title |\n|---|---|---|---:|---|";

  const lines = rows.map((finding) => {
    const base = `| ${capitalize(finding.severity)} | ${capitalize(finding.category)} | \`${finding.file}\` | ${finding.line} |`;
    return includeConfidence
      ? `${base} ${finding.confidence.toFixed(2)} | ${finding.title} |`
      : `${base} ${finding.title} |`;
  });

  return [header, ...lines].join("\n");
}

/** Format the summary comment body (Prompt Contracts 24). */
export function formatSummaryComment(
  input: SummaryCommentInput,
  config: CommentConfigSource
): SummaryComment {
  const includeModel = config.comments.include_model_name;
  const includeConfidence = config.comments.include_confidence;
  const skipped = input.skippedFiles ?? [];

  const headerLines = [
    SUMMARY_COMMENT_MARKER,
    "",
    "## OpenReviewBot Review Summary",
    "",
    `**Risk level:** ${capitalize(input.summary.risk_level)}  `
  ];
  if (includeModel) {
    headerLines.push(`**Model:** ${input.model}  `);
  }
  headerLines.push(
    `**Files reviewed:** ${input.filesReviewed}  `,
    `**Findings:** ${input.findings.length + (input.failedFindings?.length ?? 0)}`
  );

  const skippedText =
    skipped.length === 0 ? "None" : skipped.map((file) => `- ${file.path}: ${file.reason}`).join("\n");

  const body = [
    ...headerLines,
    "",
    "### Summary",
    input.summary.text,
    "",
    "### Changed areas",
    bulletList(input.summary.changed_areas),
    "",
    "### Recommended reviewer focus",
    bulletList(input.summary.review_focus),
    "",
    "### Test observations",
    bulletList(input.summary.test_observations),
    "",
    "### Findings overview",
    findingsTable(input, includeConfidence),
    "",
    "### Skipped files",
    skippedText
  ].join("\n");

  return { marker: SUMMARY_COMMENT_MARKER, body };
}

function defaultProvider(pr: PullRequestContext): GitProvider {
  const token = process.env["GITHUB_TOKEN"];
  if (token === undefined || token.length === 0) {
    throw new Error("GITHUB_TOKEN is required to publish GitHub comments.");
  }
  return new GitHubProvider({
    token,
    owner: pr.owner,
    repo: pr.repo,
    prNumber: pr.number
  });
}

/**
 * Create or update the summary comment for a pull request.
 * A caller can supply a provider for tests or for a host adapter.
 */
export async function upsertSummaryComment(
  pr: PullRequestContext,
  input: SummaryCommentInput,
  config: CommentConfigSource,
  provider?: GitProvider
): Promise<PublishedComment> {
  const comment = formatSummaryComment(input, config);
  const git = provider ?? defaultProvider(pr);
  return git.postSummaryComment(comment, {
    updateExisting: config.comments.update_existing_summary
  });
}

export interface InlineCommentFailure {
  finding: ValidatedFinding;
  error: unknown;
}

export interface InlinePublishResult {
  published: PublishedComment[];
  failed: InlineCommentFailure[];
}

/** Format one inline review comment (Prompt Contracts 23). */
export function formatInlineComment(
  finding: ValidatedFinding,
  config: CommentConfigSource
): string {
  const lines = [
    `**OpenReviewBot finding — ${capitalize(finding.category)} / ${capitalize(finding.severity)}**`,
    "",
    finding.message
  ];

  if (finding.suggestion !== undefined && finding.suggestion.trim().length > 0) {
    lines.push("", `**Suggestion:** ${finding.suggestion}`);
  }

  if (config.comments.include_confidence) {
    lines.push("", `Confidence: ${finding.confidence.toFixed(2)}`);
  }

  return lines.join("\n");
}

/**
 * Publish inline review comments for publishable findings. Each finding is sent
 * separately so one API failure does not stop the remaining comments.
 */
export async function publishInlineComments(
  pr: PullRequestContext,
  findings: ValidatedFinding[],
  config: CommentConfigSource,
  provider?: GitProvider
): Promise<InlinePublishResult> {
  const publishable = findings.filter((finding) => finding.publishable);
  if (publishable.length === 0 || !config.comments.inline) {
    return { published: [], failed: [] };
  }

  const git = provider ?? defaultProvider(pr);
  const published: PublishedComment[] = [];
  const failed: InlineCommentFailure[] = [];

  for (const finding of publishable) {
    const comment = {
      file: finding.file,
      line: finding.line,
      body: formatInlineComment(finding, config),
      side: "RIGHT" as const,
      ...(finding.id === undefined ? {} : { findingId: finding.id })
    };

    try {
      const created = await git.postInlineComments([comment]);
      published.push(...created);
    } catch (error) {
      failed.push({ finding, error });
    }
  }

  return { published, failed };
}

/** Publish inline comments for publishable findings and return published records. */
export async function postInlineComments(
  pr: PullRequestContext,
  findings: ValidatedFinding[],
  config: CommentConfigSource,
  provider?: GitProvider
): Promise<PublishedComment[]> {
  const result = await publishInlineComments(pr, findings, config, provider);
  return result.published;
}
