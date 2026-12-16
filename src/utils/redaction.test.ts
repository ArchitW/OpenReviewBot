import { describe, expect, it } from "vitest";
import { redactSecrets } from "./redaction.js";

describe("redactSecrets", () => {
  it("redacts an API key and records the original", () => {
    const key = "sk" + "_live_51H8xYzAbCdEfGhIjKlMnOpQrStUv";
    const result = redactSecrets(`const key = "${key}";`);

    expect(result.redacted).toContain("[REDACTED_SECRET]");
    expect(result.redacted).not.toContain(key);
    expect(result.redactions.get("[REDACTED_SECRET]")).toBe(key);
  });

  it("redacts OpenAI style sk- keys", () => {
    const key = "sk" + "-proj-AbCdEf1234567890xyz";
    const result = redactSecrets(`apiKey: ${key}`);

    expect(result.redacted).toBe("apiKey: [REDACTED_SECRET]");
    expect(result.redacted).not.toContain(key);
  });

  it("redacts a JWT", () => {
    const jwt =
      "eyJ" + "hbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
    const result = redactSecrets(`Authorization: Bearer ${jwt}`);

    expect(result.redacted).toBe("Authorization: Bearer [REDACTED_JWT]");
    expect(result.redactions.get("[REDACTED_JWT]")).toBe(jwt);
  });

  it("redacts AWS access keys", () => {
    const key = "AK" + "IAIOSFODNN7EXAMPLE";
    const result = redactSecrets(`aws_access_key_id = ${key}`);

    expect(result.redacted).toContain("[REDACTED_KEY]");
    expect(result.redacted).not.toContain(key);
    expect(result.redactions.get("[REDACTED_KEY]")).toBe(key);
  });

  const GITHUB_TOKENS = ["p", "o", "u", "s", "r"].map(
  (prefix) => "gh" + prefix + "_" + "1234567890abcdefghijklmnopqrstuvwxyz"
);

  it.each(GITHUB_TOKENS)(
    "redacts GitHub token %s",
    (token) => {
      const result = redactSecrets(`GITHUB_TOKEN=${token}`);

      expect(result.redacted).not.toContain(token);
      expect(result.redacted).toContain("[REDACTED_SECRET]");
    }
  );

  it("redacts Slack tokens", () => {
    const token = "xox" + "b-123456789012-123456789012-AbCdEfGhIjKlMnOpQrStUvWx";
    const result = redactSecrets(`slack: ${token}`);

    expect(result.redacted).toBe("slack: [REDACTED_SECRET]");
    expect(result.redacted).not.toContain(token);
  });

  it("redacts a private key block and keeps line count", () => {
    const privateKey = [
      "-----BE" + "GIN RSA PRIVATE KEY-----",
      "MIIEowIBAAKCAQEA0Z3VS5JJcds3xfn/ygWyF8PbnGy0AHB7Mhgw",
      "fakekeycontentthatmustnotleak1234567890abcdef",
      "-----E" + "ND RSA PRIVATE KEY-----"
    ].join("\n");
    const input = `before\n${privateKey}\nafter`;
    const result = redactSecrets(input);

    expect(result.redacted).toContain("[REDACTED_KEY]");
    expect(result.redacted).not.toContain("MIIEowIBAAKCAQEA");
    expect(result.redacted.split("\n")).toHaveLength(input.split("\n").length);
    expect(result.redacted).toContain("before");
    expect(result.redacted).toContain("after");
  });

  it("redacts high-entropy base64 strings", () => {
    const secret = "aB3d" + "E6gH9jK2mN5pQ8sT1vW4yZ7bC0eFgH7";
    const result = redactSecrets(`value = "${secret}"`);

    expect(result.redacted).not.toContain(secret);
    expect(result.redacted).toContain("[REDACTED_SECRET]");
  });

  it("does not redact ordinary code identifiers", () => {
    const input = "const thisIsASimpleLongVariableName = getUserById(userId);";
    const result = redactSecrets(input);

    expect(result.redacted).toBe(input);
    expect(result.redactions.size).toBe(0);
  });

  it("preserves line numbers for multi-line text", () => {
    const input =
      "line one\nconst token = " + "gh" + "p_1234567890abcdefghijklmnopqrstuvwxyz" + "\nline three";
    const result = redactSecrets(input);

    expect(result.redacted.split("\n")).toHaveLength(3);
    expect(result.redacted.split("\n")[2]).toBe("line three");
  });

  it("handles empty input", () => {
    expect(redactSecrets("")).toEqual({ redacted: "", redactions: new Map() });
  });
});
