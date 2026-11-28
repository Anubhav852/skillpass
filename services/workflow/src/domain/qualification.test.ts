import { describe, expect, it } from "vitest";
import { criteriaHash, evaluate, validateCriteria, type RuleCriteria } from "./qualification";

const rule: RuleCriteria = { minAttendance: 75, minMarks: 40, practicalMinMarks: null };
const ruleWithPractical: RuleCriteria = { ...rule, practicalMinMarks: 50 };

describe("qualification", () => {
  it("qualifies when every criterion is met, and explains why", () => {
    const result = evaluate(rule, { attendance: 80, marks: 60, practicalMarks: null });
    expect(result.qualifies).toBe(true);
    expect(result.checks).toHaveLength(2);
    expect(result.reasons[0]).toContain("meets the minimum");
  });

  it("treats the exact minimum as a pass", () => {
    expect(evaluate(rule, { attendance: 75, marks: 40, practicalMarks: null }).qualifies).toBe(true);
  });

  it("fails just below the minimum", () => {
    const result = evaluate(rule, { attendance: 74.99, marks: 40, practicalMarks: null });
    expect(result.qualifies).toBe(false);
    expect(result.reasons.join(" ")).toContain("Attendance 74.99 is below the minimum of 75");
  });

  it("reports every failing criterion, not only the first", () => {
    const result = evaluate(ruleWithPractical, { attendance: 10, marks: 10, practicalMarks: 10 });
    expect(result.qualifies).toBe(false);
    expect(result.checks.filter((c) => !c.passed)).toHaveLength(3);
  });

  it("ignores practical marks when the course has no practical criterion", () => {
    const result = evaluate(rule, { attendance: 80, marks: 60, practicalMarks: 0 });
    expect(result.qualifies).toBe(true);
    expect(result.checks.some((c) => c.criterion === "PRACTICAL")).toBe(false);
  });

  it("fails when a required practical score is missing", () => {
    const result = evaluate(ruleWithPractical, { attendance: 80, marks: 60, practicalMarks: null });
    expect(result.qualifies).toBe(false);
    expect(result.reasons.join(" ")).toContain("Practical marks is missing");
  });

  it("gives the same hash for the same criteria and a different hash when anything changes", () => {
    expect(criteriaHash(rule)).toBe(criteriaHash({ ...rule }));
    expect(criteriaHash(rule)).not.toBe(criteriaHash({ ...rule, minMarks: 41 }));
    expect(criteriaHash(rule)).not.toBe(criteriaHash(ruleWithPractical));
    expect(evaluate(rule, { attendance: 80, marks: 60, practicalMarks: null }).criteriaHash).toBe(criteriaHash(rule));
  });

  it("validates rule numbers", () => {
    expect(validateCriteria(rule)).toEqual([]);
    expect(validateCriteria({ minAttendance: 101, minMarks: -1, practicalMinMarks: 200 })).toHaveLength(3);
  });
});
