import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // test/maintainer/ needs real captures and real-store recordings that are not redistributed: npm run test:maintainer.
    exclude: ["test/perf/**", "test/maintainer/**", "node_modules/**"],
    testTimeout: 30_000,
    // The main suite must be deterministic: no live network.
    // TRANSIT_MCP_TEST_PUBLIC_ONLY: never read the maintainer-only fixtures, even when they are present.
    env: { TRANSIT_MCP_OFFLINE: "1", TRANSIT_MCP_TEST_PUBLIC_ONLY: "1" },
    // ...and any real fetch throws (defence in depth if a code path ignores the offline flag).
    setupFiles: ["test/setup/no-network.ts"],
  },
});
