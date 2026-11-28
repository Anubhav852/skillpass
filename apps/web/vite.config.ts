import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The browser calls /api/workflow/... and Vite forwards it to the workflow service.
// This avoids CORS problems and keeps service URLs out of the browser code.
const workflowUrl = process.env.WORKFLOW_URL ?? "http://localhost:4001";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      "/api/workflow": {
        target: workflowUrl,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/workflow/, ""),
      },
    },
  },
});
