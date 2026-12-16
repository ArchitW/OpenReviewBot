export interface RedactionResult {
  redacted: string;
  redactions: Map<string, string>;
}

interface PatternRule {
  pattern: RegExp;
  placeholder: string;
}

const PATTERN_RULES: PatternRule[] = [
  {
    pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    placeholder: "[REDACTED_KEY]"
  },
  {
    pattern: /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
    placeholder: "[REDACTED_JWT]"
  },
  {
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    placeholder: "[REDACTED_KEY]"
  },
  {
    pattern: /\b(?:gh[pousr]_|gh_s_|github_pat_)[A-Za-z0-9_]{20,}\b/g,
    placeholder: "[REDACTED_SECRET]"
  },
  {
    pattern: /\bxox[a-z]-[A-Za-z0-9-]{10,}\b/g,
    placeholder: "[REDACTED_SECRET]"
  },
  {
    pattern: /\b(?:sk|pk)[_-][A-Za-z0-9_-]{8,}\b/g,
    placeholder: "[REDACTED_SECRET]"
  }
];

const HIGH_ENTROPY_TOKEN = /[A-Za-z0-9+/=_-]{33,}/g;
const ENTROPY_THRESHOLD = 3.5;

function shannonEntropy(value: string): number {
  const counts = new Map<string, number>();
  for (const char of value) {
    counts.set(char, (counts.get(char) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count of counts.values()) {
    const probability = count / value.length;
    entropy -= probability * Math.log2(probability);
  }
  return entropy;
}

function looksLikeSecret(token: string): boolean {
  if (!/[A-Za-z]/.test(token) || !/[0-9]/.test(token)) {
    return false;
  }
  if (token.startsWith("http") || token.includes("://")) {
    return false;
  }
  return shannonEntropy(token) >= ENTROPY_THRESHOLD;
}

function replacePattern(
  input: string,
  rule: PatternRule,
  redactions: Map<string, string>
): string {
  return input.replace(rule.pattern, (match) => {
    if (!redactions.has(rule.placeholder)) {
      redactions.set(rule.placeholder, match);
    }
    // Keep the newline count so line numbers stay valid for comment mapping.
    const newlines = match.match(/\n/g)?.length ?? 0;
    return `${rule.placeholder}${"\n".repeat(newlines)}`;
  });
}

/**
 * Redact common secrets from text before the text is sent to an LLM.
 *
 * Replacements use fixed placeholders without newlines, so the number of lines
 * in the text does not change.
 */
export function redactSecrets(text: string): RedactionResult {
  const redactions = new Map<string, string>();
  let redacted = text;

  for (const rule of PATTERN_RULES) {
    redacted = replacePattern(redacted, rule, redactions);
  }

  redacted = redacted.replace(HIGH_ENTROPY_TOKEN, (match) => {
    if (!looksLikeSecret(match)) {
      return match;
    }
    if (!redactions.has("[REDACTED_SECRET]")) {
      redactions.set("[REDACTED_SECRET]", match);
    }
    return "[REDACTED_SECRET]";
  });

  return { redacted, redactions };
}
