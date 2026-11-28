import { createHash } from "node:crypto";

// Pure functions only: no database, no clock. Easy to test and easy to explain.

export interface RuleCriteria {
  minAttendance: number; // percent, 0-100
  minMarks: number; // 0-100
  practicalMinMarks: number | null; // null means this course has no practical criterion
}

export interface CandidateScores {
  attendance: number;
  marks: number;
  practicalMarks: number | null;
}

export interface Check {
  criterion: "ATTENDANCE" | "MARKS" | "PRACTICAL";
  required: number;
  actual: number | null;
  passed: boolean;
  message: string;
}

export interface Qualification {
  qualifies: boolean;
  checks: Check[];
  reasons: string[];
  criteriaHash: string;
}

// Checks a rule's numbers before it is saved. Returns a list of problems (empty = valid).
export function validateCriteria(c: RuleCriteria): string[] {
  const problems: string[] = [];
  const inRange = (n: number) => Number.isFinite(n) && n >= 0 && n <= 100;
  if (!inRange(c.minAttendance)) problems.push("minAttendance must be between 0 and 100");
  if (!inRange(c.minMarks)) problems.push("minMarks must be between 0 and 100");
  if (c.practicalMinMarks !== null && !inRange(c.practicalMinMarks)) {
    problems.push("practicalMinMarks must be between 0 and 100, or empty for no practical criterion");
  }
  return problems;
}

// A stable fingerprint of the rule numbers. Stored with every decision, so we can
// later prove exactly which criteria were used. The key order below is fixed on purpose.
export function criteriaHash(c: RuleCriteria): string {
  const canonical = JSON.stringify({
    minAttendance: c.minAttendance,
    minMarks: c.minMarks,
    practicalMinMarks: c.practicalMinMarks,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

function check(criterion: Check["criterion"], label: string, required: number, actual: number | null): Check {
  if (actual === null) {
    return { criterion, required, actual, passed: false, message: `${label} is missing (minimum ${required})` };
  }
  const passed = actual >= required;
  return {
    criterion,
    required,
    actual,
    passed,
    message: passed
      ? `${label} ${actual} meets the minimum of ${required}`
      : `${label} ${actual} is below the minimum of ${required}`,
  };
}

export function evaluate(criteria: RuleCriteria, scores: CandidateScores): Qualification {
  const checks: Check[] = [
    check("ATTENDANCE", "Attendance", criteria.minAttendance, scores.attendance),
    check("MARKS", "Marks", criteria.minMarks, scores.marks),
  ];
  if (criteria.practicalMinMarks !== null) {
    checks.push(check("PRACTICAL", "Practical marks", criteria.practicalMinMarks, scores.practicalMarks));
  }
  return {
    qualifies: checks.every((c) => c.passed),
    checks,
    reasons: checks.map((c) => c.message),
    criteriaHash: criteriaHash(criteria),
  };
}
