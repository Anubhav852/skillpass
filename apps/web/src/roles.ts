export type Role = "CENTRE" | "DISTRICT_OFFICER" | "QUALITY" | "STATE" | "CANDIDATE";

export interface User {
  id: string;
  name: string;
  role: Role;
  districtCode?: string;
  centreCode?: string;
}

// One place that says what each role is called, where it lives and what it will do.
// "planned" lists exactly the screens the brief gives that role, and nothing else.
export const roleConfig: Record<
  Role,
  { label: string; path: string; endpoint: string; planned: string[] }
> = {
  CENTRE: {
    label: "Training centre",
    path: "/centre",
    endpoint: "/centre/batches",
    planned: [
      "Create batch",
      "Upload attendance and marks (CSV or XLSX)",
      "Row-level upload errors",
      "Qualification outcomes and reasons",
      "Submit batch",
      "Batch status",
      "Correct and resubmit a returned batch",
    ],
  },
  DISTRICT_OFFICER: {
    label: "District officer",
    path: "/district",
    endpoint: "/district/queue",
    planned: [
      "Assigned queue",
      "Batch details and candidate outcomes",
      "Approve, reject or return with a reason",
      "Second-officer progress",
      "Hand work over to a colleague",
    ],
  },
  QUALITY: {
    label: "Quality team",
    path: "/quality",
    endpoint: "/quality/queue",
    planned: ["Flagged batches", "Review decision and reason"],
  },
  STATE: {
    label: "State office",
    path: "/state",
    endpoint: "/state/overview",
    planned: [
      "Course rules and versions",
      "Final batch approval",
      "Stuck work and escalations",
      "Override with reason",
      "Correction requests",
      "Certificate cancellation",
      "Audit history",
    ],
  },
  CANDIDATE: {
    label: "Candidate",
    path: "/candidate",
    endpoint: "/candidate/certificates",
    planned: ["My certificates", "Secure download", "Request a correction", "Correction status"],
  },
};
