import type { LLMConfig } from "../schemas/config.js";
import {
  LLMUsageSchema,
  NormalizedLLMResponseSchema,
  type LLMRequest,
  type NormalizedLLMResponse
} from "../schemas/llm.js";
import { LLMClientError, llmError } from "./errors.js";
import type { LLMClient } from "./LLMClient.js";

const BASE_RETRY_DELAY_MS = 250;
const UNSUPPORTED_FORMAT_STATUSES = new Set([400, 404, 422]);

export interface OpenAICompatibleClientOptions {
  config: LLMConfig;
  apiKey?: string;
  fetch?: typeof fetch;
  sleep?: (milliseconds: number) => Promise<void>;
  env?: Record<string, string | undefined>;
}

function defaultSleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readErrorMessage(text: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    if (isRecord(parsed)) {
      const error = parsed["error"];
      if (isRecord(error) && typeof error["message"] === "string") {
        return error["message"];
      }
      if (typeof parsed["message"] === "string") {
        return parsed["message"];
      }
    }
  } catch {
    // The endpoint did not return JSON. Fall back to the raw body.
  }
  return text.length > 0 ? text : undefined;
}

function retryDelayMs(headerValue: string | null, fallbackMs: number): number {
  if (headerValue === null) {
    return fallbackMs;
  }
  const trimmed = headerValue.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    return Math.max(0, Number(trimmed) * 1000);
  }
  const date = Date.parse(trimmed);
  if (!Number.isNaN(date)) {
    return Math.max(0, date - Date.now());
  }
  return fallbackMs;
}

function backoffMs(attempt: number): number {
  return BASE_RETRY_DELAY_MS * 2 ** attempt;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * OpenAI-compatible chat completions client.
 *
 * The client handles timeouts, exponential backoff, Retry-After, and endpoints
 * that reject the response_format field.
 */
export class OpenAICompatibleClient implements LLMClient {
  private readonly config: LLMConfig;
  private readonly apiKey: string | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (milliseconds: number) => Promise<void>;

  get defaults(): Pick<LLMRequest, "model" | "temperature" | "max_tokens"> {
    return {
      model: this.config.model,
      temperature: this.config.temperature,
      max_tokens: this.config.max_tokens
    };
  }

  constructor(options: OpenAICompatibleClientOptions) {
    this.config = options.config;
    const env = options.env ?? process.env;
    const envKey = env[options.config.api_key_env];
    this.apiKey =
      options.apiKey ?? (envKey !== undefined && envKey.length > 0 ? envKey : undefined);
    this.fetchImpl = options.fetch ?? fetch;
    this.sleep = options.sleep ?? defaultSleep;
  }

  private payload(request: LLMRequest, useResponseFormat: boolean): Record<string, unknown> {
    return {
      model: request.model,
      temperature: request.temperature,
      max_tokens: request.max_tokens,
      messages: request.messages,
      ...(useResponseFormat && request.response_format !== undefined
        ? { response_format: request.response_format }
        : {})
    };
  }

  private async attempt(
    request: LLMRequest,
    useResponseFormat: boolean,
    timeoutMs: number
  ): Promise<NormalizedLLMResponse | Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, timeoutMs);

    const headers: Record<string, string> = {
      "Content-Type": "application/json"
    };
    if (this.apiKey !== undefined) {
      headers["Authorization"] = `Bearer ${this.apiKey}`;
    }

    try {
      const response = await this.fetchImpl(`${this.config.base_url.replace(/\/+$/, "")}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify(this.payload(request, useResponseFormat)),
        signal: controller.signal
      });

      if (!response.ok) {
        return response;
      }

      return await this.normalize(response);
    } finally {
      clearTimeout(timer);
    }
  }

  private async normalize(response: Response): Promise<NormalizedLLMResponse> {
    let data: unknown;
    try {
      data = await response.json();
    } catch (error) {
      throw llmError("LLM_INVALID_RESPONSE", "The LLM response body is not valid JSON.", {
        recoverable: true,
        details: { cause: errorMessage(error) }
      });
    }

    if (!isRecord(data) || !Array.isArray(data["choices"])) {
      throw llmError("LLM_INVALID_RESPONSE", "The LLM response has no choices array.");
    }

    const choices = data["choices"] as unknown[];
    const first = choices[0];
    const message = isRecord(first) ? first["message"] : undefined;
    const content = isRecord(message) ? message["content"] : undefined;
    if (typeof content !== "string") {
      throw llmError("LLM_INVALID_RESPONSE", "The LLM response has no message content.");
    }

    const model = typeof data["model"] === "string" ? data["model"] : undefined;
    const parsedUsage = LLMUsageSchema.safeParse(data["usage"]);

    const parsed = NormalizedLLMResponseSchema.safeParse({
      content,
      ...(model === undefined ? {} : { model }),
      ...(parsedUsage.success ? { usage: parsedUsage.data } : {}),
      raw: data
    });

    if (!parsed.success) {
      throw llmError("LLM_INVALID_RESPONSE", "The LLM response does not match the contract.");
    }

    return parsed.data;
  }

  async chat(request: LLMRequest): Promise<NormalizedLLMResponse> {
    const maxRetries = Math.max(0, this.config.retries);
    const timeoutMs = this.config.timeout_seconds * 1000;
    let useResponseFormat = this.config.response_format_json && request.response_format !== undefined;
    let attempt = 0;

    while (true) {
      let result: NormalizedLLMResponse | Response;
      try {
        result = await this.attempt(request, useResponseFormat, timeoutMs);
      } catch (error) {
        if (error instanceof LLMClientError) {
          throw error;
        }
        const timedOut = isAbortError(error);
        const code = timedOut ? "LLM_TIMEOUT" : "LLM_NETWORK_ERROR";
        const message = timedOut
          ? `The LLM request timed out after ${this.config.timeout_seconds} seconds.`
          : `The LLM request failed: ${errorMessage(error)}`;

        if (attempt < maxRetries) {
          await this.sleep(backoffMs(attempt));
          attempt += 1;
          continue;
        }
        throw llmError(code, message, {
          recoverable: true,
          details: { attempts: attempt + 1 }
        });
      }

      if (result instanceof Response) {
        const bodyText = await result.text();
        const endpointMessage = readErrorMessage(bodyText);
        const detailMessage =
          endpointMessage === undefined
            ? `The LLM endpoint returned HTTP ${result.status}.`
            : `The LLM endpoint returned HTTP ${result.status}: ${endpointMessage}`;

        if (
          useResponseFormat &&
          UNSUPPORTED_FORMAT_STATUSES.has(result.status) &&
          /response_format|json_object/i.test(bodyText)
        ) {
          useResponseFormat = false;
          continue;
        }

        if (result.status === 429) {
          if (attempt < maxRetries) {
            const delay = retryDelayMs(result.headers.get("Retry-After"), backoffMs(attempt));
            await this.sleep(delay);
            attempt += 1;
            continue;
          }
          throw llmError("LLM_RATE_LIMITED", detailMessage, {
            recoverable: true,
            details: { status: result.status, attempts: attempt + 1 }
          });
        }

        if (result.status >= 500) {
          if (attempt < maxRetries) {
            await this.sleep(backoffMs(attempt));
            attempt += 1;
            continue;
          }
          throw llmError("LLM_HTTP_ERROR", detailMessage, {
            recoverable: true,
            details: { status: result.status, attempts: attempt + 1 }
          });
        }

        const recoverable = result.status >= 400 && result.status < 500 && result.status !== 401 && result.status !== 403;
        throw llmError("LLM_HTTP_ERROR", detailMessage, {
          recoverable,
          details: { status: result.status }
        });
      }

      return result;
    }
  }
}

/** Build the default client from an LLM config. */
export function createLLMClient(
  config: LLMConfig,
  options: Omit<OpenAICompatibleClientOptions, "config"> = {}
): LLMClient {
  return new OpenAICompatibleClient({ ...options, config });
}
