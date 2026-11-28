import { describe, expect, it } from "vitest";
import {
  ACTION_ROLE,
  InvalidTransitionError,
  TRANSITIONS,
  allowedActions,
  isLargeBatch,
  nextStatus,
  type BatchAction,
  type BatchStatus,
} from "./batchStateMachine";

const ALL_STATUSES: BatchStatus[] = [
  "DRAFT", "SUBMITTED", "DISTRICT_REVIEW", "QUALITY_REVIEW", "STATE_REVIEW",
  "RETURNED", "REJECTED", "APPROVED", "ISSUING", "ISSUED",
];
const ALL_ACTIONS = Object.keys(ACTION_ROLE) as BatchAction[];

describe("batch state machine", () => {
  it("follows the happy path for a small batch", () => {
    let s: BatchStatus = "DRAFT";
    s = nextStatus(s, "SUBMIT");
    s = nextStatus(s, "ASSIGN_DISTRICT");
    s = nextStatus(s, "DISTRICT_APPROVE", { isLarge: false });
    expect(s).toBe("STATE_REVIEW");
    s = nextStatus(s, "STATE_APPROVE");
    s = nextStatus(s, "START_ISSUING");
    s = nextStatus(s, "FINISH_ISSUING");
    expect(s).toBe("ISSUED");
  });

  it("sends a large batch through quality review before state review", () => {
    expect(nextStatus("DISTRICT_REVIEW", "DISTRICT_APPROVE", { isLarge: true })).toBe("QUALITY_REVIEW");
    expect(nextStatus("QUALITY_REVIEW", "QUALITY_PASS")).toBe("STATE_REVIEW");
  });

  it("lets a returned batch be edited and resubmitted", () => {
    expect(nextStatus("RETURNED", "EDIT")).toBe("DRAFT");
    expect(nextStatus("STATE_REVIEW", "STATE_RETURN")).toBe("RETURNED");
    expect(nextStatus("QUALITY_REVIEW", "QUALITY_RETURN")).toBe("RETURNED");
  });

  it("rejects every transition that is not in the table", () => {
    for (const status of ALL_STATUSES) {
      for (const action of ALL_ACTIONS) {
        const legal = TRANSITIONS[status]?.[action] !== undefined;
        if (!legal) {
          expect(() => nextStatus(status, action), `${status} + ${action}`).toThrow(InvalidTransitionError);
        }
      }
    }
  });

  it("treats REJECTED and ISSUED as final", () => {
    expect(allowedActions("REJECTED")).toEqual([]);
    expect(allowedActions("ISSUED")).toEqual([]);
  });

  it("does not let state office approve a batch that skipped district review", () => {
    expect(() => nextStatus("DRAFT", "STATE_APPROVE")).toThrow(InvalidTransitionError);
    expect(() => nextStatus("SUBMITTED", "STATE_APPROVE")).toThrow(InvalidTransitionError);
  });

  it("decides large batches at the configured threshold", () => {
    expect(isLargeBatch(49, 50)).toBe(false);
    expect(isLargeBatch(50, 50)).toBe(true);
  });

  it("names exactly one acting role for every action", () => {
    expect(ACTION_ROLE.STATE_APPROVE).toBe("STATE");
    expect(ACTION_ROLE.DISTRICT_APPROVE).toBe("DISTRICT_OFFICER");
    expect(ACTION_ROLE.SUBMIT).toBe("CENTRE");
    expect(ACTION_ROLE.START_ISSUING).toBe("SYSTEM");
  });
});
