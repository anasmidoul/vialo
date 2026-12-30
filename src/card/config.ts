import { readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { type Site, SITES } from "../regions/card-sites.js";
import { PACKAGE_VERSION } from "../version.js";

export interface Options {
  /** Which code this is: the version, and when its files were written. A window outlives the AI program that opened it, also when that one comes back updated. */
  version: string;
  builtAt: number;
  /** The operators' sites, by the id of the card. */
  sites: Record<string, Site>;
  /** Private folder that holds the session. */
  base: string;
  chrome: string[];
  chromeArgs: string[];
  /** Arguments for node that start the background process. */
  daemon: string[];
  /** Without use for so long, the window closes and its data is deleted. */
  idleMs: number;
  totalMs: number;
  /** How long one answer waits for the rider to sign in, pay or type: less than the minute after which some AI programs give up on a tool. */
  riderMs: number;
  /** Longest wait for a page to become readable. */
  loadMs: number;
  /** How long the window may pass through another site before Vialo says that it is there. */
  detourMs: number;
  /** How long a page must stand still, with nothing on its way, before it counts as finished. */
  quietMs: number;
  /** After how long one slow answer is no longer waited for. */
  slowMs: number;
  /** How long nothing may be on its way before a sign of loading, or a banner that keeps moving, is taken for a part of the page. */
  idleMsOfNet: number;
}

// There is deliberately no flag or environment variable for any of this. Tests build their own Options.
export const PRODUCTION: Options = {
  version: PACKAGE_VERSION,
  builtAt: Math.max(...readdirSync(new URL(".", import.meta.url)).map((name) => statSync(new URL(name, import.meta.url)).mtimeMs)),
  sites: SITES,
  base: `${homedir()}/${process.platform === "darwin" ? "Library/Caches" : ".cache"}/vialo`,
  chrome: [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    `${homedir()}/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`,
    "/opt/google/chrome/chrome",
    "/usr/lib/chromium/chromium",
  ],
  chromeArgs: [],
  daemon: [fileURLToPath(new URL("./daemon-main.js", import.meta.url))],
  idleMs: 30 * 60_000,
  totalMs: 12 * 60 * 60_000,
  riderMs: 40_000,
  loadMs: 45_000,
  detourMs: 3_000,
  quietMs: 1_500,
  slowMs: 10_000,
  idleMsOfNet: 4_000,
};
