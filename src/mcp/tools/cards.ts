/**
 * transport_card: where a rider sees and tops up their transport card (src/regions/cards.ts, docs/cards.md).
 * It names official pages and the steps on them. The server never signs in, sees a card or takes a payment: the rider
 * does that on the operator's page, in their own browser. It answers for the whole country, so it needs no store and
 * takes no region (server.ts registers it apart from the timetable tools).
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { CARD_KINDS, CARD_WORDS, CARDS, NATIONAL, type TransportCard } from "../../regions/cards.js";
import { compileVocabulary, isGenericToken, nameTokens } from "../../store/text.js";
import { guarded } from "../respond.js";

const VOCABULARY = compileVocabulary(CARD_WORDS);
// "+" is part of some names: without it, one island's "ten+" card would answer for any "ten trip card".
const words = (s: string) => nameTokens(s.replaceAll("+", "mas"), VOCABULARY).filter((t) => !isGenericToken(t, VOCABULARY));

const INDEX = CARDS.map((card) => ({
  card,
  names: [card.name, ...card.aliases].map(words),
  places: card.places.map(words),
  community: words(card.community),
  rides: words(card.validOn.replace(/\b(not|except) [^;)]*/g, "")), // "not trains or metro" is not a ride
}));
type Entry = (typeof INDEX)[number];
const TOWN_WORDS = new Set(INDEX.flatMap((x) => x.places).flat());
const COUNTRY = words(NATIONAL)[0]!;
const national = (x: Entry) => x.card.community === NATIONAL;
const holds = (name: string[], ws: string[]) => ws.length > 0 && ws.every((w) => name.includes(w));
/** Each word is in some name of the card or in what it is valid on. */
const mentions = (x: Entry, ws: string[]) => holds([...x.names.flat(), ...x.rides], ws);

/** The cards whose id is in the text. */
export function cardsById(query: string): TransportCard[] {
  const said = query.toLowerCase().split(/[^a-z0-9-]+/);
  return CARDS.filter((c) => said.includes(c.id));
}

/**
 * The cards that may be the rider's: those of the town they say, those whose name they say and the passes between cities
 * their words point to; and, when no card has their town, those of the community they say. It never settles on one: the
 * same words can be a town, a company and a pass of several places, and the assistant, who knows the rest of the
 * conversation, reads what each card is valid on.
 */
export function findCards(query: string): TransportCard[] {
  const said = words(query);
  while (said.length > 1 && said.includes(COUNTRY)) said.splice(said.indexOf(COUNTRY), 1); // after a town it tells nothing

  // Some communities have a city's name in theirs. Each of its words is taken once: a second one is the city.
  const local = INDEX.filter((x) => holds(said, x.community));
  const left = [...said];
  for (const w of new Set(local.flatMap((x) => x.community))) left.splice(left.indexOf(w), 1);
  const rest = left.filter((w) => !CARD_KINDS.has(w));

  // The towns said whole (Vélez-Málaga, not Málaga) and those with a longer name ("San Fernando" is also "de Henares"); else those with the town words said ("Hospitalet").
  const inside = local.length ? INDEX.filter((x) => local.includes(x) || national(x)) : INDEX;
  const townsOf = (xs: Entry[]) => {
    const whole = [...new Set(xs.flatMap((x) => x.places).filter((p) => holds(left, p)).map(String))].map((p) => p.split(","));
    return whole.filter((p) => !whole.some((o) => o.length > p.length && holds(o, p)));
  };
  const at = (xs: Entry[], towns: string[][]) => xs.filter((x) => x.places.some((p) => towns.some((t) => holds(p, t))));
  let towns = townsOf(inside);
  const there = at(inside, towns.length ? towns : [rest.filter((w) => TOWN_WORDS.has(w))]);
  const home = there.length > 0 && (towns.length > 0 || rest.every((w) => TOWN_WORDS.has(w))); // "Hospitalet", not "L'Hospitalet de l'Infant"
  if (!there.some((x) => local.includes(x))) there.push(...at(INDEX, (towns = townsOf(INDEX)))); // it may not be in the community they said

  // Named: all of a card's name, or all their words in one name when they say more than a town.
  const tells = (w: string) => w !== "bus" && !towns.flat().includes(w);
  const named = INDEX.filter((x) =>
    x.names.some((n) => holds(left, n) || (rest.some(tells) && holds(n, rest) && inside.includes(x))) ||
    [...x.names, ...x.places].some((n) => n.join("") === left.join("")),
  );

  // The passes between cities: by one word of their names ("ALSA Burgos"), or for a trip out of town ("bus Bilbao-Vitoria", "coach Pamplona").
  const kinds = left.filter((w) => CARD_KINDS.has(w));
  const trip = towns.length > 1 || kinds.includes("coach") || kinds.includes("interurbano");
  const apart = new Set(there.map((x) => x.card.community)).size > 1;
  const between = INDEX.filter((x) => national(x) && (
    left.some((w) => tells(w) && !/^\d+$/.test(w) && x.names.flat().includes(w)) ||
    (trip && kinds.every((w) => mentions(x, [w])) && (towns.some((t) => mentions(x, t)) || (apart && x.rides.includes(COUNTRY))))
  ));

  // The community's cards when no town of it is said; beside one they name, only those valid in all of it ("abono joven, Asturias").
  const wide = local.filter((x) => x.places.some((p) => String(p) === String(x.community)));
  const others = home ? [] : named.some((x) => local.includes(x)) ? wide : local;

  const list = [...there, ...named, ...others, ...between];
  // First those with more of the words in a name of their own, then in any name or town said whole.
  const score = (x: Entry) => {
    const names = new Set(x.names.filter((n) => holds(left, n)).flat());
    const all = new Set([...names, ...x.places.filter((p) => holds(left, p)).flat()]);
    return [...names].filter(tells).length * 100 + all.size;
  };
  const scores = new Map(list.map((x) => [x, score(x)]));
  return [...scores.keys()].sort((x, y) => scores.get(y)! - scores.get(x)!).map((x) => x.card);
}

export const TOP_UP: Record<TransportCard["topUp"]["how"], string> = {
  web: "online, without NFC",
  app: "in the operator's phone app; no web page that does it was found",
  nfc: "by phone only with NFC (the card held to the phone, in the official app), or in person",
  "in-person": "in person; no online top-up open to every rider was confirmed",
  paused: "in person for now: its online top-up is out of service",
  none: "nothing to top up for riders who travel free with it",
};

/** What the assistant does with the pages of a card. The program on the rider's computer has steps of its own (src/card/mcp.ts). */
export type Steps = (card: TransportCard, visible: boolean, payable: boolean) => string[];
export const webSteps: Steps = (_card, visible, payable) => [
  'How to help the rider ("you" above; tell them only what each step needs):',
  "- Signing in and paying are the rider's part, on the operator's own page. Never ask for a password, PIN, CVV, ID or card number, never type them, and never press the button that pays.",
  ...(visible
    ? [
        "- To see the card: if you can use a browser on the rider's computer, open the page there and let the rider sign in or, where no account is needed, type the card number themselves. Then read what they asked for and answer. Say beforehand that what you read enters this conversation, and do not repeat or save card or ID numbers.",
        "- Without that browser, if the site refuses it, or if it asks to sign in while the rider is away from that computer: give the rider the link. They can paste or photograph what they see, with card and ID numbers covered.",
        "- Ask the rider before changing anything in the account. Saving a bank card, turning on automatic top-ups, moving money or buying is theirs to do, like paying.",
      ]
    : []),
  ...(payable
    ? ['- To top up: agree on the card and the amount. Before they pay, tell them what they must do afterwards ("After paying") and how long it takes; if they travel sooner, offer "Other ways", when the answer has them. Then give them the page or app above, to pay in their own browser or phone and not in a browser you control, and carry on when they come back. Until the step after paying is done say "paid", never "topped up".']
    : []),
];

/** Of the public server, which a rider can have beside "vialo mcp": the same question must not end in a link when the card can be opened. */
const publicSteps: Steps = (card, visible, payable) => [
  `If you also have the tool open_card (Vialo on the rider's computer), call it with "${card.id}" first. The steps below are for when it cannot.`,
  ...webSteps(card, visible, payable),
];

const line = (label: string, text: string | undefined) => (text ? [`- ${label}: ${text}`] : []);

export function describe(c: TransportCard, steps: Steps): string {
  const { topUp, account, lookup } = c;
  const signIn = topUp.signIn === undefined ? "" : topUp.signIn ? ", signed in" : ", without signing in";
  const visible = !!(account || lookup), payable = !!topUp.at && topUp.how !== "paused";
  return [
    `${c.name}, ${c.community}: ${c.validOn}. Top-up: ${TOP_UP[topUp.how]}.`,
    ...line("See it", account && `the rider signs in at ${account.at}. It shows ${account.shows}.${account.can ? ` There they can also ${account.can}.` : ""}${account.note ? ` ${account.note}` : ""}`),
    ...line("See it without an account", lookup && `${lookup.at} shows ${lookup.shows}, with ${lookup.have}.`),
    ...(visible ? [] : ["- See it: no web page that shows what is on this card was found."]),
    ...line("Other ways to see it", c.balance),
    ...line(topUp.how === "paused" ? "When the online top-up works again" : "Top up", topUp.at && `${topUp.at}${signIn}.${topUp.offers ? ` Offered: ${topUp.offers}.` : ""}${topUp.have ? ` Needed: ${topUp.have}.` : ""}`),
    ...line("After paying", topUp.at && (topUp.after ?? "the operator does not say when the money reaches the card: do not count on it for the next trip.")),
    ...line(topUp.at ? "Other ways" : topUp.how === "none" ? "How it works" : "Where", topUp.elsewhere),
    ...(c.notes ?? []).map((n) => `- Careful: ${n}`),
    ...line("Not confirmed", c.unconfirmed),
    `Read on public pages on ${c.checked}; ${c.tried ? `tried with a real card on ${c.tried}` : `not tried with a real card yet${topUp.at ? ", so the rider should check each page before paying" : ""}`}. If the rider has another card, call again with its name. If they ask something that is not written above, say that Vialo does not know it and send them to the operator: do not guess.`,
    ...(visible || topUp.at ? ["", ...steps(c, visible, payable)] : []),
  ].join("\n");
}

/** The summary has every fact: clients that hand the model the structured part must not send them twice. */
function answer(status: "found" | "choose" | "not-found", summary: string, cards: TransportCard[]): CallToolResult {
  const brief = cards.map((c) => ({ id: c.id, name: c.name, community: c.community, topUp: c.topUp.how }));
  return { content: [{ type: "text", text: summary }], structuredContent: { summary, status, cards: brief } };
}

/** first: what to do before this tool, where the server also has one that opens the card. */
export function registerCardTools(server: McpServer, steps = publicSteps, first = ""): void {
  server.registerTool(
    "transport_card",
    {
      title: "A rider's transport card: see it and top it up",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        first + "For any question about the rider's own transport card or pass, anywhere in Spain, also where this server has no timetables: how much is left, trips, expiry, last trips, topping up. " +
        "Call it with the rider's words: it lists the cards that may be theirs. Then call it with the id of theirs: it says how that card is topped up (online, in an app, with NFC or only in person) and, when they exist, the official page where the rider signs in and what it shows, the page to pay on, and what must happen after paying before the money is on the card. " +
        "It does not read the card itself: the rider signs in and pays on the operator's page. Never ask for or type a password, PIN, ID or card number, and never pay.",
      inputSchema: {
        card: z
          .string()
          .min(1)
          .max(120)
          .describe("City, operator or card name in the rider's words; then the id of the card from the list. For a town, its official name and its autonomous community, not its province; for a trip between two towns, both names. Never a card number"),
      },
    },
    guarded(async (a: { card: string }) => {
      const byId = cardsById(a.card);
      if (byId.length === 1) return answer("found", describe(byId[0]!, steps), byId);
      const cards = byId.length ? byId : findCards(a.card);
      if (cards.length) {
        const list = cards.map((c) => `- ${c.name} [${c.id}]: ${c.validOn}. Top-up: ${TOP_UP[c.topUp.how]}.`).join("\n");
        return answer(
          "choose",
          first + "Cards that may be the rider's. Call again with the id of theirs for its pages and steps; when their words do not tell which one it is, ask them first. " +
            `If none is from their town or operator, their community's name alone lists all its cards, and "${NATIONAL}" the passes for trains and coaches between cities; if theirs is not there either, say that Vialo does not know it, and never guess a page:\n` +
            list,
          cards,
        );
      }
      const communities = [...new Set(CARDS.map((c) => c.community))].filter((c) => c !== NATIONAL).join(", ");
      return answer(
        "not-found",
        `No card matches those words. Call again with the rider's community to see its cards: ${communities}; or with "${NATIONAL}" for the passes for trains and coaches between cities. If none of them is the rider's, say that Vialo does not know that card, and never guess a page.`,
        [],
      );
    }),
  );
}
