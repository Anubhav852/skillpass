import { createApp } from "./app";
import { config } from "./config";
import { runEscalationSweep } from "./escalation";

const log = (level: string, message: string, extra: object = {}) =>
  console.log(JSON.stringify({ level, message, ...extra }));

createApp().listen(config.port, () => log("info", `workflow service listening on ${config.port}`));

// Deadline and leave check. Safe to run repeatedly: each escalation is recorded once.
let sweeping = false;
setInterval(() => {
  if (sweeping) return;
  sweeping = true;
  runEscalationSweep()
    .then((r) => {
      if (r.reminders || r.reassigned || r.escalated) log("info", "escalation sweep", r);
    })
    .catch((e) => log("error", "escalation sweep failed", { message: String(e) }))
    .finally(() => (sweeping = false));
}, Number(process.env.ESCALATION_SWEEP_SECONDS ?? 60) * 1000);
