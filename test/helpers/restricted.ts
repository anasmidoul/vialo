/**
 * Root of the maintainer-only fixtures: real ATM GTFS rows, real FGC GTFS-RT snapshots, and the
 * synthetic TMB/AMB responses that keep real alert-to-line/stop relationships. Their redistribution
 * terms are not established (docs/data-licensing.md), so they are NOT in the public tree; only the
 * maintainer tests (test/maintainer/, `npm run test:maintainer`) read them.
 */
import { join } from "node:path";

// The public suite sets TRANSIT_MCP_TEST_PUBLIC_ONLY so it sees exactly what a public clone has, even in a maintainer checkout.
export const RESTRICTED_FIXTURES = process.env.TRANSIT_MCP_TEST_PUBLIC_ONLY
  ? join(import.meta.dirname, "..", "maintainer", "fixtures", "not-in-the-public-tree")
  : join(import.meta.dirname, "..", "maintainer", "fixtures", "restricted");
