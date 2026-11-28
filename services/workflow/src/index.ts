import { createApp } from "./app";
import { config } from "./config";
import { runEscalationSweep } from "./escalation";
import { KafkaPublisher, makeKafka } from "./kafka";
import { startRelay } from "./relay";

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

// Outbox relay: only when a broker is configured. If the broker is down, events wait in the outbox.
const brokers = (process.env.KAFKA_BROKERS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
if (brokers.length > 0) {
  const publisher = new KafkaPublisher(makeKafka(brokers, "workflow-service"), process.env.KAFKA_TOPIC ?? "skillpass.events");
  startRelay(publisher, (e) => log("error", "outbox relay failed", { message: String(e) }));
  log("info", "outbox relay started", { brokers });
} else {
  log("warn", "KAFKA_BROKERS not set: outbox relay is off, events stay in the outbox");
}
