// The only place that says which batch state changes are legal.

export type BatchStatus =
  | "DRAFT"
  | "SUBMITTED"
  | "DISTRICT_REVIEW"
  | "QUALITY_REVIEW"
  | "STATE_REVIEW"
  | "RETURNED"
  | "REJECTED"
  | "APPROVED"
  | "ISSUING"
  | "ISSUED";

export type BatchAction =
  | "SUBMIT"
  | "ASSIGN_DISTRICT"
  | "DISTRICT_APPROVE"
  | "DISTRICT_RETURN"
  | "DISTRICT_REJECT"
  | "QUALITY_PASS"
  | "QUALITY_RETURN"
  | "STATE_APPROVE"
  | "STATE_RETURN"
  | "STATE_REJECT"
  | "EDIT"
  | "START_ISSUING"
  | "FINISH_ISSUING";

export type ActorRole = "CENTRE" | "DISTRICT_OFFICER" | "QUALITY" | "STATE" | "SYSTEM";

export class InvalidTransitionError extends Error {
  constructor(
    public status: BatchStatus,
    public action: BatchAction,
  ) {
    super(`Action ${action} is not allowed while the batch is ${status}`);
  }
}

// Which role may trigger each action. SYSTEM means a background step, never a person.
export const ACTION_ROLE: Record<BatchAction, ActorRole> = {
  SUBMIT: "CENTRE",
  ASSIGN_DISTRICT: "SYSTEM",
  DISTRICT_APPROVE: "DISTRICT_OFFICER",
  DISTRICT_RETURN: "DISTRICT_OFFICER",
  DISTRICT_REJECT: "DISTRICT_OFFICER",
  QUALITY_PASS: "QUALITY",
  QUALITY_RETURN: "QUALITY",
  STATE_APPROVE: "STATE",
  STATE_RETURN: "STATE",
  STATE_REJECT: "STATE",
  EDIT: "CENTRE",
  START_ISSUING: "SYSTEM",
  FINISH_ISSUING: "SYSTEM",
};

// A fixed target, or a function when the target depends on the batch.
type Target = BatchStatus | ((ctx: { isLarge: boolean }) => BatchStatus);

export const TRANSITIONS: Partial<Record<BatchStatus, Partial<Record<BatchAction, Target>>>> = {
  DRAFT: { SUBMIT: "SUBMITTED" },
  SUBMITTED: { ASSIGN_DISTRICT: "DISTRICT_REVIEW" },
  DISTRICT_REVIEW: {
    // Two officers have agreed. Large batches go to quality review first.
    DISTRICT_APPROVE: ({ isLarge }) => (isLarge ? "QUALITY_REVIEW" : "STATE_REVIEW"),
    DISTRICT_RETURN: "RETURNED",
    DISTRICT_REJECT: "REJECTED",
  },
  QUALITY_REVIEW: { QUALITY_PASS: "STATE_REVIEW", QUALITY_RETURN: "RETURNED" },
  STATE_REVIEW: { STATE_APPROVE: "APPROVED", STATE_RETURN: "RETURNED", STATE_REJECT: "REJECTED" },
  RETURNED: { EDIT: "DRAFT" },
  APPROVED: { START_ISSUING: "ISSUING" },
  ISSUING: { FINISH_ISSUING: "ISSUED" },
  // REJECTED and ISSUED are final: no entries means nothing is allowed.
};

export function nextStatus(
  current: BatchStatus,
  action: BatchAction,
  ctx: { isLarge: boolean } = { isLarge: false },
): BatchStatus {
  const target = TRANSITIONS[current]?.[action];
  if (!target) throw new InvalidTransitionError(current, action);
  return typeof target === "function" ? target(ctx) : target;
}

export function allowedActions(current: BatchStatus): BatchAction[] {
  return Object.keys(TRANSITIONS[current] ?? {}) as BatchAction[];
}

export function isLargeBatch(candidateCount: number, threshold: number): boolean {
  return candidateCount >= threshold;
}
