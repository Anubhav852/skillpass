import { createApp } from "./app";
import { config } from "./config";
import { startConsumer } from "./kafka";
import { httpProviders } from "./providers";
import { startWorker } from "./worker";

const server = createApp().listen(config.port, () =>
  console.log(JSON.stringify({ level: "info", message: "delivery service listening", port: config.port })),
);
startWorker(httpProviders());
startConsumer().catch((e) => {
  console.log(JSON.stringify({ level: "error", message: "kafka consumer failed", detail: String(e) }));
  process.exit(1);
});
process.on("SIGTERM", () => {
  server.close();
  process.exit(0);
});
