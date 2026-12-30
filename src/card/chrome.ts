/* eslint-disable @typescript-eslint/no-explicit-any -- the answers of the browser protocol have no types here */
// From Sanite (https://github.com/anasmidoul/sanite, src/chrome.ts, MIT, same author), without its parts for servers.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import type { Readable, Writable } from "node:stream";
import type { Options } from "./config.js";
import { type ErrorCode, VialoError } from "./errors.js";

/** Brings that Chrome in front of the other programs of a Mac, or hides it, and then the program from before is in front again. It needs no permission. */
const PLACE = `ObjC.import("AppKit");
function run([pid, to]) { const chrome = $.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(pid)); if (chrome.isNil()) return; if (to === "hide") chrome.hide; else { chrome.unhide; chrome.activateWithOptions($.NSApplicationActivateIgnoringOtherApps); } }`;

/** Longest wait for Chrome itself, which can be slow the first time after the computer was turned on. */
const START_MS = 45_000;

/** A minimal Chrome DevTools Protocol client over --remote-debugging-pipe: NUL-separated JSON. No port is opened, so no other program can connect to it. */
export class Chrome {
  readonly process: ChildProcess;
  readonly exited: Promise<void>;
  #next = 1;
  #waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  #buffer: Buffer[] = [];
  /** Longest wait for one answer. */
  #limit = START_MS;
  /** The network requests now running, by the number that Chrome gives them: since when, and for which part of the page. */
  readonly running = new Map<string, { since: number; frame: string }>();
  lastRequest = 0;
  /** How many files the site has given, such as a receipt. */
  files = 0;
  /** A question of the browser itself, such as "Are you sure?", that a page waits for. */
  dialog: { type: string; message: string } | undefined;
  onDialog: (() => void) | undefined;

  private constructor(process: ChildProcess) {
    this.process = process;
    this.exited = new Promise((resolve) => process.once("exit", () => resolve()));
    const gone = () => this.#drop("closed");
    process.once("exit", gone);
    process.on("error", gone);
    this.#out.on("error", gone);
    this.#in.on("error", gone).on("data", (chunk: Buffer) => this.#receive(chunk));
  }

  get #out() { return this.process.stdio[3] as Writable; }
  get #in() { return this.process.stdio[4] as Readable; }

  /** Opens a visible window, with a new and empty profile, at the start page. Then: started(). */
  static launch(options: Options, session: string, start: string): Chrome {
    const binary = options.chrome.find(existsSync);
    if (!binary) throw new VialoError("chrome_missing");
    const profile = `${session}/profile`;
    mkdirSync(`${profile}/Default`, { recursive: true, mode: 0o700 });
    writeFileSync(`${profile}/Default/Preferences`, JSON.stringify({
      credentials_enable_service: false,
      profile: { password_manager_enabled: false },
      autofill: { profile_enabled: false, credit_card_enabled: false },
      translate: { enabled: false },
    }), { mode: 0o600 });
    const child = spawn(binary, [
      `--user-data-dir=${profile}`,
      "--remote-debugging-pipe",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-backgrounding-occluded-windows", // The chat often covers the window while a page loads.
      ...options.chromeArgs,
      start,
    ], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
    return new Chrome(child);
  }

  /** Waits for the first tab. Only from then on is a missing answer the site's fault, and each one may take "limit". */
  async started(limit: number): Promise<void> {
    const end = Date.now() + START_MS;
    try {
      while (!(await this.send("Target.getTargets")).targetInfos.some((t: { type: string }) => t.type === "page")) {
        if (Date.now() > end) throw new VialoError("chrome_missing");
        await new Promise((r) => { setTimeout(r, 100); });
      }
    } catch {
      throw new VialoError("chrome_missing");
    }
    this.#limit = limit;
  }

  /** Without it the window is only behind the others, or still in sight, so nothing waits for it. On Linux the window stays where it is. */
  place(to: "front" | "hide"): void {
    if (process.platform === "darwin") spawn("/usr/bin/osascript", ["-l", "JavaScript", "-e", PLACE, String(this.process.pid), to], { stdio: "ignore" }).on("error", () => {});
  }

  #drop(code: ErrorCode) {
    for (const { reject } of this.#waiting.values()) reject(new VialoError(code));
    this.#waiting.clear();
  }

  /** Stops waiting for every answer still due. */
  abort() { this.#drop("cancelled"); }

  /** Chrome may never answer: a stalled server holds up "navigate", a dead page holds up "evaluate". */
  send(method: string, params: object = {}, sessionId?: string): Promise<any> {
    if (this.process.exitCode !== null || this.process.signalCode !== null) return Promise.reject(new VialoError("closed"));
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { if (this.#waiting.delete(id)) reject(new VialoError("temporary")); }, this.#limit);
      this.#waiting.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
      this.#out.write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
    });
  }

  #receive(chunk: Buffer) {
    let from = 0;
    for (let end = chunk.indexOf(0); end !== -1; end = chunk.indexOf(0, from)) {
      const message = JSON.parse(Buffer.concat([...this.#buffer, chunk.subarray(from, end)]).toString());
      this.#buffer = [];
      from = end + 1;
      // Of the events only numbers, times and the browser's own question are kept: their addresses could hold sign-in codes.
      if (message.method) this.#note(message.method, message.params);
      const waiter = this.#waiting.get(message.id);
      if (!waiter) continue;
      this.#waiting.delete(message.id);
      if (message.error) waiter.reject(new ProtocolError());
      else waiter.resolve(message.result);
    }
    if (from < chunk.length) this.#buffer.push(chunk.subarray(from));
  }

  #note(method: string, params: any) {
    if (method === "Network.requestWillBeSent") {
      // Lines that a page keeps open, and the program of a worker, whose end Chrome tells only to the worker.
      if (/^(EventSource|WebSocket|Ping)$/.test(params.type) || !params.loaderId) return;
      this.running.set(params.requestId, { since: Date.now(), frame: params.frameId });
    } else if (method === "Network.loadingFinished" || method === "Network.loadingFailed") this.running.delete(params.requestId);
    else if (method === "Page.frameNavigated") {
      // Chrome never says what became of the requests of the page before.
      if (!params.frame.parentId) for (const id of this.running.keys()) if (id !== params.frame.loaderId) this.running.delete(id);
      return;
    } else if (method === "Page.frameDetached") {
      // Nor of those of a part that is gone, or that went on as a site of its own.
      for (const [id, { frame }] of this.running) if (frame === params.frameId) this.running.delete(id);
      return;
    } else if (method === "Browser.downloadWillBegin") this.files++;
    else if (method === "Page.javascriptDialogOpening") {
      this.dialog = { type: params.type, message: params.message };
      this.onDialog?.();
      return;
    } else {
      if (method === "Page.javascriptDialogClosed") this.dialog = undefined;
      return;
    }
    this.lastRequest = Date.now();
  }

  /** Closing the pipe makes Chrome exit by itself. Signals are only the fallback. */
  async close(): Promise<void> {
    if (this.process.pid === undefined) return; // It never started, so it never exits.
    this.#out.destroy();
    this.#in.destroy();
    for (const signal of ["SIGTERM", "SIGKILL"] as const) {
      const done = await Promise.race([this.exited.then(() => true), new Promise<false>((r) => { setTimeout(r, 4000, false).unref(); })]);
      if (done) return;
      this.process.kill(signal);
    }
    await this.exited;
  }
}

/** Chrome refused a command, usually because the page moved on. Its own text is dropped: it could quote the page. */
export class ProtocolError extends Error {}
