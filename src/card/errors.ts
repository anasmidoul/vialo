/** Every failure the rider can see, with the exit code of the command. Fixed texts: they never carry page text or addresses. */
export const ERRORS = {
  internal: [1, "Something went wrong inside Vialo."],
  usage: [2, "Vialo does not know this command. To see all of them: vialo help"],
  no_session: [3, "No card is open. First: vialo open, with the name of your card or city"],
  no_card: [4, "Vialo does not know that card, or its operator has no web page to see it or top it up. To see what it knows: vialo card, with your city"],
  refused_site: [5, "Vialo does not open that operator's site: its terms, or its rules for robots, keep a program like this one out. Use the page or the app yourself: vialo card says which."],
  already_open: [6, "A card is already open. To open another one, first: vialo close"],
  not_yours: [7, "That card was opened in the terminal without --ai, so an AI cannot use it. To allow it: vialo close, and open it again."],
  no_page: [8, "Vialo knows no page for that on this card. To see what there is: vialo card, with the name of your card"],
  busy: [9, "Vialo is still doing something else on that page. Wait for it to finish."],
  sign_in: [10, "The page asks for a password, which only you type. Sign in in the Chrome window, and then: vialo page"],
  not_there: [11, "The Chrome window is not on the operator's site yet. Finish signing in there, and then try again."],
  several_tabs: [12, "More than one tab of the operator is open in that window. Keep only one, then try again."],
  blocked: [13, "The site shows a check that only a person can pass. Pass it yourself in the Chrome window, and then: vialo page. Vialo does not work around it."],
  temporary: [14, "The site did not answer properly. This does not mean that the card is empty. Try again in a few minutes."],
  closed: [15, "The Chrome window was closed, or nobody used it for half an hour, so nothing is open any more. To start again: vialo open"],
  view_changed: [16, "Nothing was pressed: the page has changed since you saw it, so that number can be another button now. To see it: vialo page"],
  not_pressed: [17, "Nothing was pressed: that button is off or covered, or there is no such number or choice. To see the page: vialo page"],
  rider_only: [18, "Nothing was pressed: Vialo leaves that one to you, because it pays, signs in, saves a bank card, changes your account for good or leads to another site. Do it in the Chrome window: vialo window"],
  rider_types: [19, "Nothing was written: card, ID, phone and bank numbers are for you to type, in the Chrome window: vialo window"],
  needs_yes: [20, "Nothing was pressed: that button can change something, so it needs the rider's yes. After it, add --yes."],
  pressed_before: [21, "Nothing was pressed: that button was already pressed on this very page, and could order the same thing twice. Look at the balance or the last top-ups first."],
  pressed_unknown: [22, "THE BUTTON WAS PRESSED and then something went wrong, so nobody knows what became of it. Do not press it again. Look at the Chrome window, or at the balance and the last top-ups."],
  chrome_missing: [23, "Google Chrome could not be started. Install it from https://www.google.com/chrome"],
  unsafe_session: [24, "The private folder of Vialo does not belong to you or is open to others, so it is not used: ~/Library/Caches/vialo (on Linux ~/.cache/vialo)"],
  not_deleted: [25, "The data of that Chrome window could not all be deleted. It is still in ~/Library/Caches/vialo (on Linux ~/.cache/vialo). Close that Chrome, and then: vialo close"],
  cancelled: [26, "Stopped before finishing."],
  unsupported: [27, "Managing a card works on macOS and Linux for now, not on Windows."],
} as const satisfies Record<string, readonly [number, string]>;

export type ErrorCode = keyof typeof ERRORS;

export class VialoError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode) {
    super(code);
    this.code = code;
  }
}

/** Unknown failures become "internal": their own message could hold page text. */
export const codeOf = (error: unknown): ErrorCode => (error instanceof VialoError ? error.code : "internal");
export const messageOf = (error: unknown): string => ERRORS[codeOf(error)][1];
