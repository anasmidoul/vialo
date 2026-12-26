/**
 * Tool response helpers. Every tool but transport_card returns a natural-language `summary` first
 * (what an agent relays to a rider) followed by the full structured result, which carries coverage,
 * reasons and provenance. Expected failures become honest structured answers, not protocol errors.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { UserFacingError } from "../core/types.js";

/** What the text block carries after the summary instead of the JSON (brief.ts); structuredContent is never reduced. */
export type TextView = (structured: Record<string, unknown>) => string;

/**
 * The text block, for clients that read only text: the summary as prose, then every other field of the
 * structured result as compact JSON (the summary is not repeated inside it; structuredContent keeps it),
 * or, with a brief view, the summary and the view's line (e.g. the credits) and no JSON.
 */
export function textOf(structured: Record<string, unknown>, view?: TextView): string {
  const { summary, ...rest } = structured;
  const text = typeof summary === "string" ? summary : "";
  if (!view) return `${text}\n\n${JSON.stringify(rest)}`;
  const tail = view(structured);
  return tail ? `${text}\n\n${tail}` : text;
}

export function ok(summary: string, data: Record<string, unknown>): CallToolResult {
  const structured = { summary, ...data };
  return {
    content: [{ type: "text", text: textOf(structured) }],
    structuredContent: structured,
  };
}

export function failure(code: string, message: string, extra: Record<string, unknown> = {}): CallToolResult {
  const structured = { summary: message, error: { code, message }, ...extra };
  return {
    content: [{ type: "text", text: textOf(structured) }],
    structuredContent: structured,
    isError: true,
  };
}

/** Wrap a handler so UserFacingErrors become honest answers and unexpected errors never leak stacks. */
export function guarded<A>(fn: (args: A) => Promise<CallToolResult> | CallToolResult) {
  return async (args: A): Promise<CallToolResult> => {
    try {
      return await fn(args);
    } catch (e) {
      if (e instanceof UserFacingError) return failure(e.code, e.message);
      console.error("[transit-mcp] tool error:", e);
      return failure("internal-error", "The tool failed unexpectedly; no answer could be computed. Nothing was guessed.");
    }
  };
}
