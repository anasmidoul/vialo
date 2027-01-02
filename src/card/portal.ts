// The engine of Sanite (https://github.com/anasmidoul/sanite, src/portal.ts, MIT, same author), for the sites of transport cards.
import { createHash } from "node:crypto";
import { type Chrome, ProtocolError } from "./chrome.js";
import type { Options } from "./config.js";
import { type ErrorCode, VialoError } from "./errors.js";
import type { Control, Look, PageQuery, PageWords, Pressed } from "./look.js";
import { isPersonalNumber, isRiders, keepsCard, plainWords, risk, riskyChoice, showsSavedCard } from "./risk.js";
import { type Goal, needsAccount, type Site } from "../regions/card-sites.js";

/** A page as the rider would see it. "yes" and "never": the numbers of the buttons that need a yes, and of those that are the rider's. */
export interface PageView {
  readAt: string;
  /** Names exactly this page as it is now. A number counts only together with it. */
  stamp: string;
  host: string; title: string; lines: string[];
  /** Of each button, in the order of their numbers. */ names: string[];
  yes: number[]; never: number[];
  /** What the page turned out to be, if it is none that Vialo reads: another site (usually the bank's), a sign-in, or a form for a bank card. */
  rider: "other site" | "sign-in" | "bank card" | null;
  /** It was still loading when Vialo stopped waiting. */ loading: boolean;
  more: boolean;
  /** Parts of the page that come from another site, by its name. */ elsewhere: string[];
  /** It was still the rider's turn when Vialo stopped waiting. */ still: boolean;
  /** A question of the browser itself. The page waits for it. */ question: boolean;
  /** The press opened that other site in a tab of its own. */ away: string | null;
  /** A button that can change or order something was pressed just before. */ changed: boolean;
  /** A document opened, or a file was saved: Vialo does not read it. */ document: boolean;
}

/**
 * "turn": first waits while the window is at something that only the rider does: signing in, paying, a check for people.
 * "move": also until the page says something else than it did, for what the rider types or presses there.
 */
export type Wait = "turn" | "move";
export type PortalCommand = { do: "go"; goal: Goal } | { do: "page"; wait?: Wait } | { do: "press"; number: number; stamp: string; yes: boolean } | { do: "fill"; number: number; stamp: string; value: string; yes: boolean };
/** Who reads the answer. An AI can repeat a call by itself, so it gets no second press. */
export type Reader = "person" | "ai";

// Not a plain import: page.ts is compiled apart, with the types of a browser.
const { page } = (await import(new URL("./page.js", import.meta.url).href)) as { page: (q: PageQuery, words: PageWords) => unknown };

const LOG_OUT = /^(cerrar|cierra|pechar|tancar?|finalizar|terminar)( la| mi| tu)? sess?ion?$|^(descon+ecta(r|t|te|rse)?|descon+exi(on|o)|salir|sair|sortir|surt|log ?out|sign out|itxi saioa|saioa itxi|amaitu saioa|irten)$/;
/** A button that starts a sign-in, and words that ask for a part of one. */
const SIGN_IN = /^((iniciar?|inicie) (la |tu )?(sesion|sessio)\b.*|entrar?|acceder|accedir|accede(ix)?|acceso|acces|identific(arse|ate|at|a t)|log ?in|sign ?in|saioa hasi|sartu)$/;
const ASKS = /\b(contrasen\w*|contrasinal|pasahitza|password|(iniciar?|inicie|inicio de|inici de) (la |tu )?(sesion|sessio)|(codigo|codi|kode\w*|code) (.{0,30} )?(verifica\w*|sms|correo|correu|e?mail|movil|mobil|telefon\w*)|verification code)\b/;
/** A page between the password and the account, such as one for a code or for a new password. */
const signsIn = (look: Look) => [look.title, ...look.controls.map((c) => c.name)].some((name) => SIGN_IN.test(plainWords(name))) || (look.controls.some((c) => c.kind === "field") && [look.title, ...look.lines].some((l) => ASKS.test(plainWords(l))));
const signsOut = (look: Look) => look.controls.some((c) => !c.off && !c.outside && LOG_OUT.test(plainWords(c.name)));
const DOOR = /^[^?#]*\/[^/?#]*(log-?in|sign-?in|autentica)/i;
/** What a page says, without what its fields hold. */
const words = (look: Look) => look.lines.map((l) => l.replace(/\[\d+: [^\]]*\]/g, "")).join("\n");
/** Nothing was pressed after all. */
const NOT_SENT: ErrorCode[] = ["view_changed", "rider_only", "not_pressed"];
/** Its words must not look like a number of the tool. */
const said = (message: string) => message.split("\n").filter(Boolean).map((l) => l.replace(/\[(?=\s*\d+\s*:)/g, "("));
const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

type Place = { at: "moving" | "in" | "away" | "closed"; host: string };
/** "outside": this tab shows a site that is not the operator's. Nothing of it is read. */
type Seen = Look & { outside?: true };
const NOTHING: Look = { stamp: "", title: "", lines: [], controls: [], loading: false, login: false, bank: false, captcha: false, pdf: false, elsewhere: [], pictures: 0, front: null, more: false };

/** Drives the window of one operator's site. It knows nothing about cards: it reads what is on screen and presses what the rider chose. */
export class Portal {
  #chrome: Chrome;
  #options: Options;
  #site: Site;
  /** The tab that the rider started in, the one in use, and another site that a press opened. */
  #home: string | undefined;
  #tab: string | undefined;
  #away: { id: string; host: string } | undefined;
  #session: string | undefined;
  #world: number | undefined;
  /** What was pressed after a yes, and on which page. */
  #pressed = new Set<string>();
  /** The page that each of them was shown last. */
  #shown: Record<Reader, string> = { person: "", ai: "" };
  /** The address at which each tab of the operator was shown last: at another one there is something new, such as the way back from the bank. */
  #seen = new Map<string, string>();
  #goal: Goal;
  /** The rider still has to sign in, and whether they were seen doing it: only after that can a page without a sign-in be the account. */
  #signing: boolean;
  #met = false;
  /** How many of the site's buttons that lead to the sign-in form are done with. */
  #entered = 0;
  /** The form of the first page was seen, or Vialo has loaded that page once more for it. */
  #formed = false;
  /** The rider was at an address of a sign-in, whose form can stand in a part that is not read. */
  #door = false;
  /** The buttons that each of them was shown last. */
  #buttons: Record<Reader, Control[]> = { person: [], ai: [] };
  /** Where an AI looked last, and what that page said. */
  #read = "";
  /** What the site said in a notice of the browser itself, since the last answer. */
  #notices: string[] = [];
  cancelled = false;

  constructor(chrome: Chrome, options: Options, site: Site, goal: Goal) {
    this.#goal = goal;
    this.#chrome = chrome;
    this.#options = options;
    this.#site = site;
    this.#signing = needsAccount(site, goal);
  }

  cancel(): void {
    this.cancelled = true;
    this.#chrome.abort();
  }

  #placeOf(address: string): Place {
    if (!address || address === "about:blank") return { at: "moving", host: "" };
    let url: URL;
    try { url = new URL(address.replace(/^blob:/, "")); } catch { return { at: "away", host: "" }; }
    if (/^(chrome|about|devtools):/.test(url.protocol)) return { at: "moving", host: "" }; // An empty new tab.
    const { host } = url;
    const ours = this.#site.hosts.some((h) => (h.startsWith(".") ? host === h.slice(1) || host.endsWith(h) : host === h));
    return { at: ours && (url.protocol === "https:" || this.#site.http) ? "in" : "away", host };
  }

  async #tabs(): Promise<{ id: string; url: string; place: Place }[]> {
    const { targetInfos } = await this.#chrome.send("Target.getTargets");
    return (targetInfos as { targetId: string; type: string; url: string }[]).filter((t) => t.type === "page").map((t) => ({ id: t.targetId, url: t.url, place: this.#placeOf(t.url) }));
  }

  /** First contact with the window, for a page that is open to anybody or once the rider says that they are in. */
  async start(): Promise<void> {
    let tabs = await this.#tabs();
    for (const end = Date.now() + this.#options.loadMs; Date.now() < end && !tabs.some((t) => t.place.at === "in") && tabs.length; tabs = await this.#tabs()) {
      if (tabs.every((t) => t.place.at === "away") && Date.now() > end - this.#options.loadMs + this.#options.detourMs) break;
      await sleep(200);
    }
    if (!tabs.length) throw new VialoError("closed");
    const found = tabs.filter((t) => t.place.at === "in");
    if (found.length > 1) throw new VialoError("several_tabs");
    if (!found.length) throw new VialoError("not_there");
    this.#tab = this.#home = found[0]!.id;
  }

  /** Brings the window in front, with the bank's tab if there is one. */
  async show(): Promise<void> {
    const targetId = this.#away?.id ?? this.#tab;
    if (targetId) await this.#chrome.send("Target.activateTarget", { targetId }).catch(() => {});
    this.#chrome.place("front");
  }

  /** Between commands Vialo is not attached, unless the browser itself asks something: only who is attached can answer. */
  async release(): Promise<void> { if (!this.#chrome.dialog) await this.#detach(); }

  /** The tab to go on from: the first one, or if it was closed or is on another site, one of the operator. */
  async #left(): Promise<string> {
    const tabs = await this.#tabs();
    const home = tabs.find((t) => t.id === this.#home);
    const tab = (home?.place.at === "away" ? undefined : home) ?? tabs.find((t) => t.place.at === "in") ?? home ?? tabs[0];
    if (!tab) throw new VialoError("closed");
    return tab.id;
  }

  /** The rider can press "pay" in the window, and that can open a tab: the bank's, or the operator's when it comes back from there. */
  async #follow(): Promise<void> {
    this.#away = undefined;
    if (this.#chrome.dialog) return;
    const others = (await this.#tabs()).filter((t) => t.id !== this.#tab);
    const back = others.find((t) => t.place.at === "in" && this.#seen.get(t.id) !== t.url);
    if (back) { this.#seen.set(back.id, back.url); return this.#use(back.id); }
    const away = others.find((t) => t.place.at === "away");
    if (away) this.#away = { id: away.id, host: away.place.host };
  }

  /**
   * Waits for the rider. While they sign in, of the pages in between only whether they still belong to that is looked at, and nothing is scrolled or answered for them.
   * False: it is still their turn. Then the next answer goes on waiting.
   */
  async #turn(wait: Wait, reader: Reader): Promise<boolean> {
    let waited = false, last = "", since = 0;
    const done = (look: Look, url: string) => {
      if (this.#signing) return signsOut(look) || (this.#met && !signsIn(look));
      if (this.#away && look.stamp === this.#shown[reader]) return false; // The bank has a tab of its own.
      return wait === "turn" || `${url}\n${words(look)}` !== this.#read;
    };
    for (const end = Date.now() + this.#options.riderMs; ; await sleep(300)) {
      if (this.cancelled) throw new VialoError("cancelled");
      if (this.#tab && !this.#signing) await this.#follow();
      const tabs = await this.#tabs();
      if (!tabs.length) throw new VialoError("closed");
      const own = tabs.find((t) => t.id === this.#tab);
      const tab = own && (own.place.at !== "away" || !this.#signing) ? own : (tabs.find((t) => t.place.at === "in") ?? own ?? tabs[0]!);
      this.#home ??= tab.id;
      await this.#use(tab.id);
      if (this.#chrome.dialog && !this.#signing) return true; // The answer shows its question.
      const look = this.#chrome.dialog || tab.place.at !== "in" ? undefined : await this.#ask<Look>({ op: "look" });
      if (look?.login) this.#signing = true;
      if (look?.login || look?.bank || look?.captcha || tab.place.at === "away") {
        if (!look?.captcha) this.#met = true;
        last = "";
      } else if (look) {
        if (DOOR.test(tab.url)) this.#door = true;
        else if (this.#door) this.#met = true;
        if (look.stamp !== last) { last = look.stamp; since = Date.now(); }
        // After a wait, the page that comes must stand still first: a sign-in form can come later than the rest of its page.
        const stands = look.lines.length > 0 && !look.loading && Date.now() - since > this.#options.quietMs;
        if (stands && this.#signing && !this.#met) {
          const names = this.#site.enter ?? [];
          const next = names.findIndex((name, i) => i >= this.#entered && look.controls.some((c) => c.name === name && !c.off && !c.outside));
          if (next >= 0) {
            this.#entered = next + 1;
            await this.#ask({ op: "press", stamp: look.stamp, number: look.controls.find((c) => c.name === names[next] && !c.off && !c.outside)!.number, over: true });
            last = "";
          }
        }
        if ((stands || (!waited && !this.#signing)) && done(look, tab.url)) {
          // The rest is for the AI, so the window goes out of the rider's way. show() brings it back.
          if (this.#signing && reader === "ai") this.#chrome.place("hide");
          this.#signing = false;
          return true;
        }
      }
      waited = true;
      if (Date.now() > end) return false;
    }
  }

  async #detach(): Promise<void> {
    const sessionId = this.#session;
    this.#session = this.#world = undefined;
    this.#chrome.running.clear();
    if (sessionId) await this.#chrome.send("Target.detachFromTarget", { sessionId }).catch(() => {});
  }

  async #use(tab: string | undefined): Promise<void> {
    if (tab === this.#tab) return;
    await this.#detach();
    this.#tab = tab;
  }

  async #attach(): Promise<void> {
    if (this.#session) return;
    this.#session = (await this.#chrome.send("Target.attachToTarget", { targetId: this.#tab, flatten: true })).sessionId as string;
    await this.#chrome.send("Emulation.setFocusEmulationEnabled", { enabled: true }, this.#session);
    await this.#chrome.send("Page.enable", {}, this.#session);
    await this.#chrome.send("Network.enable", { maxTotalBufferSize: 0, maxResourceBufferSize: 0 }, this.#session);
    await this.#chrome.send("Browser.setDownloadBehavior", { behavior: "default", eventsEnabled: true });
  }

  async #place(): Promise<Place> {
    try {
      const { targetInfo } = await this.#chrome.send("Target.getTargetInfo", { targetId: this.#tab });
      return this.#placeOf(targetInfo.url);
    } catch (error) {
      if (error instanceof ProtocolError) return { at: "closed", host: "" };
      throw error;
    }
  }

  /** Runs one query in the page. Undefined: the page was moving, or the browser itself asks something. */
  async #ask<T>(query: PageQuery): Promise<T | undefined> {
    try {
      await this.#attach();
      this.#world ??= (await this.#chrome.send("Page.createIsolatedWorld", { frameId: this.#tab, worldName: "vialo" }, this.#session)).executionContextId as number;
      const words: PageWords = { hosts: this.#site.hosts, open: !needsAccount(this.#site, this.#goal) };
      // Some builders wrap every function in a helper of this name, which the page does not have.
      const expression = `(() => { const __name = (f) => f; return (${page.toString()})(${JSON.stringify(query)},${JSON.stringify(words)}); })()`;
      const asked = new Promise<undefined>((resolve) => { this.#chrome.onDialog = () => resolve(undefined); });
      const run = this.#chrome.send("Runtime.evaluate", { expression, contextId: this.#world, returnByValue: true, awaitPromise: true, userGesture: query.op === "press" }, this.#session);
      run.catch(() => {});
      const answer = await Promise.race([run, asked]);
      if (!answer) return undefined;
      const value = answer.result?.value;
      if (value?.translated) throw new VialoError("temporary");
      if (!answer.exceptionDetails && value && !value.gone) return value as T;
    } catch (error) {
      if (!(error instanceof ProtocolError)) throw error;
    }
    this.#world = undefined;
    return undefined;
  }

  /** What the browser itself asks, as a small page of its own. */
  #question(): Look | undefined {
    const { dialog } = this.#chrome;
    if (!dialog) return undefined;
    const button = (number: number, name: string): Control => ({ number, name, hint: "", kind: "button", off: false, toggle: false, outside: false, barred: false, under: "", acts: false });
    return { ...NOTHING, stamp: createHash("sha256").update(dialog.message).digest("hex").slice(0, 15) + "f", lines: ["The site asks:", ...said(dialog.message), "[1: OK]", "[2: Cancel]"], controls: [button(1, "OK"), button(2, "Cancel")] };
  }

  async #answer(accept: boolean): Promise<void> {
    this.#chrome.dialog = undefined;
    await this.#chrome.send("Page.handleJavaScriptDialog", { accept }, this.#session).catch((error: unknown) => { if (!(error instanceof ProtocolError)) throw error; });
  }

  /**
   * Waits until the page has stood still for a while, with nothing on the network and no sign of loading. Then it goes to the end of the page, for lists that load only what is in sight.
   * If a page never stands still, the answer says so: what is not there may still come.
   */
  async #settle(came = () => false): Promise<Seen | undefined> {
    const begun = Date.now(), end = begun + this.#options.loadMs;
    let last: Look | undefined, since = 0, scrolled = 0, lost: number | undefined;
    for (;;) {
      if (this.cancelled) throw new VialoError("cancelled");
      if (came()) return last;
      const { dialog } = this.#chrome;
      if (dialog?.type === "alert" || dialog?.type === "beforeunload") {
        if (dialog.type === "alert") this.#notices.push(...said(dialog.message));
        await this.#answer(true);
        continue;
      }
      const question = this.#question();
      if (question) return question;
      const { at, host } = await this.#place();
      if (at === "closed") {
        if (this.#tab === this.#home) this.#home = await this.#left();
        await this.#use(this.#home); // A page can close a tab that it opened.
        continue;
      }
      // A tab that a page of the site opened can stay without an address, and is filled from there.
      const blank = at === "moving" && this.#tab !== this.#home;
      if (at === "in" || blank) {
        lost = undefined;
        let look = await this.#ask<Look>({ op: "look" });
        if (blank && !look?.lines.length) look = undefined;
        if (look?.login || look?.bank) return look;
        if (look) {
          if (look.stamp !== last?.stamp) since = Date.now();
          last = look;
          const running = [...this.#chrome.running.values()];
          const quiet = Math.min(Date.now() - since, Date.now() - this.#chrome.lastRequest);
          const slow = running.every((r) => Date.now() - r.since > this.#options.slowMs);
          const idle = slow && Date.now() - Math.max(begun, this.#chrome.lastRequest) > this.#options.idleMsOfNet;
          // A page without a word is one whose program has not drawn it yet.
          if ((!look.loading && look.lines.length && slow && quiet > this.#options.quietMs) || idle) {
            if (running.length) return { ...look, loading: true };
            if (look.pdf || look.captcha || scrolled === look.lines.length || !(await this.#ask<{ moved: boolean }>({ op: "scroll" }))?.moved) return look;
            scrolled = look.lines.length;
            since = Date.now();
          }
        }
      } else if (at === "away") {
        await this.#detach();
        lost ??= Date.now();
        // A site can pass through another one for a moment, on the way to the bank and back.
        if (Date.now() - lost > this.#options.detourMs) return { ...NOTHING, stamp: "outside", outside: true, elsewhere: [host] };
      }
      if (Date.now() > end) {
        if (last) return { ...last, loading: true };
        throw new VialoError("temporary");
      }
      await sleep(200);
    }
  }

  /** The same, where nothing cuts the wait short. */
  async #stand(): Promise<Seen> { return (await this.#settle())!; }

  /** The first page, loaded once more if it came without its form. Never later: that could throw away what the rider typed. */
  async #whole(): Promise<Seen> {
    const look = await this.#stand();
    const { form } = this.#site;
    if (!form || this.#formed || look.outside || look.login || look.bank || look.captcha || this.#chrome.dialog) return look;
    this.#formed = true;
    if (look.controls.some((c) => c.kind === "field" && c.name.includes(form))) return look;
    await this.#load(this.#site[this.#goal]!);
    return this.#stand();
  }

  async #load(url: string): Promise<void> {
    await this.#attach();
    try {
      const { errorText } = await this.#chrome.send("Page.navigate", { url }, this.#session);
      if (errorText) throw new VialoError("temporary");
    } catch (error) {
      throw error instanceof ProtocolError ? new VialoError("closed") : error;
    }
    this.#world = undefined;
    this.#chrome.lastRequest = Date.now();
  }

  #risk(control: Control, lines: string[]) {
    if (this.#chrome.dialog) return control.number !== 1 ? "free" : isRiders(lines.join(" ")) || showsSavedCard(lines) ? "never" : "yes";
    const saved = showsSavedCard(lines);
    const level = risk(control, this.#goal === "see" && !saved);
    return level === "yes" && control.kind !== "choice" && saved ? "never" : level;
  }

  /** "settled": the page, if it has only just stood still. */
  async #view(reader: Reader, { changed = false, document = false, still = false, settled }: { changed?: boolean; document?: boolean; still?: boolean; settled?: Seen | undefined } = {}): Promise<PageView> {
    const look = settled ?? (await this.#whole());
    const rider = look.outside ? "other site" : look.login ? "sign-in" : look.bank ? "bank card" : null;
    if (rider) this.#away = undefined; // It is this tab that the rider needs in front.
    const away = this.#away?.host ?? null;
    if (look.captcha && !changed) throw new VialoError("blocked");
    if ((rider || away || look.captcha) && !still) await this.show(); // After a wait it was in front already, and the rider may be looking up their password.
    this.#shown[reader] = look.stamp;
    this.#buttons[reader] = look.controls;
    if (!look.outside) for (const t of await this.#tabs()) if (t.id === this.#tab) { this.#seen.set(t.id, t.url); if (reader === "ai") this.#read = `${t.url}\n${words(look)}`; }
    const notices = this.#notices.splice(0);
    const of = (level: string) => look.controls.filter((c) => this.#risk(c, look.lines) === level).map((c) => c.number);
    return {
      readAt: new Date().toISOString(), stamp: look.stamp, host: look.outside ? look.elsewhere[0]! : (await this.#place()).host, title: look.title,
      lines: [...(notices.length ? ["== The site said ==", ...notices, "== The page =="] : []), ...look.lines], names: look.controls.map((c) => c.name + c.hint), yes: of("yes"), never: of("never"),
      rider, still, loading: look.loading, more: look.more, elsewhere: look.outside ? [] : look.elsewhere, question: Boolean(this.#chrome.dialog), away, changed, document: document || look.pdf || look.pictures > 0,
    };
  }

  async run(command: PortalCommand, reader: Reader): Promise<PageView> {
    if (command.do === "go") return this.#go(command.goal, reader);
    if (command.do === "page") {
      const still = command.wait ? !(await this.#turn(command.wait, reader)) : false;
      if (!command.wait || (still && !this.#signing)) await this.#follow();
      return this.#view(reader, { still });
    }
    let { number } = command;
    let stamp = command.stamp === "last" ? this.#shown[reader] : command.stamp;
    // The very page that was read has stood still already.
    const now = this.#chrome.dialog ? undefined : await this.#ask<Look>({ op: "look" });
    const look = now?.stamp === stamp ? now : await this.#stand();
    if (look.stamp !== stamp) {
      // A banner that moves makes it another page all the time. What only shows something is pressed all the same, if it is there once and was there once.
      const was = stamp === this.#shown[reader] ? this.#buttons[reader][number - 1] : undefined;
      const same = (c: Control) => was !== undefined && c.name === was.name && c.hint === was.hint && c.kind === was.kind && c.under === was.under;
      const now = look.controls.filter(same);
      if (command.do !== "press" || now.length !== 1 || this.#buttons[reader].filter(same).length !== 1 || this.#risk(now[0]!, look.lines) !== "free") throw new VialoError("view_changed");
      ({ stamp, number } = { stamp: look.stamp, number: now[0]!.number });
    }
    const control = look.controls[number - 1];
    if (!control) throw new VialoError("not_pressed");
    this.#away = undefined;
    const fills = command.do === "fill";
    if (fills && !["field", "choice"].includes(control.kind)) throw new VialoError("not_pressed");
    if (fills && control.kind === "field" && isPersonalNumber(command.value)) throw new VialoError("rider_types");
    const level = this.#risk(control, look.lines);
    if (level === "never" || (fills && control.kind === "choice" && keepsCard(command.value))) throw new VialoError("rider_only");
    const sure = level === "yes" || (fills && control.kind === "choice" && riskyChoice(command.value));
    if (sure && !command.yes) throw new VialoError("needs_yes");
    const once = `${stamp} ${number}${fills ? ` ${command.value}` : ""}`;
    const before = this.#pressed.has(once);
    if (sure && before && reader === "ai") throw new VialoError("pressed_before");
    // Noted before it is sent: a page can hang and still have sent it.
    if (sure) this.#pressed.add(once);
    try {
      if (!fills) return await this.#view(reader, { changed: sure, ...(await this.#press(stamp, number)) });
      this.#pressedOr(await this.#ask<Pressed>({ op: "fill", stamp, number, value: command.value }));
      return await this.#view(reader, { changed: sure });
    } catch (error) {
      const sent = !(error instanceof VialoError && NOT_SENT.includes(error.code));
      if (sure && !sent && !before) this.#pressed.delete(once);
      // Whatever goes wrong after such a press, the answer must say that it was pressed.
      throw sure && sent ? new VialoError("pressed_unknown") : error;
    }
  }

  /** No answer means that the page moved on at once, which a press can do. */
  #pressedOr(result: Pressed | undefined): void {
    if (!result || result.pressed) return;
    throw new VialoError(result.why === "changed" ? "view_changed" : result.why === "refused" ? "rider_only" : "not_pressed");
  }

  /** Presses once, and follows the tab that it opens. "document": a file came. */
  async #press(stamp: string, number: number): Promise<{ document: boolean; settled?: Seen | undefined }> {
    const files = this.#chrome.files;
    const came = () => this.#chrome.files > files;
    const tabs = new Set((await this.#tabs()).map((t) => t.id));
    if (this.#chrome.dialog) await this.#answer(number === 1);
    else this.#pressedOr(await this.#ask<Pressed>({ op: "press", stamp, number }));
    this.#chrome.lastRequest = Date.now();
    // A file or a tab can take a moment to appear.
    for (const end = Date.now() + this.#options.quietMs; Date.now() < end && !this.#chrome.dialog && !came(); ) await sleep(100);
    if (this.#chrome.dialog || came()) return { document: came() };
    let settled = await this.#settle(came);
    const now = await this.#tabs();
    const added = now.filter((t) => !tabs.has(t.id)).at(-1);
    if (this.#chrome.dialog || came()) return { document: came() };
    if (!added) return { document: false, settled };
    // The page that opened it can move on too, and is not what the rider waits for.
    for (const t of now) if (t.id === this.#tab) this.#seen.set(t.id, t.url);
    const from = this.#tab;
    await this.#use(added.id);
    settled = await this.#settle(came);
    // Another site in a tab of its own is for the rider. The operator's page is still there.
    if (!settled?.outside) return { document: came(), settled: came() || this.#chrome.dialog ? undefined : settled };
    this.#away = { id: added.id, host: settled.elsewhere[0]! };
    await this.#use(from);
    return { document: came() };
  }

  /** Opens the page where the card is seen, or where it is topped up. */
  async #go(goal: Goal, reader: Reader): Promise<PageView> {
    const url = this.#site[goal];
    if (!url) throw new VialoError("no_page");
    if (this.#chrome.dialog) await this.#answer(false);
    await this.#use((this.#home = await this.#left()));
    // At the bank, proving who they are, or filling in a bank card: leaving that page would break off what the rider does there.
    // Not on the pages that this opens itself: some ask for the secret code of the transport card, and look the same.
    const here = (await this.#tabs()).find((t) => t.id === this.#home);
    if (here?.place.at === "away" || (here?.place.at === "in" && ![this.#site.see, this.#site.topUp].includes(here.url) && (await this.#ask<Look>({ op: "look" }))?.bank)) return this.#view(reader);
    this.#away = undefined;
    this.#signing = false; // If the page asks for it after all, the next wait sees that.
    this.#goal = goal;
    await this.#load(url);
    return this.#view(reader);
  }

  /** Presses the site's own button for it, if one is in sight. False: that is not certain, and closing Chrome deletes the sign-in from this computer all the same. */
  async signOut(): Promise<boolean> {
    if (this.#chrome.dialog) await this.#answer(false);
    let look: Seen | undefined, button: Control | undefined;
    const find = async (now?: Look) => {
      look = now ?? (await this.#stand());
      button = look.controls.find((c) => !c.off && !c.outside && LOG_OUT.test(plainWords(c.name)));
    };
    const url = needsAccount(this.#site, this.#goal) && this.#site[this.#goal];
    // First the tab in use.
    for (const { id } of (await this.#tabs()).filter((t) => t.place.at === "in").sort((a, b) => Number(b.id === this.#tab) - Number(a.id === this.#tab))) {
      await this.#use(id);
      // The rider waits for this: a page without the button is only waited for if there is no other place to look.
      await find(url ? await this.#ask<Look>({ op: "look" }) : undefined);
      if (button) break;
    }
    // Some pages behind the first one have no such button.
    if (look && !button && !look.login && !look.outside && url) {
      await this.#attach();
      await this.#chrome.send("Page.navigate", { url }, this.#session);
      this.#world = undefined;
      this.#chrome.lastRequest = Date.now();
      await find();
      if (look.login) return true;
    }
    if (!look || !button) return false;
    await this.#ask({ op: "press", stamp: look.stamp, number: button.number });
    this.#chrome.lastRequest = Date.now();
    await sleep(this.#options.quietMs);
    if (this.#chrome.dialog) await this.#answer(true); // "Are you sure?"
    const after = await this.#stand();
    return !this.#chrome.dialog && (after.login || Boolean(after.outside) || !after.controls.some((c) => LOG_OUT.test(plainWords(c.name))));
  }
}
