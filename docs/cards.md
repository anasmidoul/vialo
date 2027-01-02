# Transport cards

Two programs know about cards:

- **`vialo`, on the rider's computer**, opens the card on the operator's site, reads it and works through the top-up as far as the
  payment. It is a command for the terminal and an MCP server (`vialo mcp`). [How it works](#vialo-on-the-riders-computer).
- **The public server** only answers questions about cards, with the tool `transport_card`. `vialo mcp` has the same tool.

### Why two, and not one server for cards and live transport

| | Cards (`vialo mcp`) | Live transport (`mcp.vialoo.es`) |
|---|---|---|
| Where it must run | On the rider's computer: they sign in there, and no password or account page may reach a server of Vialo | On a server: its timetables are large, are rebuilt every day, and it has to answer on a phone |
| What it can do | Press buttons, after the rider's yes | Only read public data |
| If it breaks | Nobody's timetable stops | Nobody's card stops |

One server for both would either send accounts through a server or make every rider build the timetables of a whole region. Two
also keep the tools of each conversation few. The price is that a rider who wants both adds both. Then both have
`transport_card`, from the same list: the public one tells the assistant to use `open_card` when it is there.

## `vialo` on the rider's computer

It works like [Sanite](https://github.com/anasmidoul/sanite), whose engine it adapts (same author, MIT).

1. `open_card` starts a background process, which opens Google Chrome with an empty profile of its own at the operator's sign-in
   page, in front of the other programs.
2. The rider signs in there by hand, and `open_card` waits. It looks at the page a few times a second, only to know whether they are
   done: the site's own sign-out button is there, or the password was asked for and now a page without a sign-in stands still. An AI
   gets nothing of the pages in between, unless they stand there for more than 40 seconds without a password field: then it gets that
   page, since it may be the account after all. Once they are in, the window is hidden (on Linux it stays) and comes back
   when the rider is needed. `read_page` waits in the same way while they pay or type the card number.
3. `read_page` gives the text of the page, with a number on each button and field. `look_behind`, `press_button` and `write_in_page` take the
   number and the page it was seen on: if the page has changed since, nothing is pressed. `look_behind` opens what shows something.
   While the rider only asks about the card, that is every button except those whose words or address speak of changing, buying, ordering or
   deleting: each site has its own names for its details ("Accions", "+ Info"), and a list of them is never complete. On the way to a
   payment, a button with an unknown name needs a yes. The AI uses it without asking until it has the
   answer. Where each site keeps the end date, what is left and the trips, and what is easily misread there, is in
   [`card-guides.ts`](../src/regions/card-guides.ts), and goes to the AI with the first page.
4. The AI calls `close_card` by itself once it has the answer. It presses the site's own sign-out button when it finds one, closes Chrome and deletes the profile. Chrome closes too
   when the window is closed, after 30 minutes without use and after 12 hours at the latest.

**What it refuses, in code** ([`risk.ts`](../src/card/risk.ts), [`portal.ts`](../src/card/portal.ts), [`page.ts`](../src/card/page.ts)):

- It reads only the hosts listed for that card in [`card-sites.ts`](../src/regions/card-sites.ts). Any other site, such as the
  bank's, is not read or pressed: the window comes to the front, and the rider goes on there.
- It does not read a page with a field for a password (on sites that need an account) or for a bank card, also on the operator's own site.
- It never presses what pays, signs in or out, saves a bank card, turns on automatic top-ups, moves money, changes personal data or
  closes the account. What can change or order something needs the rider's yes, and so does a button that it does not know, except while the rider only asks about the card.
- It does not write numbers of seven digits or more: card, ID, phone and bank numbers are typed by the rider.
- After a yes, an AI cannot press the same button twice on the same page. If something fails after a press, the answer says that the
  button was pressed and that nobody knows what became of it.
- At a check for people (a captcha) it stops, and the rider passes it. It does not hide that it is a program.
- A card opened in the terminal is closed to AI programs, unless it was opened with `--ai`.

**Its limits.** The rules for buttons go by their words, in Spanish, Catalan, Galician, Basque and English: a site could give a
paying button a name that nobody foresaw. On the way to a top-up it then still needs a yes. While the rider only asks about the card it does not: a button that
changes something under a name that says nothing of it would be pressed. Most sites pay on the bank's page, which Vialo does not
touch. With a bank card saved in the operator's account, a press alone can pay: where a page shows one ("Visa **** 1234", or any
other number shortened like that, except beside "DNI" or "móvil"), every button that would need a yes is left to the rider. A site could show it in another way, so look at the window before a last step.
You can allow `open_card`, `read_page`, `look_behind`, `show_window` and `close_card` for always: they are for looking. An AI passes on the rider's yes itself: approve `press_button` and `write_in_page` one by one in your AI program, and never "always".

**Sites left out.** The operators' legal notices were read on 30 December 2026. None names programs or robots, but Metro de
Sevilla's and Renfe's allow no other means than their own, and Buscyl, PassVigo, Sant Cugat (Moventis), ten+ móvil and Renfe's shop
tell robots to stay out. `vialo` does not open those. Three sites could not be read at all, because they turn away automated readers
(Cáceres, Avanza's booking site and, on 2 January 2027, avanzabus.com): there it is not known whether the window opens. Salamanca's
refuses bare requests, but its robots.txt allows its pages, and its sign-in opened in the window on 2 January 2027. The
notices of Gijón, Sabadell and Monbus could not be read either, so what they say on programs is not known. The rider answers for the
terms of the site they use.

Five more pages exist and are left out, read on the same day:

- Socibus: its terms make whoever uses a robot on it answer for any damage, and allow links only to its home page.
- The expiry query of ATM Camp de Tarragona: its rules for robots close the whole site.
- The query of the Extremadura mobility card and the account of Tarragona's T-Avança: they work only without encryption.
- The refunds query of Galicia's TMG: its form loads a script from an outside site that nobody explains.

The online top-up of the Zaragoza Tarjeta Bus stays closed until Avanza says that it works again after the attack of December 2026.

**The coach passes** (Samar, Jiménez Dorado, CEVESA, Linecar, Basebus, San Sebastián, Therpasa, La Unión) share one platform, so what is
learnt on one account serves for all. "Top up" there means buying the next pass. Read them again in January 2027: most still sold the passes of 2026.

**To add or correct a site**: `card-sites.ts` holds the first page to see the card and to top it up, the hosts that may be read, and
whether that page needs an account. `form` is for a site whose page sometimes comes without its form (Avanza in Marbella, Fraga and Ávila): Vialo then loads it
once more. Check such a page in a visible window: without one, the form never comes. Never add a bank's host. The tests in `test/card/` drive a real Chrome on an invented operator
and an invented bank; none opens a real site.

## The tool `transport_card`

A rider asks about their own card: how much is left, when it expires, how to top it up. The tool
[`transport_card`](../src/mcp/tools/cards.ts) has cards of every community of Spain, also where Vialo has no timetables yet.
Two things are still missing: some smaller towns (Écija, Tomelloso, Villena), where it says that it does not know the card, and
the passes that some cities sell only for their own buses (Mataró, Terrassa, Gandia), which the list mentions. It needs no data
store and calls no operator: its answers come from the reviewed list in [`src/regions/cards.ts`](../src/regions/cards.ts).

## Two kinds of card

| | The rider signs in and sees the card | The rider tops it up |
|---|---|---|
| **Without NFC** | On the operator's website, where it has accounts | On the operator's page, by a link (or its address and the way in words); then the step that puts the money on the card, if there is one |
| **With NFC** | On the operator's website, where it has accounts | Not through Vialo: in the official app with an NFC phone, or in person |

Many cards are topped up only in person, a few only inside the operator's phone app, and a few are free. The answer says which.

The assistant calls the tool twice: with the rider's words, for the list of cards that may be theirs, and then with the id of
theirs, for its pages and steps. The list comes also when there is only one card in it: the same word can be a town, a company
and a pass, so the assistant, or the rider when it has to ask, says which card it is.

## Who does what, with the public server

- **The rider** signs in and pays, on the operator's own page: signs in where the assistant can read the page, if they want it
  to, and pays in their own browser or phone.
- **The assistant** opens the page (when it has a browser on the rider's computer), reads what the rider asked for, gives the
  link to pay on, and says what to do after paying. The tool tells it never to ask for or type a password, PIN, ID or card
  number, and never to pay. Claude may show its own sign-in form for the page: check that it names the operator's site.
- **The public server** only says which page, what it shows and which steps follow. It asks for no password, card number or account page, and
  its log keeps the tool's name, never what was typed in `card`.

What the assistant reads on an account page becomes part of the rider's conversation with that assistant. The rider answers for
the terms of the operator's site, including any limit on automated access.

## Using the public server with Claude

Not tried in the Claude apps yet.

**On the computer** (Claude Desktop on a paid plan, which includes a built-in browser): "How much is left on my Salamanca bus
card?" Claude calls the tool, opens the operator's page beside the conversation, and the rider signs in there. The sign-in stays
in that browser until the site ends it or the rider clears it (the browser's three-dot menu, "Clear browsing data"); until then
Claude can open the account again in later conversations. Pay in your own browser, as Anthropic advises: a link opened from the
conversation opens in Claude's. If you already use Claude in Chrome, Claude opens the page in your own Chrome instead: then pay on
the phone or in another browser.

**From the phone:** the same conversation works from the Claude app while the computer is awake with Claude Desktop open. If the
site has ended the sign-in, the rider signs in again on the computer.

Where the message box still shows "Chat" and "Cowork", choose "Cowork" first, on the computer and on the phone.

**When Claude has no browser on the computer** (the free plan, or only a phone): the rider gets the link and the steps, and can
paste or photograph what the page shows, with card and ID numbers covered.

Claude can keep a connector's tool list for up to about six hours: a new tool appears by then, or at once after "Refresh tools
list" in the connector's three-dot menu.

## How an entry is checked

1. Someone reads the operator's own public pages: how the card is topped up, whether an account is needed, what the page asks
   for, what must happen after paying, what the account shows. Without signing in, filling in a form or typing a card number.
   Where the operator's site cannot be read, the entry rests on the council, the press or search results, and `unconfirmed` says so.
2. A second reader opens the pages again and tries to prove the entry wrong.
3. What no official page says is written in `unconfirmed`, or marked as read in the press where it stands, and the answer
   repeats it. `checked` is the day of the reading.
4. `tried` is the day someone followed the steps with a real card. Until then the answer says that nobody has.

Fares are left out: they change every year, and the operator's page shows them.

## Correcting or adding a card

Edit [`src/regions/cards.ts`](../src/regions/cards.ts) and run `npx vitest run test/mcp/cards.test.ts`. A card that is `app`,
`nfc`, `paused` or `none` also goes in that test's list of reviewed cards.

- Use official pages, the deepest address that is stable, without session data. No internal addresses found in a page's code.
  Where none can be read, use a council note or the press and say so in `unconfirmed`.
- Many operators' legal notices ask for permission before linking to their site. Name those sites without `https://` and say the
  way in words: `metro-sevilla.es (Saldo y recarga)`.
- `after` is what costs riders money: every step, waiting time and deadline between paying and travelling.
- `account` and `lookup` are web pages that show something of the card. Any other official way to see it (an app, a machine, the
  reader on the bus) goes in `balance`.
- `name`, `places` and `aliases` are how a rider's words find the card. Put every official spelling, the names riders give it, the
  operator and its app; no generic word alone. Only a name the rider says whole puts a card higher in the list, so what tells
  two cards of a town apart belongs in `aliases`, as a short name.
- A card valid in a whole province, island or fare area lists its towns of about 10,000 people or more, or all of them where the
  operator publishes the list. A town whose name is an everyday word goes with its province ("Tarifa, Cádiz") or, when that is not
  enough, is left out: Rota, Silla, Paradas, Torres and Rioja ("tarjeta rota" is a broken card).
- `validOn` is what the list shows beside each card: say where it is NOT valid when riders would think it is. For the cards of
  `España`, the passes between cities, it also finds the card ("bus Bilbao-Vitoria"): say "coaches (intercity buses)" or trains,
  and name the towns; "of Spain" marks a pass valid in any town. The search skips what follows "not" or "except" up to the next
  ";" or ")": name the towns before it.
- Change `checked` only after reading the pages again, and `tried` only after using a real card.

A quick way to help: use your own card once, and open an issue saying which step was different. Issues are public: leave out card
and ID numbers, receipts and screenshots of your account. If a page is not the operator's, report it privately
([SECURITY.md](../SECURITY.md)).
