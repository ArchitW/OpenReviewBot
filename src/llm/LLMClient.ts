import type { NormalizedLLMResponse, LLMRequest } from "../schemas/llm.js";

/**
 * A normalized chat client for the review pipeline.
 * The MVP implementation targets OpenAI-compatible endpoints.
 */
export interface LLMClient {
  chat(request: LLMRequest): Promise<NormalizedLLMResponse>;
}
