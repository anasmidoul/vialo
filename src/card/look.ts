/** Everything the tool can ask of a page of an operator's site. */
export type PageQuery =
  | { op: "look" }
  /** Goes to the end of the page, because some lists only load what is in sight. The answer says whether anything "moved". */
  | { op: "scroll" }
  /** "stamp": the page that the person saw. On any other one the same number can be another button. */
  | { op: "press"; stamp: string; number: number; /** Also when something lies over it, such as a notice about cookies. Only for the button that leads to the sign-in. */ over?: true }
  | { op: "fill"; stamp: string; number: number; value: string };

/**
 * "link": only leads to another page. "field": takes text. "choice": one of a list, or a box to tick. "outside": leads to a site that is not the operator's. "barred": part of a sign-in form, which is the rider's.
 * "under": the heading of its column, or the words beside it, for a button that says too little by itself.
 * "hint": what its title says about it, if that speaks of cancelling, booking or the like. It is no part of the name, by which menus and forbidden buttons are known.
 * "toggle": opens or closes a part of the page. "acts": its address speaks of cancelling, booking or the like.
 */
export interface Control { number: number; name: string; hint: string; kind: "link" | "button" | "field" | "choice" | "file"; off: boolean; toggle: boolean; outside: boolean; barred: boolean; under: string; acts: boolean }
export interface Look {
  /** Names exactly this page as it is now. */
  stamp: string;
  title: string; lines: string[]; controls: Control[];
  /** It still says that it is loading. */ loading: boolean;
  /** There is a place for a password. Nothing else of such a page is read. */ login: boolean;
  /** There is a place for a bank card. Nothing else of such a page is read. */ bank: boolean;
  /** A check that only a person can pass. */ captcha: boolean;
  /** This tab shows a PDF, or has one inside its page. */ pdf: boolean;
  /** Parts that the tool does not read, by the name of their site. */ elsewhere: string[];
  /** A drawing or a document inside the page. */ pictures: number;
  /** How many of the controls are in something that lies in front of the page, such as a question. Null: nothing does. */ front: number | null;
  /** There seem to be more pages of it, or it only holds what is in sight. */ more: boolean;
}
export type Pressed = { pressed: true } | { pressed: false; why: "changed" | "off" | "covered" | "missing" | "not a choice" | "refused" };

export interface PageWords {
  /** The operator's hosts. One that starts with a dot stands for that domain and everything under it. */
  hosts: string[];
  /** A public form for the card number stands beside the sign-in form: the page is read, without the sign-in form's fields. */
  open: boolean;
}
