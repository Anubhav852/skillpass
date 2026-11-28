import { createApp } from "./app";
import { config } from "./config";

createApp().listen(config.port, () => {
  console.log(JSON.stringify({ level: "info", message: `workflow service listening on ${config.port}` }));
});
