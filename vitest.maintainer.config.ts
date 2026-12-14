import { defineConfig } from "vitest/config";

/** Maintainer-only tests (test/maintainer/): real TMB/AMB captures and real-store recordings, kept out of the public tree. */
export default defineConfig({
  test: {
    include: ["test/maintainer/**/*.test.ts"],
    testTimeout: 30_000,
    env: { TRANSIT_MCP_OFFLINE: "1" },
    setupFiles: ["test/setup/no-network.ts"],
  },
});
