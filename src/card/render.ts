import type { PageView } from "./portal.js";

/** What to know about a page beside its text. "again": what to do once the rider has done their part. "reload": how to look at the page again. */
export const pageNotes = (view: PageView, again: string, reload = again): string[] => [
  ...(view.rider === "other site" ? [`The window is now on another site, ${view.host || "without a name"}: usually the bank, or a sign-in service. Vialo reads and presses nothing there. The rider finishes it in the Chrome window, which is in front now. Afterwards: ${again}`] : []),
  ...(view.rider === "bank card" ? [`This page asks for a bank card, or for the secret code of the transport card, so Vialo reads and presses nothing on it. The rider fills it in, and pays if it is the payment, in the Chrome window, which is in front now. Afterwards: ${again}`] : []),
  ...(view.rider === "sign-in" ? [`The page asks for a password, which only the rider types, in the Chrome window, which is in front now. Afterwards: ${again}`] : []),
  ...(view.away ? [`Another site, ${view.away}, opened in a tab of its own: usually the bank. Vialo does not read it. The rider finishes it there, in the Chrome window. Afterwards: ${again}`] : []),
  ...(view.question ? ["The site waits for an answer to this question. 1 says yes to it, 2 says no."] : []),
  ...(view.loading ? [`The page was STILL LOADING when Vialo stopped waiting. What is missing can still come: ${reload}`] : []),
  ...(view.changed && !view.rider && !view.away ? ["A button that can change something was pressed. Only what the site itself writes says what happened. If it does not clearly say so, it is not known: look at the balance or the last top-ups, and do not press it again."] : []),
  ...(view.more ? ["There seem to be more pages, or more than is shown."] : []),
  ...(view.document ? ["There is a document, a picture or a file that Vialo does not read. It is in the Chrome window."] : []),
  ...(view.elsewhere.length ? [`Vialo does not read the part of this page that comes from ${view.elsewhere.join(", ")}. It is in the Chrome window.`] : []),
];

/** Of this computer, as 2026-12-30. */
export const day = (iso: string) => new Date(iso).toLocaleDateString("sv-SE");
export const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
