import { z } from "zod";

// Error Stage
export const ErrorStageSchema = z.enum([
  "runtime",
  "config",
  "git_provider",
  "diff",
  "context",
  "llm",
  "skill",
  "validation",
  "publishing",
  "report"
]);
export type ErrorStage = z.infer<typeof ErrorStageSchema>;

// Structured internal error. The final report stores plain strings.
export const OpenReviewBotErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
  stage: ErrorStageSchema,
  recoverable: z.boolean().default(true),
  details: z.record(z.unknown()).optional()
});
export type OpenReviewBotError = z.infer<typeof OpenReviewBotErrorSchema>;
