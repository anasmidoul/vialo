import { existsSync, readFileSync } from "node:fs";

/** package.json sits one level up from src (tsx) and two from dist/src (built / packed). */
export const PACKAGE_VERSION: string = (() => {
  for (const rel of ["../package.json", "../../package.json"]) {
    const url = new URL(rel, import.meta.url);
    if (!existsSync(url)) continue;
    const pkg = JSON.parse(readFileSync(url, "utf8")) as { name?: string; version?: string };
    if (pkg.name === "transit-mcp" && pkg.version) return pkg.version;
  }
  return "0.0.0-unknown";
})();
