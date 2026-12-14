/**
 * Adapter for sources whose endpoint/format is not publicly documented (e.g. the ATM token feed).
 * It never fetches and always reports no-data "endpoint-unverified" — and says so when the token is
 * also missing.
 */
import { resolveAuth } from "../http.js";
import type { RealtimeAdapter } from "./types.js";

export const unverifiedAdapter: RealtimeAdapter = {
  name: "unverified",
  unverified: true,
  fetch: (feed, ctx) => {
    const auth = resolveAuth(feed.auth, ctx.env);
    const note = feed.transport.kind === "unverified" ? feed.transport.note : "Endpoint not verified.";
    const missing =
      auth.missing.length > 0 ? ` The required token is also not configured (${auth.missing.join(", ")} unset).` : "";
    return Promise.resolve({
      ok: false,
      reason: "endpoint-unverified",
      detail: `${note} No request is made; answers for this operator are scheduled-only.${missing}`,
      sourceUrl: null,
    });
  },
};
