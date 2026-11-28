export const DISTRICTS: Record<string, string> = { EKM: "Ernakulam", THR: "Thrissur" };

// Fixed demo people, so the Candidate sign-in can offer them in a dropdown.
export const DEMO_CANDIDATES = [
  { name: "Asha Nair", phone: "+919222222201", attendance: 92, marks: 78, practical: 70, qualifies: true },
  { name: "Ravi Kumar", phone: "+919222222202", attendance: 88, marks: 65, practical: 60, qualifies: true },
  { name: "Meera Joseph", phone: "+919222222203", attendance: 55, marks: 40, practical: 35, qualifies: false },
  { name: "Anil Das", phone: "+919222222204", attendance: 95, marks: 82, practical: 75, qualifies: true },
  { name: "Sneha Menon", phone: "+919222222205", attendance: 90, marks: 71, practical: 66, qualifies: true },
];

export function downloadDemoCsv() {
  const rows = DEMO_CANDIDATES.map((c) => `${c.name},${c.phone},${c.attendance},${c.marks},${c.practical}`);
  const csv = ["name,phone,attendance_percent,marks,practical_marks", ...rows].join("\n") + "\n";
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  a.download = "demo-batch.csv";
  a.click();
  URL.revokeObjectURL(a.href);
}

// Who has to act next, in plain words.
export function nextStep(status: string, district?: string | null): string {
  const d = DISTRICTS[district ?? ""] ?? "the batch's district";
  switch (status) {
    case "DISTRICT_REVIEW": return `Now waiting for the district officers of ${d}. Sign out and sign in as District Officer 1 or 2 (${d}).`;
    case "QUALITY_REVIEW": return "Next: sign out and sign in as Quality Reviewer 1.";
    case "STATE_REVIEW": return "Next: sign out and sign in as State Office Admin 1.";
    case "APPROVED": return "Approved. Certificates are being issued and sent. Sign in as a Candidate to see one.";
    case "DRAFT": return "Back with the training centre.";
    case "REJECTED": return "Rejected. The process stops here.";
    default: return `The batch is now ${status}.`;
  }
}
