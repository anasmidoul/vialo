/**
 * Tool response helpers. Every tool returns a natural-language `summary` first (what an agent
 * relays to a rider) followed by the full structured result, which carries coverage, reasons and
 * provenance. Expected failures become honest structured answers, not protocol errors.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { UserFacingError } from "../core/types.js";

export function ok(summary: string, data: Record<string, unknown>): CallToolResult {
  const structured = { summary, ...data };
  return {
    content: [{ type: "text", text: `${summary}\n\n${JSON.stringify(structured, null, 2)}` }],
    structuredContent: structured,
  };
}

export function failure(code: string, message: string, extra: Record<string, unknown> = {}): CallToolResult {
  const structured = { summary: message, error: { code, message }, ...extra };
  return {
    content: [{ type: "text", text: `${message}\n\n${JSON.stringify(structured, null, 2)}` }],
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
