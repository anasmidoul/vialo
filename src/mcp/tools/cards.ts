/**
 * transport_card: where a rider sees and tops up their transport card (src/regions/cards.ts, docs/cards.md).
 * It names official pages and the steps on them. The server never signs in, sees a card or takes a payment: the rider
 * does that on the operator's page, in their own browser. It answers for the whole country, so it needs no store and
 * takes no region (server.ts registers it apart from the timetable tools).
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { CARD_KINDS, CARD_WORDS, CARDS, NATIONAL, VALID_ON, type TransportCard } from "../../regions/cards.js";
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
  rides: card.validOn.replace(/\bnot [^;)]*/g, ""), // "not trains or metro" is not a ride
}));
type Entry = (typeof INDEX)[number];
const TOWN_WORDS = new Set(INDEX.flatMap((x) => x.places).flat());
const TITLE_WORDS = new Set(INDEX.flatMap((x) => x.names).flat().filter((w) => !TOWN_WORDS.has(w)));

export interface Found {
  cards: TransportCard[];
  /** Nothing they said speaks against these cards: no unknown word, no word of a town they do not have, no transport they are not valid on, no name of one of the others. A pass name they do not have does not count. */
  sure: boolean;
  /** Other cards of the town they name, or whose own name they also said. */
  others: TransportCard[];
}

/**
 * The cards a rider's words point to: an id; else the cards whose names and town have most of the words; else those with
 * a name or town that contains all the words; else, when they name a community, all its cards.
 */
export function findCards(query: string): Found {
  const id = query.toLowerCase().replace(/^\W+|\W+$/g, "");
  const byId = CARDS.filter((c) => c.id === id);
  if (byId.length) return { cards: byId, sure: true, others: [] };

  const said = words(query);
  const country = words(NATIONAL)[0]!;
  while (said.length > 1 && said.includes(country)) said.splice(said.indexOf(country), 1); // after a town it tells nothing

  // Some communities have a city's name in theirs. Each of its words is taken once: a second one is the city.
  const local = INDEX.filter((x) => x.community.every((w) => said.includes(w)));
  const community = new Set(local.flatMap((x) => x.community));
  const left = [...said];
  for (const w of community) left.splice(left.indexOf(w), 1);
  const pool = local.length ? INDEX.filter((x) => local.includes(x) || x.card.community === NATIONAL) : INDEX;

  const telling = (names: string[][]) => new Set(names.flat().filter((w) => left.includes(w) && !CARD_KINDS.has(w)));
  // The community completes a town's or a pass's name ("Corvera de Asturias"), but its own name is not one more town.
  const whole = (names: string[][]) => names.filter((n) => n.every((w) => left.includes(w) || (community.has(w) && n.some((v) => !community.has(v)))) && telling([n]).size > 0);
  const longest = (names: string[][]) => names.filter((n) => n.every((w) => left.indexOf(w) !== left.lastIndexOf(w)) || !names.some((o) => o.length > n.length && n.every((w) => o.includes(w))));

  // What only the card's own names explain counts first, then its town (one: "town, province" is one place), and "bus" and the like last.
  const score = (x: Entry) => {
    const names = whole(x.names);
    const town = whole(x.places).sort((a, b) => b.length - a.length).slice(0, 1);
    const both = [...names, ...town];
    const own = [...telling(names)].filter((w) => !telling(town).has(w)).length;
    return own * 10_000 + telling(both).size * 100 + new Set(both.flat().filter((w) => left.includes(w))).size;
  };
  const scores = new Map(pool.map((x) => [x, score(x)]));
  const top = Math.max(...scores.values());
  // Whose own name they also said, whatever its community. "abono de tren" is one: Renfe's.
  const alsoSaid = (x: Entry, known = new Set<string>()) =>
    [...telling(whole(x.names))].some((w) => TITLE_WORDS.has(w) && !known.has(w)) ||
    x.names.some((n) => n.every((w) => CARD_KINDS.has(w) && left.includes(w) && !known.has(w)));
  if (top === 0) {
    const rest = left.filter((w) => !CARD_KINDS.has(w));
    const near = rest.length ? (local.length ? local : INDEX).filter((x) => [...x.names, ...x.places].some((n) => rest.every((w) => n.includes(w)))) : [];
    const named = INDEX.filter((x) => alsoSaid(x));
    const cards = near.length ? near : local.length ? local : named;
    const others = named.filter((x) => !cards.includes(x));
    return { cards: cards.map((x) => x.card), sure: rest.length === 0 && !others.length, others: others.map((x) => x.card) };
  }

  const towns = longest(whole(pool.flatMap((x) => x.places)));
  const there = pool.filter((x) => x.places.some((p) => towns.includes(p)));
  const best = pool.filter((x) => scores.get(x) === top);
  // A pass name of another city does not hide the cards of the town the rider named.
  const fits = best.some((x) => there.includes(x) || x.card.community === NATIONAL) ? best : pool.filter((x) => best.includes(x) || there.includes(x));
  const known = new Set(fits.flatMap((x) => [...x.names, ...x.places]).flat());
  // With no town: the cards of that community with the same pass name.
  const samePass = (x: Entry) => local.includes(x) && left.every((w) => x.names.some((n) => n.includes(w)));
  const others = INDEX.filter((x) => !fits.includes(x) && ((towns.length ? there.includes(x) : samePass(x)) || alsoSaid(x, known)));
  const theirs = new Set(others.flatMap((x) => x.names).flat());
  const everywhere = fits.every((x) => x.card.community === NATIONAL);
  // A transport all of them are valid on, or a pass name none of them has. "bus" is in too many names to point to another card.
  const fine = (w: string) => (w === "bus" || !theirs.has(w)) && (VALID_ON.has(w) ? fits.every((x) => VALID_ON.get(w)!.test(x.rides)) : TITLE_WORDS.has(w));
  return {
    cards: fits.map((x) => x.card),
    sure: left.every((w) => known.has(w) || fine(w) || (everywhere && TOWN_WORDS.has(w))),
    others: others.map((x) => x.card),
  };
}

const TOP_UP: Record<TransportCard["topUp"]["how"], string> = {
  web: "online, without NFC",
  app: "in the operator's phone app; no web page that does it was found",
  nfc: "by phone only with NFC (the card held to the phone, in the official app), or in person",
  "in-person": "in person; no online top-up open to every rider was confirmed",
  paused: "in person for now: its online top-up is out of service",
  none: "nothing to top up for riders who travel free with it",
};

/** What the assistant does with the pages. */
const steps = (visible: boolean, payable: boolean) => [
  "How to help the rider (tell them only what they need at each step):",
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

const line = (label: string, text: string | undefined) => (text ? [`- ${label}: ${text}`] : []);

function describe(c: TransportCard, others: TransportCard[]): string {
  const { topUp, account, lookup } = c;
  const signIn = topUp.signIn === undefined ? "" : topUp.signIn ? ", signed in" : ", without signing in";
  const visible = !!(account || lookup), payable = !!topUp.at && topUp.how !== "paused";
  return [
    `${c.name}, ${c.community}: ${c.validOn}. Top-up: ${TOP_UP[topUp.how]}.`,
    ...(others.length ? [`- Other cards used there: ${others.map((o) => `${o.name} [${o.id}]`).join("; ")}. If the rider has one of them, call again with its id.`] : []),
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
    ...(visible || topUp.at ? ["", ...steps(visible, payable)] : []),
  ].join("\n");
}

/** The summary has every fact: clients that hand the model the structured part must not send them twice. */
function answer(status: "found" | "choose" | "not-found", summary: string, cards: TransportCard[]): CallToolResult {
  const brief = cards.map((c) => ({ id: c.id, name: c.name, community: c.community, topUp: c.topUp.how }));
  return { content: [{ type: "text", text: summary }], structuredContent: { summary, status, cards: brief } };
}

export function registerCardTools(server: McpServer): void {
  server.registerTool(
    "transport_card",
    {
      title: "A rider's transport card: see it and top it up",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "For any question about the rider's own transport card or pass, anywhere in Spain, also where this server has no timetables: how much is left, trips, expiry, last trips, topping up. " +
        "Says whether the card is topped up online or needs NFC and, when they exist, the official page where the rider signs in and what it shows, the page to pay on, and what must happen after paying before the money is on the card. " +
        "It does not read the card itself: the rider signs in and pays on the operator's page. Never ask for or type a password, PIN or card number, and never pay.",
      inputSchema: {
        card: z
          .string()
          .min(1)
          .max(120)
          .describe("City, operator or card name in the rider's words, or an id from an earlier answer. For a town add its autonomous community, not its province. Never a card number"),
      },
    },
    guarded(async (a: { card: string }) => {
      const { cards: fits, sure, others } = findCards(a.card);
      if (fits.length === 1 && sure) return answer("found", describe(fits[0]!, others), fits);
      const cards = [...fits, ...others];
      if (cards.length) {
        const list = cards.map((c) => `- ${c.name} [${c.id}]: ${c.validOn}. Top-up: ${TOP_UP[c.topUp.how]}.`).join("\n");
        return answer(
          "choose",
          "These cards may fit. Call again with the id of the rider's card; when their words do not tell which one it is, ask them first. " +
            "If none is from the rider's town or operator, their community's name alone lists all its cards; if theirs is not there either, say that Vialo does not know it, and never guess a page:\n" +
            list,
          cards,
        );
      }
      const communities = [...new Set(CARDS.map((c) => c.community))].join(", ");
      return answer(
        "not-found",
        `No card matches those words. Call again with the rider's community to see its cards: ${communities}. If none of them is the rider's, say that Vialo does not know that card, and never guess a page.`,
        [],
      );
    }),
  );
}
