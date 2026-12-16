import { describe, expect, it, vi } from "vitest";
import type { LLMClient } from "../../llm/LLMClient.js";
import type { LLMRequest } from "../../schemas/llm.js";
import type { NormalizedLLMResponse } from "../../schemas/llm.js";
import {
  buildRepairPrompt,
  extractJsonObject,
  fallbackReviewResult,
  parseOrRepairReviewResponse
} from "./jsonRepair.js";

const VALID = JSON.stringify({
  summary: {
    risk_level: "high",
    text: "Adds password reset.",
    changed_areas: ["auth"],
    review_focus: ["token expiry"],
    test_observations: ["expiry tests missing"]
  },
  findings: [
    {
      file: "src/auth/reset.ts",
      line: 42,
      severity: "high",
      category: "security",
      title: "Token expiry is not checked",
      message: "The expiry is not validated.",
      suggestion: "Check expiry before reset.",
      confidence: 0.9
    }
  ]
});

function response(content: string): NormalizedLLMResponse {
  return { content, model: "test-model" };
}

function mockLLM(content: string): LLMClient & { chat: ReturnType<typeof vi.fn> } {
  const chat = vi.fn<(request: LLMRequest) => Promise<NormalizedLLMResponse>>(() =>
    Promise.resolve(response(content))
  );
  return {
    chat,
    defaults: { model: "test-model", temperature: 0.1, max_tokens: 1024 }
  };
}

describe("extractJsonObject", () => {
  it("returns plain JSON text", () => {
    expect(extractJsonObject('{"a": 1}')).toBe('{"a": 1}');
  });

  it("strips markdown fences", () => {
    expect(extractJsonObject('```json\n{"a": 1}\n```')).toBe('{"a": 1}');
    expect(extractJsonObject('```\n{"a": 1}\n```')).toBe('{"a": 1}');
  });

  it("extracts an object surrounded by prose", () => {
    expect(extractJsonObject('Here is the review:\n```json\n{"a": {"b": 2}}\n```\nDone.')).toBe(
      '{"a": {"b": 2}}'
    );
  });

  it("returns null when there is no object", () => {
    expect(extractJsonObject("no json here")).toBeNull();
    expect(extractJsonObject("} {")).toBeNull();
    expect(extractJsonObject("")).toBeNull();
  });
});

describe("buildRepairPrompt", () => {
  it("contains the repair system prompt, schema, and raw response", () => {
    const prompt = buildRepairPrompt("{broken json");

    expect(prompt.system).toContain("JSON repair assistant");
    expect(prompt.user).toContain('"risk_level": "low|medium|high|critical"');
    expect(prompt.user).toContain("Invalid response:\n{broken json");
  });
});

describe("parseOrRepairReviewResponse", () => {
  it("parses valid JSON directly", async () => {
    const llm = mockLLM(VALID);
    const result = await parseOrRepairReviewResponse(VALID, llm);

    expect(result.summary.risk_level).toBe("high");
    expect(result.findings).toHaveLength(1);
    expect(llm.chat).not.toHaveBeenCalled();
  });

  it("parses JSON inside a markdown fence without a repair call", async () => {
    const llm = mockLLM(VALID);
    const result = await parseOrRepairReviewResponse(`Here:\n\`\`\`json\n${VALID}\n\`\`\``, llm);

    expect(result.findings).toHaveLength(1);
    expect(llm.chat).not.toHaveBeenCalled();
  });

  it("defaults missing finding arrays and summary lists", async () => {
    const llm = mockLLM("{}");
    const minimal = JSON.stringify({
      summary: { risk_level: "low", text: "No issues." }
    });
    const result = await parseOrRepairReviewResponse(minimal, llm);

    expect(result.findings).toEqual([]);
    expect(result.summary.changed_areas).toEqual([]);
  });

  it("repairs malformed JSON with one repair prompt", async () => {
    const llm = mockLLM(VALID);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const result = await parseOrRepairReviewResponse("{not valid", llm);

    expect(result.findings).toHaveLength(1);
    expect(llm.chat).toHaveBeenCalledTimes(1);
    const request = llm.chat.mock.calls[0]?.[0] as LLMRequest;
    expect(request.messages[0]?.content).toContain("JSON repair assistant");
    expect(request.messages[1]?.content).toContain("{not valid");
    expect(request.model).toBe("test-model");
    vi.restoreAllMocks();
  });

  it("returns the fallback when repair still fails", async () => {
    const llm = mockLLM("still not json");
    const logError = vi.fn();
    const result = await parseOrRepairReviewResponse("{bad", llm, { logError });

    expect(result).toEqual(fallbackReviewResult());
    expect(result.findings).toEqual([]);
    expect(result.summary.text).toContain("could not parse");
    expect(llm.chat).toHaveBeenCalledTimes(1);
    expect(logError).toHaveBeenCalled();
  });

  it("supports multiple repair attempts", async () => {
    const llm = mockLLM("still bad");
    const logError = vi.fn();
    const result = await parseOrRepairReviewResponse("{bad", llm, {
      maxRepairAttempts: 2,
      logError
    });

    expect(result).toEqual(fallbackReviewResult());
    expect(llm.chat).toHaveBeenCalledTimes(2);
  });

  it("returns the fallback when the repair call throws", async () => {
    const chat = vi.fn<(request: LLMRequest) => Promise<NormalizedLLMResponse>>(() =>
      Promise.reject(new Error("network down"))
    );
    const llm: LLMClient = { chat };
    const logError = vi.fn();
    const result = await parseOrRepairReviewResponse("{bad", llm, { logError });

    expect(result).toEqual(fallbackReviewResult());
    expect(logError).toHaveBeenCalled();
  });

  it("repairs a response with valid JSON but the wrong schema", async () => {
    const llm = mockLLM(VALID);
    const result = await parseOrRepairReviewResponse('{"findings": "not an array"}', llm, {
      logError: () => undefined
    });

    expect(result.findings).toHaveLength(1);
    expect(llm.chat).toHaveBeenCalledTimes(1);
  });
});
