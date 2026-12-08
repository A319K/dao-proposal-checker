import { defineConfig } from "vitest/config";

// Test files share one Anvil chain and the simulator snapshots/reverts it,
// so run the files one at a time to keep them from undoing each other's transactions.
export default defineConfig({ test: { fileParallelism: false } });
