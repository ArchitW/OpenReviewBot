export type {
  ChangedFile,
  FileStatus,
  PullRequestContext,
  ReviewableFile
} from "../schemas/git.js";
export type { CommentableLine, DiffHunk, DiffLine } from "../schemas/diff.js";
export type { InlineComment, PublishedComment, SummaryComment } from "../schemas/comments.js";
export type { OpenReviewBotError, ErrorStage } from "../schemas/errors.js";

/** A GitHub check run state. */
export type CheckStatus = "queued" | "in_progress" | "completed";

/** The result of a completed check run. */
export type CheckConclusion =
  | "success"
  | "failure"
  | "neutral"
  | "cancelled"
  | "skipped"
  | "timed_out"
  | "action_required";

/** What a provider sends to set a check run. */
export interface CheckStatusUpdate {
  status: CheckStatus;
  conclusion?: CheckConclusion;
  title: string;
  summary: string;
}
