/**
 * Brief text blocks. A stop answer's full structured result is long (every departure's fields, alert
 * texts, per-operator coverage and provenance: ~14k characters at a busy stop), and the text block is
 * what an agent reads. For these tools the text carries the summary, the stop ids and the credits only;
 * structuredContent always keeps every field, and `detail: "full"` puts them in the text as before.
 */
import type { TextView } from "./respond.js";

type Obj = Record<string, unknown>;
const more = (tool: string) => `Brief: structuredContent has every field; ${tool} with detail "full" puts them in this text.`;
const error = (s: Obj) => (s.error ? { error: s.error } : {});
const poleIds = (c: Obj) => ({ stopId: c.stopId, operatorStopIds: Array.isArray(c.operatorStops) ? (c.operatorStops as Obj[]).map((o) => o.stopId) : [c.stopId] });
const count = (x: unknown) => (Array.isArray(x) ? x.length : 0);

const VIEWS: Record<string, TextView> = {
  stop_board: (s) => {
    const stop = s.stop as Obj | null;
    return {
      status: s.status,
      ...error(s),
      stop: stop ? { stopId: stop.stopId, operatorStopIds: stop.operatorStopIds ?? [stop.stopId] } : null,
      ...(s.filter ? { filter: s.filter } : {}),
      counts: { departures: count(s.departures), liveArrivals: count(s.liveArrivals), alerts: count(s.alerts) },
      detail: more("stop_board"),
      attribution: s.attribution,
    };
  },
  resolve_stop: (s) => ({
    status: s.status,
    ...error(s),
    candidates: Array.isArray(s.candidates) ? (s.candidates as Obj[]).map(poleIds) : [],
    suggestions: Array.isArray(s.suggestions) ? (s.suggestions as Obj[]).map(poleIds) : [],
    detail: more("resolve_stop"),
    attribution: s.attribution,
  }),
};

/** The text view for a call of `tool`, or undefined for the full JSON (other tools, or detail "full"). */
export function briefView(tool: string, args: unknown): TextView | undefined {
  const full = !!args && typeof args === "object" && (args as { detail?: unknown }).detail === "full";
  return full ? undefined : VIEWS[tool];
}
