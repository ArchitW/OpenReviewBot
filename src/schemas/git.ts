import { z } from "zod";

// File Status
export const FileStatusSchema = z.enum([
  "added",
  "modified",
  "removed",
  "renamed",
  "copied",
  "changed",
  "unchanged"
]);
export type FileStatus = z.infer<typeof FileStatusSchema>;

// Pull Request Context
export const PullRequestContextSchema = z.object({
  provider: z.enum(["github"]),
  owner: z.string(),
  repo: z.string(),
  number: z.number().int().positive(),
  title: z.string(),
  body: z.string().nullable().default(""),
  baseSha: z.string(),
  headSha: z.string(),
  author: z.string(),
  url: z.string().url().optional()
});
export type PullRequestContext = z.infer<typeof PullRequestContextSchema>;

// Changed File
export const ChangedFileSchema = z.object({
  path: z.string(),
  previousPath: z.string().optional(),
  status: FileStatusSchema,
  additions: z.number().int().min(0),
  deletions: z.number().int().min(0),
  changes: z.number().int().min(0),
  patch: z.string().optional(),
  rawUrl: z.string().url().optional(),
  blobUrl: z.string().url().optional()
});
export type ChangedFile = z.infer<typeof ChangedFileSchema>;

// Reviewable File
export const ReviewableFileSchema = ChangedFileSchema.extend({
  reviewable: z.boolean(),
  skipReason: z.string().optional(),
  language: z.string().optional(),
  isGenerated: z.boolean().default(false),
  isBinary: z.boolean().default(false)
});
export type ReviewableFile = z.infer<typeof ReviewableFileSchema>;
