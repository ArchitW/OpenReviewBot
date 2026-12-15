import { z } from "zod";
import { NormalizedLLMResponseSchema } from "./llm.js";
import { OpenReviewBotConfigSchema, SeveritySchema } from "./config.js";
import { CommentableLineSchema } from "./diff.js";
import { PullRequestContextSchema, ReviewableFileSchema } from "./git.js";
import { FindingSchema } from "./findings.js";

// Skill Name
export const SkillNameSchema = z.enum([
  "combined_review",
  "summary",
  "bug_risk",
  "security",
  "tests",
  "code_quality",
  "performance",
  "documentation"
]);
export type SkillName = z.infer<typeof SkillNameSchema>;

// Skill Input
export const SkillInputSchema = z.object({
  pr: PullRequestContextSchema,
  files: z.array(ReviewableFileSchema),
  commentableLines: z.array(CommentableLineSchema),
  config: OpenReviewBotConfigSchema,
  diffText: z.string()
});
export type SkillInput = z.infer<typeof SkillInputSchema>;

// Skill Result
// `findings` uses z.lazy because findings.ts and this module reference each other.
export const SkillResultSchema = z.object({
  skill: SkillNameSchema,
  summary: z
    .object({
      risk_level: SeveritySchema,
      text: z.string(),
      changed_areas: z.array(z.string()).default([]),
      review_focus: z.array(z.string()).default([]),
      test_observations: z.array(z.string()).default([])
    })
    .optional(),
  findings: z.array(z.lazy(() => FindingSchema)).default([]),
  rawResponse: NormalizedLLMResponseSchema.optional(),
  errors: z.array(z.string()).default([])
});
export type SkillResult = z.infer<typeof SkillResultSchema>;
