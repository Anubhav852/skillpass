import { defineConfig } from "vitest/config";

// Files run one after another: the rebuild test replays the whole ledger.
export default defineConfig({ test: { fileParallelism: false, testTimeout: 60000 } });
