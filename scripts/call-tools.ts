/**
 * Call MCP tools of a region over stdio (dev server via tsx) and print each answer's text.
 *
 *   npx tsx scripts/call-tools.ts spain-rail '[["resolve_stop",{"query":"Atocha"}]]'
 *   FULL=1 ... prints the whole text (summary + JSON); default prints the first 1,800 characters.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const region = process.argv[2] ?? "spain-rail";
const calls = JSON.parse(process.argv[3] ?? "[]") as Array<[string, Record<string, unknown>]>;
const env = { ...(process.env as Record<string, string>), TRANSIT_MCP_REGION: region, TRANSIT_MCP_DATA_DIR: process.env.TRANSIT_MCP_DATA_DIR ?? "data" };
const transport = new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx", "src/index.ts"], env, stderr: "inherit" });
const client = new Client({ name: "call-tools", version: "1" });
await client.connect(transport);
for (const [name, args] of calls) {
  const t0 = performance.now();
  const r = await client.callTool({ name, arguments: args });
  console.log(`### ${name} ${JSON.stringify(args)} (${Math.round(performance.now() - t0)} ms)`);
  const text = (r.content as Array<{ text: string }>)[0]?.text ?? "";
  console.log(process.env.FULL ? text : text.slice(0, 1800));
}
await client.close();
