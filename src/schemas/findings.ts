import { z } from "zod";
import { ReviewCategorySchema, SeveritySchema } from "./config.js";
import { SkillNameSchema } from "./skills.js";

// These enums are defined in config.ts. They are re-exported here so finding
// consumers can import the whole finding contract from one module.
export { ReviewCategorySchema, SeveritySchema };
export type { ReviewCategory, Severity } from "./config.js";

// Finding
// `sourceSkill` uses z.lazy because skills.ts and this module reference each other.
export const FindingSchema = z.object({
  id: z.string().optional(),
  file: z.string(),
  line: z.number().int().positive(),
  severity: SeveritySchema,
  category: ReviewCategorySchema,
  title: z.string().min(1),
  message: z.string().min(1),
  suggestion: z.string().optional(),
  confidence: z.number().min(0).max(1),
  sourceSkill: z.lazy(() => SkillNameSchema).optional()
});
export type Finding = z.infer<typeof FindingSchema>;

// Validated Finding
export const ValidatedFindingSchema = FindingSchema.extend({
  id: z.string(),
  valid: z.boolean(),
  validationErrors: z.array(z.string()).default([]),
  publishable: z.boolean().default(false)
});
export type ValidatedFinding = z.infer<typeof ValidatedFindingSchema>;

// Finding Fingerprint
// Fingerprint string: `${file}:${line}:${category}:${normalizedTitle}`
export const FindingFingerprintSchema = z.object({
  file: z.string(),
  line: z.number().int().positive(),
  category: ReviewCategorySchema,
  normalizedTitle: z.string()
});
export type FindingFingerprint = z.infer<typeof FindingFingerprintSchema>;
