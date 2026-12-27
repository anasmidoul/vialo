# Security policy

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub's **private vulnerability reporting**: on this repository, open the **Security and quality** tab and choose **Report a vulnerability**. If that button is not there, open an issue that only asks for a private contact, without saying what the problem is. Never describe a security problem in a public issue.

Include the affected version or commit, the steps to reproduce, and the impact you expect. We will acknowledge the report, keep you informed while we fix it, and credit you if you wish.

## Scope

In scope:

- the MCP server and tools in `src/` (for example input validation, handling of untrusted GTFS / GTFS-RT feed data, path handling of the data directory and replay directory, resource exhaustion);
- the ingest and helper scripts in `scripts/`;
- leaks of credentials (`TMB_APP_ID` / `TMB_APP_KEY`, tokens) or of a user's location, which must never be stored or logged;
- a page named in the card list (`src/regions/cards.ts`) that is not the operator's, or no longer is: riders sign in and pay there.

Out of scope:

- the accuracy of the publishers' own data (report that to the publisher);
- vulnerabilities in third-party feeds, MCP clients or dependencies themselves (report those upstream, but tell us if this project is affected in a specific way);
- deployments that set environment variables or file permissions insecurely.

## Known dependency advisories

Checked with `npm audit` on 2026-12-12 against `package-lock.json`: 3 moderate advisories, no low, high or critical.

| Package | Version | Severity | How it is installed | Reachable from the server? |
|---|---|---|---|---|
| `glob` | 8.1.0 | moderate: [GHSA-c6wh-w8c3-cv3g](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g), "Absolute `ignore` pattern silently bypassed when `root`/`cwd` path contains braces" (affects ≤ 14.0.5) | `gtfs-realtime-bindings` 3.0.0 → `protobufjs-cli` 2.7.1 → `glob` | No |
| `protobufjs-cli` | 2.7.1 | moderate (through `glob`) | dependency of `gtfs-realtime-bindings` 3.0.0 | No |
| `gtfs-realtime-bindings` | 3.0.0 | moderate (through `protobufjs-cli`) | direct dependency | Yes, but only its `gtfs-realtime.js`, which requires `protobufjs/minimal` and nothing else |

`protobufjs-cli` is a code-generation tool. The bindings list it as a runtime dependency, so `npm ci` installs it, but neither this server nor the bindings' runtime file loads it, so the affected `glob` code never runs. npm's suggested fix is to downgrade `gtfs-realtime-bindings` to 0.0.6, a major-version downgrade this project does not take. Re-check with `npm audit` before each release and when the bindings publish a version without `protobufjs-cli`.
