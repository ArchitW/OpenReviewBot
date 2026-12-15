import { z } from "zod";

// Diff Line Type
export const DiffLineTypeSchema = z.enum(["added", "removed", "context"]);
export type DiffLineType = z.infer<typeof DiffLineTypeSchema>;

// Diff Line
export const DiffLineSchema = z.object({
  file: z.string(),
  type: DiffLineTypeSchema,
  content: z.string(),
  oldLine: z.number().int().positive().optional(),
  newLine: z.number().int().positive().optional(),
  commentable: z.boolean().default(false)
});
export type DiffLine = z.infer<typeof DiffLineSchema>;

// Diff Hunk
export const DiffHunkSchema = z.object({
  file: z.string(),
  oldStart: z.number().int().positive(),
  oldLines: z.number().int().min(0),
  newStart: z.number().int().positive(),
  newLines: z.number().int().min(0),
  header: z.string(),
  lines: z.array(DiffLineSchema)
});
export type DiffHunk = z.infer<typeof DiffHunkSchema>;

// Commentable Line
// Only added or modified RIGHT side lines are commentable in MVP.
export const CommentableLineSchema = z.object({
  file: z.string(),
  line: z.number().int().positive(),
  content: z.string()
});
export type CommentableLine = z.infer<typeof CommentableLineSchema>;
