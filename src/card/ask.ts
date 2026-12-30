// From Sanite (https://github.com/anasmidoul/sanite, src/ask.ts, MIT, same author).
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { connect } from "node:net";
import { addAbortSignal } from "node:stream";
import type { Options } from "./config.js";
import type { Line, Reply, Status } from "./daemon.js";
import { codeOf, VialoError } from "./errors.js";
import { checkSocket, cleanLeftovers, sessionDir, socketPath } from "./files.js";
import type { PageView } from "./portal.js";
import type { Goal } from "../regions/card-sites.js";

/** After these nobody knows whether a press with a yes was still sent. */
const CUT_OFF = ["cancelled", "closed", "internal"];

/** Sends one line to the background process. */
export async function ask(line: Line, options: Options, signal?: AbortSignal): Promise<unknown> {
  let answer: string | null = null;
  for (const end = Date.now() + 15_000; ; ) {
    await cleanLeftovers(options.base);
    if (!existsSync(sessionDir(options.base))) throw new VialoError("no_session");
    if (checkSocket(options.base)) answer = await talk(line, options, signal);
    if (signal?.aborted) throw new VialoError("cancelled");
    if (answer !== null) break;
    // The session is just starting or closing. Say which only when it is settled.
    if (Date.now() > end) throw new VialoError("busy");
    await new Promise((r) => { setTimeout(r, 200); });
  }
  if (!answer) throw new VialoError("closed");
  const reply = JSON.parse(answer) as Reply;
  if (!reply.ok) throw new VialoError(reply.error);
  return reply.data;
}

/** The same for a line that answers with a page. If the answer to a press with a yes is lost, nobody knows what the press did. */
export const askPage = (line: Line, options: Options, signal?: AbortSignal) => ask(line, options, signal).catch((error: unknown) => {
  throw /^(ai )?(press \d+ \S+ yes$|fill-yes )/.test(line) && CUT_OFF.includes(codeOf(error)) ? new VialoError("pressed_unknown") : error;
}) as Promise<PageView>;

/** Undefined: no card is open. */
export const statusOf = (options: Options) => ask("status", options).catch((error: unknown) => { if (codeOf(error) !== "no_session" && codeOf(error) !== "closed") throw error; }) as Promise<Status | undefined>;

/** Returns null if nobody answers at the socket. */
const talk = (line: Line, options: Options, signal?: AbortSignal) =>
  new Promise<string | null>((resolve) => {
    let text = "", connected = false;
    const socket = connect(socketPath(options.base), () => { connected = true; });
    if (signal) addAbortSignal(signal, socket); // The background process then stops the command too.
    socket.write(`${line}\n`);
    socket
      .setEncoding("utf8")
      .on("data", (chunk: string) => { text += chunk; })
      .on("error", () => {})
      .on("close", () => resolve(connected ? text : null));
  });

/** Starts the background process, which opens Chrome at the page of that card. */
export async function openWindow(options: Options, card: string, goal: Goal, ai: boolean): Promise<void> {
  // Only what Chrome needs: NODE_OPTIONS can open a debugging port, and SSLKEYLOGFILE makes Chrome write its keys to a file.
  const env = Object.fromEntries(["HOME", "USER", "LOGNAME", "PATH", "TMPDIR", "LANG", "DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR"].flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])));
  const daemon = spawn(process.execPath, [...options.daemon, card, goal, ...(ai ? ["ai"] : [])], { env, detached: true, stdio: ["ignore", "ignore", "ignore", "ipc"], cwd: "/" });
  const reply = await new Promise<Reply>((resolve) => {
    daemon.once("message", (r: Reply) => resolve(r));
    daemon.once("error", () => resolve({ ok: false, error: "internal" }));
    daemon.once("disconnect", () => resolve({ ok: false, error: "closed" }));
  });
  daemon.unref();
  if (!reply.ok) throw new VialoError(reply.error);
}
