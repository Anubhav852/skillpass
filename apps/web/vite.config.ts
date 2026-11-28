import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const proxy = (target: string, prefix: string) => ({ target, changeOrigin: true, rewrite: (p: string) => p.replace(new RegExp(`^${prefix}`), "") });

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      "/api/cert": proxy(process.env.CERT_URL ?? "http://localhost:4002", "/api/cert"),
      "/api/delivery": proxy(process.env.DELIVERY_URL ?? "http://localhost:4003", "/api/delivery"),
      "/api/workflow": proxy(process.env.WORKFLOW_URL ?? "http://localhost:4011", "/api/workflow"),
      "/api/sim": proxy(process.env.SIM_URL ?? "http://localhost:4010", "/api/sim"),
    },
  },
});
