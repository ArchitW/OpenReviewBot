import { z } from "zod";

// LLM Role
export const LLMRoleSchema = z.enum(["system", "user", "assistant"]);
export type LLMRole = z.infer<typeof LLMRoleSchema>;

// LLM Message
export const LLMMessageSchema = z.object({
  role: LLMRoleSchema,
  content: z.string()
});
export type LLMMessage = z.infer<typeof LLMMessageSchema>;

// LLM Request
export const LLMRequestSchema = z.object({
  model: z.string(),
  temperature: z.number().min(0).max(2),
  max_tokens: z.number().int().positive(),
  messages: z.array(LLMMessageSchema),
  response_format: z
    .object({
      type: z.enum(["json_object"])
    })
    .optional()
});
export type LLMRequest = z.infer<typeof LLMRequestSchema>;

// LLM Usage
export const LLMUsageSchema = z.object({
  prompt_tokens: z.number().int().min(0).optional(),
  completion_tokens: z.number().int().min(0).optional(),
  total_tokens: z.number().int().min(0).optional()
});
export type LLMUsage = z.infer<typeof LLMUsageSchema>;

// Normalized LLM Response
// All provider responses are normalized into this shape.
export const NormalizedLLMResponseSchema = z.object({
  content: z.string(),
  model: z.string().optional(),
  usage: LLMUsageSchema.optional(),
  raw: z.unknown().optional()
});
export type NormalizedLLMResponse = z.infer<typeof NormalizedLLMResponseSchema>;
