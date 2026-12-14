# ADR 0001 — Implementation stack

- Status: accepted (2026-12-11)
- Deciders: Vialo maintainers

## Context

Vialo is an MCP server that has to:

- ingest a 557 MB GTFS bundle (the ATM aggregated feed: 4.39 M `stop_times` rows, 5.7 M `shapes` rows);
- answer interactive queries over it;
- decode GTFS-Realtime protobuf from several operators;
- call keyed REST APIs.

It must stream large files into a queryable store instead of holding them in memory. The candidates were TypeScript with the official `@modelcontextprotocol/sdk`, and Python with the official `mcp` SDK.

## Decision

We use **TypeScript on Node ≥ 22.14** with these pinned versions. (The floor was first written as 22.12. On 2026-12-12 it was found that `better-sqlite3` 13.2.0 is built for Node-API 10, which Node 22 ships from 22.14.0; on 22.12.0 and 22.13.1 it segfaults on the first database open. The floor was raised to 22.14. It is not enforced with `engine-strict`, because `gtfs-realtime-bindings` 3.0.0 declares `node >=24.22.3`. That is an upstream security policy (patched Node 24), not a code requirement: its code is byte-identical to 2.2.0, which declares `>=22`. So npm warns, and the README documents both warnings.)

| Purpose | Package and version |
|---|---|
| MCP server and client | `@modelcontextprotocol/sdk` 1.32.2 |
| Schemas | `zod` 4.6.7 |
| SQLite store | `better-sqlite3` 13.2.0 |
| GTFS-Realtime decoding | `gtfs-realtime-bindings` 3.0.0 (protobufjs) |
| Streaming CSV parsing | `csv-parse` 7.0.3 |
| Zip entry streaming | `yauzl` 3.4.0 |
| Tests | `vitest` 5.1.2 |
| Lint | `eslint` 10 with `typescript-eslint` 8.75 |
| Compiler | TypeScript 6.0.3 |

TypeScript is pinned below 6.1 because typescript-eslint 8.75 declares `typescript <6.1.0`.

## Reasons

These were verified on the development machine, not assumed:

- **The MCP SDK works as needed.** We ran a stdio server and client from the TS SDK 1.32.2. `registerTool` with `inputSchema`/`outputSchema` (zod 4) and `structuredContent` ran with no deprecation warnings. The older `tool()`/`resource()`/`prompt()` helpers are deprecated, so we use `registerTool`. The same SDK's `Client` drives the runtime-verification transcripts.
- **The store has what we need.** `better-sqlite3` installs as a prebuilt binary for Node 24 on darwin-arm64. Its bundled SQLite 3.54 includes the R*Tree module, which we use for nearby-stop search, and window functions (`LEAD`), which we use to derive connections during ingestion. The synchronous API with explicit transactions suits batched bulk inserts. `csv-parse` streaming into prepared statements keeps memory flat regardless of file size.
- **Protobuf decoding works without generated code.** `gtfs-realtime-bindings` bundles protobufjs and TS types. We verified a FeedMessage encode/decode round-trip.
- **Python would add a toolchain.** The Python `mcp` SDK (2.3.0) is mature, but it needs Python ≥ 3.10, and the machine has 3.9.6. Its data ecosystem is stronger, but nothing here needs dataframes: every heavy operation is SQL over SQLite, which both stacks reach equally well.

## Consequences

- The package is ESM-only (`"type": "module"`, NodeNext resolution), with SDK subpath imports ending in `.js`.
- We depend on one native module, `better-sqlite3`. Its prebuilt binaries cover the mainstream platforms.
- The stack is not revisited without a material reason, such as a blocking SDK defect.
