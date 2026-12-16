import { describe, expect, it, vi } from "vitest";
import type { LLMConfig } from "../schemas/config.js";
import type { LLMRequest } from "../schemas/llm.js";
import { LLMClientError } from "./errors.js";
import { OpenAICompatibleClient } from "./OpenAICompatibleClient.js";

function config(overrides: Partial<LLMConfig> = {}): LLMConfig {
  return {
    provider: "openai-compatible",
    base_url: "https://llm.example.com/v1",
    model: "test-model",
    api_key_env: "LLM_API_KEY",
    temperature: 0.1,
    max_tokens: 1024,
    timeout_seconds: 30,
    retries: 1,
    response_format_json: true,
    ...overrides
  };
}

function request(overrides: Partial<LLMRequest> = {}): LLMRequest {
  return {
    model: "test-model",
    temperature: 0.1,
    max_tokens: 1024,
    messages: [{ role: "user", content: "Review this diff" }],
    response_format: { type: "json_object" },
    ...overrides
  };
}

function okResponse(content = '{"summary":{"risk_level":"low","text":"ok"},"findings":[]}'): Response {
  return new Response(
    JSON.stringify({
      id: "chatcmpl-1",
      object: "chat.completion",
      model: "test-model",
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  );
}

function errorResponse(status: number, message: string, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ error: { message } }), {
    status,
    headers: { "content-type": "application/json", ...headers }
  });
}

function bodyOf(fetchMock: ReturnType<typeof vi.fn<typeof fetch>>, index: number): Record<string, unknown> {
  const init = fetchMock.mock.calls[index]?.[1];
  const raw = init?.body;
  return JSON.parse(typeof raw === "string" ? raw : "null") as Record<string, unknown>;
}

function headersOf(fetchMock: ReturnType<typeof vi.fn<typeof fetch>>, index: number): Record<string, string> {
  const init = fetchMock.mock.calls[index]?.[1];
  return init?.headers as Record<string, string>;
}

describe("OpenAICompatibleClient", () => {
  it("sends a chat completion request and normalizes the response", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    fetchMock.mockResolvedValue(okResponse());
    const client = new OpenAICompatibleClient({
      config: config(),
      apiKey: "test-api-key",
      fetch: fetchMock
    });

    const response = await client.chat(request());

    expect(response.content).toContain('"risk_level"');
    expect(response.model).toBe("test-model");
    expect(response.usage).toEqual({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://llm.example.com/v1/chat/completions");
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe("POST");
    expect(headersOf(fetchMock, 0)["Authorization"]).toBe("Bearer test-api-key");
    const body = bodyOf(fetchMock, 0);
    expect(body["model"]).toBe("test-model");
    expect(body["temperature"]).toBe(0.1);
    expect(body["max_tokens"]).toBe(1024);
    expect(body["messages"]).toEqual([{ role: "user", content: "Review this diff" }]);
    expect(body["response_format"]).toEqual({ type: "json_object" });
  });

  it("omits response_format when response_format_json is false", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    fetchMock.mockResolvedValue(okResponse());
    const client = new OpenAICompatibleClient({
      config: config({ response_format_json: false }),
      fetch: fetchMock
    });

    await client.chat(request());

    expect(bodyOf(fetchMock, 0)["response_format"]).toBeUndefined();
  });

  it("retries without response_format when the endpoint rejects it", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    fetchMock
      .mockResolvedValueOnce(errorResponse(400, "response_format is not supported"))
      .mockResolvedValueOnce(okResponse());
    const client = new OpenAICompatibleClient({
      config: config(),
      fetch: fetchMock,
      sleep: () => Promise.resolve()
    });

    const response = await client.chat(request());

    expect(response.content).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(bodyOf(fetchMock, 1)["response_format"]).toBeUndefined();
  });

  it("retries on a server error and then succeeds", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    fetchMock
      .mockResolvedValueOnce(errorResponse(500, "upstream crash"))
      .mockResolvedValueOnce(okResponse());
    const sleep = vi.fn<(ms: number) => Promise<void>>(() => Promise.resolve());
    const client = new OpenAICompatibleClient({
      config: config({ retries: 1 }),
      fetch: fetchMock,
      sleep
    });

    await client.chat(request());

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(250);
  });

  it("retries on a network error and raises a structured error after the last attempt", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    const client = new OpenAICompatibleClient({
      config: config({ retries: 1 }),
      fetch: fetchMock,
      sleep: () => Promise.resolve()
    });

    await expect(client.chat(request())).rejects.toMatchObject({
      detail: { code: "LLM_NETWORK_ERROR", stage: "llm", recoverable: true }
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("honors Retry-After on 429", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    fetchMock
      .mockResolvedValueOnce(errorResponse(429, "slow down", { "Retry-After": "2" }))
      .mockResolvedValueOnce(okResponse());
    const sleep = vi.fn<(ms: number) => Promise<void>>(() => Promise.resolve());
    const client = new OpenAICompatibleClient({
      config: config({ retries: 1 }),
      fetch: fetchMock,
      sleep
    });

    await client.chat(request());

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(2000);
  });

  it("throws on a non-retryable HTTP error", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    fetchMock.mockImplementation(() => Promise.resolve(errorResponse(401, "bad api key")));
    const client = new OpenAICompatibleClient({
      config: config(),
      fetch: fetchMock,
      sleep: () => Promise.resolve()
    });

    await expect(client.chat(request())).rejects.toBeInstanceOf(LLMClientError);
    await expect(client.chat(request())).rejects.toMatchObject({
      detail: { code: "LLM_HTTP_ERROR", stage: "llm", recoverable: false }
    });
  });

  it("handles a timeout error", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    fetchMock.mockImplementation(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const error = new Error("aborted");
            error.name = "AbortError";
            reject(error);
          });
        })
    );
    const client = new OpenAICompatibleClient({
      config: config({ retries: 0, timeout_seconds: 0.01 }),
      fetch: fetchMock
    });

    await expect(client.chat(request())).rejects.toMatchObject({
      detail: { code: "LLM_TIMEOUT", stage: "llm", recoverable: true }
    });
  });

  it("rejects a response without choices content", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ choices: [] }), { status: 200 })
    );
    const client = new OpenAICompatibleClient({
      config: config(),
      fetch: fetchMock
    });

    await expect(client.chat(request())).rejects.toMatchObject({
      detail: { code: "LLM_INVALID_RESPONSE", stage: "llm" }
    });
  });

  it("uses the api key from the configured environment variable", async () => {
    process.env["OPENREVIEWBOT_TEST_KEY"] = "env-secret-key";
    try {
      const fetchMock = vi.fn<typeof fetch>();
      fetchMock.mockResolvedValue(okResponse());
      const client = new OpenAICompatibleClient({
        config: config({ api_key_env: "OPENREVIEWBOT_TEST_KEY" }),
        fetch: fetchMock
      });

      await client.chat(request());

      expect(headersOf(fetchMock, 0)["Authorization"]).toBe("Bearer env-secret-key");
    } finally {
      delete process.env["OPENREVIEWBOT_TEST_KEY"];
    }
  });

  it("strips a trailing slash from base_url", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    fetchMock.mockResolvedValue(okResponse());
    const client = new OpenAICompatibleClient({
      config: config({ base_url: "https://llm.example.com/v1/" }),
      fetch: fetchMock
    });

    await client.chat(request());

    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://llm.example.com/v1/chat/completions");
  });
});
