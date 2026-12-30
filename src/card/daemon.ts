// From Sanite (https://github.com/anasmidoul/sanite, src/daemon.ts, MIT, same author), much shorter.
import { chmodSync, existsSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { Chrome } from "./chrome.js";
import type { Options } from "./config.js";
import { codeOf, type ErrorCode, VialoError } from "./errors.js";
import { claim, cleanLeftovers, destroy, readOwner, socketPath } from "./files.js";
import { type PageView, Portal, type PortalCommand, type Reader, type Wait } from "./portal.js";
import { type Goal, isGoal } from "../regions/card-sites.js";

/** What the socket accepts, one line each, with "ai " in front if an AI asks. */
export type Line = `${"" | "ai "}${"status" | "window" | "close" | "page" | Wait | `go ${Goal}` | `press ${number} ${string}` | `fill${"" | "-yes"} ${number} ${string} ${string}`}`;
/** Words to write, on one line. */
export const cleanWords = (text: string) => text.replace(/[\p{C}\s]+/gu, " ").trim();
export const isWords = (text: string) => text !== "" && text.length <= 200 && text === cleanWords(text);
export function parse(text: string): PortalCommand | "status" | "window" | "close" | undefined {
  if (text === "status" || text === "window" || text === "close") return text;
  if (text === "page") return { do: "page" };
  if (text === "turn" || text === "move") return { do: "page", wait: text };
  const [, verb, rest = ""] = /^(go|press|fill|fill-yes) (.*)$/.exec(text) ?? [];
  if (verb === "go") return isGoal(rest) ? { do: "go", goal: rest } : undefined;
  const [, number, stamp, more] = /^([1-9]\d{0,3}) ([0-9a-f]{16}|last)(?: (.*))?$/.exec(rest) ?? [];
  if (!number || !stamp) return undefined;
  if (verb === "press") return more === undefined || more === "yes" ? { do: "press", number: Number(number), stamp, yes: more === "yes" } : undefined;
  return more && isWords(more) ? { do: "fill", number: Number(number), stamp, value: more, yes: verb === "fill-yes" } : undefined;
}

export interface Status { card: string; goal: Goal; /** False: the rider still signs in. */ ready: boolean; ai: boolean; version: string; builtAt: number }
export type Reply = { ok: true; data?: unknown } | { ok: false; error: ErrorCode };

/** The background process: owns Chrome, its profile and the socket, for one card. It ends with the window. */
export async function runDaemon(options: Options, card: string, first: Goal, ai: boolean): Promise<void> {
  process.umask(0o077);
  const site = options.sites[card];
  const started = Date.now();
  let lastUse = started;
  let goal = first;
  let dir: string | undefined, chrome: Chrome | undefined, portal: Portal | undefined, server: Server | undefined;
  let ready = false;
  let running: Promise<unknown> | undefined, ending: Promise<void> | undefined, leaving: Promise<{ signedOut: boolean | null }> | undefined;
  const farewells: ((clean: boolean) => Promise<void>)[] = [];

  /** Chrome exits, the folder is deleted, and only then the last answers are sent. */
  const end = (last?: (clean: boolean) => Promise<void>) => {
    if (last) farewells.push(last);
    return (ending ??= (async () => {
      // If the folder was deleted by hand, a newer session can have that name now.
      const replaced = () => dir !== undefined && ![process.pid, undefined].includes(readOwner(dir)?.pid);
      if (!replaced()) server?.close();
      portal?.cancel();
      await chrome?.close().catch(() => {});
      const clean = !dir || replaced() || (await destroy(dir).then(() => true, () => false));
      await Promise.all(farewells.map((f) => f(clean)));
      process.exit(0);
    })());
  };
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, () => void end());
  // Nothing is logged: an unexpected message could quote the page.
  process.on("uncaughtException", () => void end());
  process.on("unhandledRejection", () => void end());

  // Wall-clock time, so that time asleep counts too.
  const overLimit = () => Date.now() - started > options.totalMs || (!running && Date.now() - lastUse > options.idleMs);
  const reply = (message: Reply) => { if (process.connected) process.send!(message, () => {}); };

  /** One command at a time. The caller going away stops it. */
  async function exclusive<T>(job: (portal: Portal) => Promise<T>): Promise<T> {
    if (running) throw new VialoError("busy");
    if (!portal || ending) throw new VialoError("closed");
    const active = portal;
    active.cancelled = false;
    const work = job(active);
    running = work;
    try {
      return await work;
    } catch (error) {
      if (["blocked", "pressed_unknown", "several_tabs", "not_there", "rider_only", "rider_types"].includes(codeOf(error))) await active.show(); // These send the rider to the window.
      throw error;
    } finally {
      await active.release().catch(() => {});
      running = undefined;
      lastUse = Date.now();
    }
  }

  async function handle(line: string): Promise<unknown> {
    const reader: Reader = line.startsWith("ai ") ? "ai" : "person";
    const command = parse(line.replace(/^ai /, ""))!;
    if (command === "status") return { card, goal, ready, ai, version: options.version, builtAt: options.builtAt } satisfies Status;
    if (reader === "ai" && !ai) throw new VialoError("not_yours");
    if (command === "close") return (leaving ??= signOut());
    if (leaving) throw new VialoError("closed");
    if (command === "window") { lastUse = Date.now(); return portal!.show(); }
    return exclusive(async (p): Promise<PageView> => {
      const waits = command.do === "page" && command.wait !== undefined;
      if (!ready && !waits) { await p.start(); ready = true; }
      const view = await p.run(command, reader);
      if (!view.still) ready = true;
      if (command.do === "go") goal = command.goal;
      return view;
    });
  }

  async function signOut(): Promise<{ signedOut: boolean | null }> {
    while (running) {
      portal?.cancel();
      await new Promise((r) => { setTimeout(r, 50); });
    }
    if (!ready) return { signedOut: null };
    // Whatever state the page is in, this must reach the end, where Chrome is closed.
    const tooLong = new Promise<false>((r) => { setTimeout(r, 20_000, false); });
    const signedOut = await Promise.race([exclusive((p) => p.signOut()).catch(() => false), tooLong]);
    return { signedOut: signedOut || (site!.signIn ? false : null) };
  }

  function serve(socket: Socket) {
    let input = "", owns = false;
    socket.setEncoding("utf8");
    socket.on("error", () => {});
    socket.on("close", () => { if (owns) portal?.cancel(); });
    socket.on("data", async (chunk: string) => {
      input += chunk;
      const [line, ...more] = input.split("\n") as [string, ...string[]];
      if (line.length > 300) return socket.destroy();
      if (!more.length) return;
      socket.removeAllListeners("data").resume();
      const command = parse(line.replace(/^ai /, ""));
      if (more.join("\n") || !command) return socket.destroy();
      const reads = typeof command === "object";
      while (reads && running && portal?.cancelled) await new Promise((r) => { setTimeout(r, 50); }); // It is about to end.
      if (socket.destroyed) return;
      owns = reads && !running;
      let result: Reply;
      try {
        if (overLimit()) throw new VialoError("closed"); // After a sleep, this can come before the timer.
        result = { ok: true, data: await handle(line) };
      } catch (error) {
        // That a button was pressed says more than that the window was closed.
        result = { ok: false, error: (ending || leaving) && codeOf(error) !== "pressed_unknown" ? "closed" : codeOf(error) };
      }
      owns = false;
      const send = () => new Promise<void>((resolve) => { socket.once("close", () => resolve()).end(JSON.stringify(result)); setTimeout(resolve, 1000); });
      if (!(command === "close" && result.ok) && !(!result.ok && result.error === "closed")) return void send();
      if (leaving) await leaving.catch(() => {}); // Another command, cut short by a close, must not end Chrome before the site has signed out.
      await end((clean) => {
        if (!clean) result = { ok: false, error: "not_deleted" };
        return send();
      });
    });
  }

  try {
    if (!site) throw new VialoError("no_card");
    const start = site[goal];
    if (!start) throw new VialoError("no_page");
    while (!dir) {
      await cleanLeftovers(options.base);
      try {
        dir = claim(options.base);
      } catch (error) {
        // A session without a socket is starting or closing. Give a closing one time to finish.
        if (codeOf(error) !== "already_open" || existsSync(socketPath(options.base)) || Date.now() - started > 12_000) throw error;
        await new Promise((r) => { setTimeout(r, 200); });
      }
    }
    chrome = Chrome.launch(options, dir, start);
    await chrome.started(options.loadMs);
    chrome.place("front");
    portal = new Portal(chrome, options, site, goal);
    void chrome.exited.then(() => end());
    server = createServer(serve);
    await new Promise<void>((resolve, reject) => { server!.once("error", reject).listen(socketPath(options.base), resolve); });
    chmodSync(socketPath(options.base), 0o600);
  } catch (error) {
    reply({ ok: false, error: codeOf(error) });
    return end();
  }

  setInterval(() => {
    if (overLimit() || readOwner(dir!)?.pid !== process.pid) return void end();
    // On a Mac, Chrome goes on without a window, still signed in.
    if (running) return;
    chrome!.send("Target.getTargets").then(({ targetInfos }) => { if (!running && !targetInfos.some((t: { type: string }) => t.type === "page")) void end(); }, () => {});
  }, Math.min(5000, options.idleMs / 4));

  reply({ ok: true });
  if (process.connected) process.disconnect();
}
