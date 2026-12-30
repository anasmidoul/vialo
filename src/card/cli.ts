import { createInterface } from "node:readline/promises";
import { cardsById, describe, findCards } from "../mcp/tools/cards.js";
import type { TransportCard } from "../regions/cards.js";
import { ask, askPage, openWindow, statusOf } from "./ask.js";
import type { Options } from "./config.js";
import { cleanWords, isWords, type Line } from "./daemon.js";
import { codeOf, ERRORS, messageOf, VialoError } from "./errors.js";
import { serve } from "./mcp.js";
import type { PageView } from "./portal.js";
import { clock, pageNotes } from "./render.js";
import { cardOf, type Goal, needsAccount, REFUSED } from "../regions/card-sites.js";

const HELP = `vialo: see and top up your public transport card, from this terminal or from an AI program
Unofficial. You sign in and pay yourself, on the operator's own site.

  vialo card madrid        what Vialo knows of the cards of a city: how they are topped up, and what to do after paying
  vialo open bilbao        opens your card in a Chrome window: balance, trips, expiry. Sign in there yourself
  vialo top-up bilbao      the same, at the page where it is topped up
  vialo page               prints the page that is open, with a number on each button
  vialo press 4            presses button 4. If it can change something, it asks first (or add --yes)
  vialo write 5 20 euros   writes in field 5, or chooses that entry of its list
  vialo window             brings the Chrome window in front
  vialo status             says which card is open
  vialo close              signs out, closes the window and deletes its data

  vialo mcp                for AI programs, which start it by themselves
  vialo open bilbao --ai   lets the AI programs on this computer read and use the card that you open

Vialo never types a password or a card number, and never presses the button that pays.
`;

const out = (text: string) => { process.stdout.write(`${text}\n`); };
const terminal = () => Boolean(process.stdin.isTTY && process.stdout.isTTY);

async function question(text: string): Promise<string> {
  const lines = createInterface({ input: process.stdin, output: process.stdout });
  // Ctrl-C and Ctrl-D end the command, and the card stays open.
  const ended = new Promise<never>((_resolve, reject) => { lines.once("close", () => reject(new VialoError("cancelled"))); });
  try { return (await Promise.race([lines.question(text), ended])).trim(); } finally { ended.catch(() => {}); lines.close(); }
}
const yes = (text: string) => /^(y|yes|s|si|sí|bai)$/i.test(text);

// The page can hold signs that move the cursor of a terminal or turn its text around.
const clean = (text: string) => text.replace(/[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, " ");

function print(view: PageView): void {
  out("");
  if (!view.rider) out([`${view.host}, ${clock(view.readAt)}`, "", ...view.lines, ""].map(clean).join("\n"));
  for (const note of pageNotes(view, "vialo page")) out(clean(`Note: ${note}`));
}

/** Presses or writes. Asks for the yes by itself at a terminal. */
async function act(line: (sure: boolean) => Line, options: Options, sure: boolean): Promise<PageView> {
  try {
    return await askPage(line(sure), options);
  } catch (error) {
    if (codeOf(error) !== "needs_yes" || !terminal()) throw error;
    if (!yes(await question("That can change or order something. Are you sure? (y/n) "))) throw new VialoError("cancelled");
    return askPage(line(true), options);
  }
}

const press = (number: string, options: Options, sure: boolean, stamp = "last") => act((ok) => `press ${Number(number)} ${stamp}${ok ? " yes" : ""}`, options, sure);
const write = (number: string, value: string, options: Options, sure: boolean, stamp = "last") => act((ok) => `fill${ok ? "-yes" : ""} ${Number(number)} ${stamp} ${value}`, options, sure);

/** At a terminal, the numbers go on being asked for. */
async function go(view: PageView, options: Options): Promise<void> {
  print(view);
  while (terminal()) {
    const said = cleanWords(await question("\nNumber to press, or: write 5 20 euros, page, window, close. Enter leaves the card open: ").catch(() => ""));
    if (!said) return;
    const [verb = "", number = "", ...rest] = said.split(" ");
    try {
      if (/^\d{1,4}$/.test(said)) view = await press(said, options, false, view.stamp);
      else if (verb === "write" && /^\d{1,4}$/.test(number) && isWords(rest.join(" "))) view = await write(number, rest.join(" "), options, false, view.stamp);
      else if (said === "page") view = await askPage("page", options);
      else if (said === "window") { await ask("window", options); continue; }
      else if (said === "close") return await close(options);
      else { out("Write one of those."); continue; }
      print(view);
    } catch (error) {
      if (["closed", "no_session"].includes(codeOf(error))) throw error;
      out(messageOf(error));
    }
  }
}

async function close(options: Options): Promise<void> {
  const { signedOut } = (await ask("close", options)) as { signedOut: boolean | null };
  out(`Closed, and its data deleted from this computer.${signedOut === false ? " It is not certain that the site itself signed you out." : ""}`);
}

/** The one card that those words mean. */
async function choose(words: string, goal: Goal, options: Options): Promise<TransportCard> {
  const byId = cardsById(words);
  const all = byId.length ? byId : findCards(words);
  const cards = all.filter((c) => options.sites[c.id]?.[goal]);
  if (cards.length === 1 && (all.length === 1 || !terminal())) return cards[0]!;
  if (!cards.length) throw new VialoError(all.some((c) => REFUSED.has(c.id)) ? "refused_site" : all.some((c) => options.sites[c.id]) ? "no_page" : "no_card");
  out("Which card is yours?\n");
  cards.forEach((c, i) => out(`  ${i + 1}  ${c.name} [${c.id}]: ${c.validOn}`));
  if (!terminal()) { out(`\nWrite its id: vialo ${goal === "see" ? "open" : "top-up"} ${cards[0]!.id}`); throw new VialoError("cancelled"); }
  const card = cards[Number(await question("\nIts number, or Enter if it is none of them: ")) - 1];
  if (!card) throw new VialoError("cancelled");
  return card;
}

async function open(words: string, goal: Goal, ai: boolean, options: Options): Promise<void> {
  const now = await statusOf(options);
  const byId = cardsById(words);
  if (now && (!words || (byId.length ? byId : findCards(words)).some((c) => c.id === now.card))) return go(await askPage(`go ${goal}`, options), options);
  if (now) throw new VialoError("already_open");
  if (!words) throw new VialoError("usage");
  const card = await choose(words, goal, options);
  if (ai) out("An AI program on this computer can now read this card. What it reads goes to the company that runs that AI.");
  await openWindow(options, card.id, goal, ai);
  out(`A Chrome window is open for ${card.name}.`);
  if (goal === "topUp" && card.topUp.after) out(`After paying: ${card.topUp.after}`);
  if (needsAccount(options.sites[card.id]!, goal)) {
    if (!terminal()) return out("Sign in there, and then: vialo page");
    out("Sign in there. The rest comes here by itself. (Ctrl-C stops waiting, and the card stays open.)");
    let view: PageView;
    do view = await askPage("turn", options); while (view.still && view.rider);
    return go(view, options);
  }
  await go(await askPage("page", options), options);
}

export async function run(args: string[], options: Options): Promise<void> {
  const flags = args.filter((a) => a.startsWith("--"));
  const [command = "help", ...rest] = args.filter((a) => !a.startsWith("--"));
  const words = cleanWords(rest.join(" "));
  const allowed: Record<string, string[]> = { open: ["--ai"], "top-up": ["--ai"], press: ["--yes"], write: ["--yes"], help: ["--help"] };
  if (flags.some((f) => !allowed[command]?.includes(f))) throw new VialoError("usage");
  if (command === "help") return out(HELP);
  if (command === "mcp") return serve(options);
  if (command === "card") {
    const byId = cardsById(words);
    const cards = byId.length ? byId : findCards(words);
    if (!cards.length) throw new VialoError("no_card");
    if (cards.length === 1) return out(describe(cards[0]!, () => []));
    return out([...cards.map((c) => `${c.name}: ${c.validOn}\n    vialo card ${c.id}`)].join("\n"));
  }
  if (process.platform === "win32") throw new VialoError("unsupported");
  const [number = "", ...value] = words.split(" ");
  if (command === "open" || command === "top-up") return open(words, command === "open" ? "see" : "topUp", flags.includes("--ai"), options);
  if (command === "page" && !words) return go(await askPage("page", options), options);
  if (command === "press" && /^[1-9]\d{0,3}$/.test(words)) return go(await press(words, options, flags.includes("--yes")), options);
  if (command === "write" && /^[1-9]\d{0,3}$/.test(number) && isWords(value.join(" "))) return go(await write(number, value.join(" "), options, flags.includes("--yes")), options);
  if (command === "window" && !words) return void (await ask("window", options));
  if (command === "close" && !words) return close(options);
  if (command === "status" && !words) {
    const now = await statusOf(options);
    return out(now ? `Open: ${cardOf(now.card)?.name ?? now.card}${now.ready ? "" : ", not read yet: sign in in the Chrome window, and then: vialo page"}${now.ai ? ". AI programs on this computer can use it" : ""}` : "No card is open.");
  }
  throw new VialoError("usage");
}

/** The process ends with the code of what went wrong. */
export async function main(args: string[], options: Options): Promise<void> {
  try {
    await run(args, options);
  } catch (error) {
    process.stderr.write(`${messageOf(error)}\n`);
    process.exitCode = ERRORS[codeOf(error)][0];
  }
}
