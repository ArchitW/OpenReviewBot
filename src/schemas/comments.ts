import { z } from "zod";

// Inline Comment
export const InlineCommentSchema = z.object({
  file: z.string(),
  line: z.number().int().positive(),
  body: z.string(),
  side: z.enum(["RIGHT", "LEFT"]).default("RIGHT"),
  findingId: z.string().optional()
});
export type InlineComment = z.infer<typeof InlineCommentSchema>;

// Summary Comment
export const SummaryCommentSchema = z.object({
  marker: z.string().default("<!-- openreviewbot-summary -->"),
  body: z.string()
});
export type SummaryComment = z.infer<typeof SummaryCommentSchema>;

// Published Comment
export const PublishedCommentSchema = z.object({
  id: z.number().or(z.string()),
  type: z.enum(["summary", "inline"]),
  file: z.string().optional(),
  line: z.number().int().positive().optional(),
  url: z.string().url().optional(),
  findingId: z.string().optional()
});
export type PublishedComment = z.infer<typeof PublishedCommentSchema>;
