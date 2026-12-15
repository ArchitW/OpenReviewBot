import {
  ReviewableFileSchema,
  type ChangedFile,
  type ReviewableFile
} from "../schemas/git.js";

const REMOVED_REASON = "The file was removed in this pull request.";
const NO_PATCH_REASON =
  "GitHub did not return a patch for this file. It may be binary, too large, or have no text change.";

/**
 * Turn changed files into reviewable files.
 *
 * A file without a patch cannot be reviewed in diff mode, so it is marked as
 * not reviewable with a reason. Path rules and generated-file checks are added
 * by the path filter (T-010).
 */
export function buildReviewableFiles(files: ChangedFile[]): ReviewableFile[] {
  return files.map((file) => {
    if (file.status === "removed") {
      return ReviewableFileSchema.parse({
        ...file,
        reviewable: false,
        skipReason: REMOVED_REASON
      });
    }

    if (file.patch === undefined || file.patch.trim().length === 0) {
      return ReviewableFileSchema.parse({
        ...file,
        reviewable: false,
        skipReason: NO_PATCH_REASON
      });
    }

    return ReviewableFileSchema.parse({ ...file, reviewable: true });
  });
}
