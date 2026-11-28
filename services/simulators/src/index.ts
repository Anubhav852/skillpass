import { createSimulatorApp } from "./app";

const port = Number(process.env.SIM_PORT ?? 4010);
createSimulatorApp({ callbackSecret: process.env.CALLBACK_SECRET }).listen(port, () =>
  console.log(JSON.stringify({ level: "info", message: "provider simulators listening", port })),
);
