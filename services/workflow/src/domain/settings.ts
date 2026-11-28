// Tunable limits. The brief does not give these numbers, so they are documented
// assumptions in the README and can be changed through environment variables.
function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

export const settings = {
  qualityReviewMinCandidates: num("QUALITY_REVIEW_MIN_CANDIDATES", 50),
  districtSlaHours: num("DISTRICT_SLA_HOURS", 48),
  qualitySlaHours: num("QUALITY_SLA_HOURS", 48),
  stateSlaHours: num("STATE_SLA_HOURS", 72),
  escalationReminderPercent: num("ESCALATION_REMINDER_PERCENT", 75),
  uploadMaxBytes: num("UPLOAD_MAX_BYTES", 5 * 1024 * 1024),
  uploadMaxRows: num("UPLOAD_MAX_ROWS", 2000),
};
