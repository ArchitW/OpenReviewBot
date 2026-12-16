import { describe, expect, it } from "vitest";
import type { ValidatedFinding } from "../schemas/findings.js";
import { rankFindings } from "./rankFindings.js";
import { selectFindings } from "./selectFindings.js";

function finding(overrides: Partial<ValidatedFinding> = {}): ValidatedFinding {
  return {
    id: "orb_001",
    file: "src/a.ts",
    line: 10,
    severity: "high",
    category: "bug",
    title: "Issue",
    message: "Message",
    suggestion: "Fix",
    confidence: 0.9,
    sourceSkill: "combined_review",
    valid: true,
    validationErrors: [],
    publishable: true,
    ...overrides
  };
}

describe("rankFindings", () => {
  it("orders by severity first", () => {
    const ranked = rankFindings([
      finding({ id: "low", severity: "low" }),
      finding({ id: "critical", severity: "critical" }),
      finding({ id: "medium", severity: "medium" }),
      finding({ id: "high", severity: "high" })
    ]);

    expect(ranked.map((item) => item.id)).toEqual(["critical", "high", "medium", "low"]);
  });

  it("orders by category priority within the same severity", () => {
    const ranked = rankFindings([
      finding({ id: "docs", category: "docs" }),
      finding({ id: "quality", category: "quality" }),
      finding({ id: "performance", category: "performance" }),
      finding({ id: "test", category: "test" }),
      finding({ id: "bug", category: "bug" }),
      finding({ id: "security", category: "security" })
    ]);

    expect(ranked.map((item) => item.id)).toEqual([
      "security",
      "bug",
      "test",
      "performance",
      "quality",
      "docs"
    ]);
  });

  it("orders by confidence descending", () => {
    const ranked = rankFindings([
      finding({ id: "low", confidence: 0.76 }),
      finding({ id: "high", confidence: 0.99 }),
      finding({ id: "mid", confidence: 0.85 })
    ]);

    expect(ranked.map((item) => item.id)).toEqual(["high", "mid", "low"]);
  });

  it("orders by file path and then line ascending", () => {
    const ranked = rankFindings([
      finding({ id: "b20", file: "src/b.ts", line: 20 }),
      finding({ id: "a20", file: "src/a.ts", line: 20 }),
      finding({ id: "a5", file: "src/a.ts", line: 5 })
    ]);

    expect(ranked.map((item) => item.id)).toEqual(["a5", "a20", "b20"]);
  });

  it("excludes findings that are not publishable", () => {
    const ranked = rankFindings([
      finding({ id: "invalid", valid: false, publishable: false }),
      finding({ id: "valid" })
    ]);

    expect(ranked.map((item) => item.id)).toEqual(["valid"]);
  });

  it("does not mutate the input array order", () => {
    const input = [finding({ id: "low", severity: "low" }), finding({ id: "high", severity: "high" })];
    rankFindings(input);

    expect(input.map((item) => item.id)).toEqual(["low", "high"]);
  });

  it("handles an empty list", () => {
    expect(rankFindings([])).toEqual([]);
  });
});

describe("selectFindings", () => {
  const ranked = [
    finding({ id: "1", severity: "critical" }),
    finding({ id: "2", severity: "high" }),
    finding({ id: "3", severity: "medium" })
  ];

  it("takes the top N findings", () => {
    expect(selectFindings(ranked, 2).map((item) => item.id)).toEqual(["1", "2"]);
  });

  it("returns all findings when the cap is larger than the list", () => {
    expect(selectFindings(ranked, 20)).toHaveLength(3);
  });

  it("returns no findings when maxComments is zero", () => {
    expect(selectFindings(ranked, 0)).toEqual([]);
  });

  it("only selects publishable findings", () => {
    const selected = selectFindings(
      [finding({ id: "bad", publishable: false }), finding({ id: "good" })],
      5
    );

    expect(selected.map((item) => item.id)).toEqual(["good"]);
  });
});
