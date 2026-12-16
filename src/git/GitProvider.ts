import type { InlineComment, PublishedComment, SummaryComment } from "../schemas/comments.js";
import type { ChangedFile, PullRequestContext } from "../schemas/git.js";
import type { CheckStatusUpdate } from "./types.js";

/**
 * The git host operations that the review pipeline needs.
 * The MVP implements GitHub only. A second host can implement this interface
 * without changes in the pipeline.
 */
export interface GitProvider {
  /** Read the pull request facts: title, body, author, SHAs, and URL. */
  getPullRequestContext(): Promise<PullRequestContext>;

  /** Read the changed files with their patches. */
  getChangedFiles(prNumber: number): Promise<ChangedFile[]>;

  /** Create the summary comment, or update the existing one when updateExisting is not false. */
  postSummaryComment(
    comment: SummaryComment,
    options?: { updateExisting?: boolean }
  ): Promise<PublishedComment>;

  /** Post one review comment per finding. */
  postInlineComments(comments: InlineComment[]): Promise<PublishedComment[]>;

  /** Create or update the check run for the pull request. */
  setCheckStatus(update: CheckStatusUpdate): Promise<void>;
}
