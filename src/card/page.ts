// Apart from the rest (tsconfig.page.json): the types of a browser would change those of Node everywhere.
// From Sanite (https://github.com/anasmidoul/sanite, src/page.ts, MIT, same author), without its parts for health portals.
// A fix there to how a page is read belongs here too. Added here: bank card fields, sign-in forms beside a public form.

import type { Control, Look, PageQuery, PageWords, Pressed } from "./look.js";

/**
 * Runs inside a page of an operator's site, in a world of its own. It must not use anything from outside itself.
 * It reads what a person can see there, in the site's own words and order, and decides nothing about what it means.
 */
export function page(q: PageQuery, words: PageWords): unknown {
  // Must stay first: this code can only ever look at a page of the operator.
  // A tab that a page filled itself has no address, and belongs to that page.
  const host = location.protocol === "blob:" || location.href === "about:blank" ? URL.parse(origin)?.host ?? "" : location.host;
  const ours = (h: string) => words.hosts.some((w) => (w.startsWith(".") ? h === w.slice(1) || h.endsWith(w) : h === w));
  if (!ours(host)) return { gone: true };
  if (/\btranslated-(ltr|rtl)\b/.test(document.documentElement.className)) return { translated: true };
  const empty = { stamp: "", title: "", lines: [], controls: [], loading: false, login: false, bank: false, captcha: false, pdf: false, elsewhere: [], pictures: 0, front: null, more: false } satisfies Look;
  if (document.contentType === "application/pdf") return { ...empty, stamp: "pdf", pdf: true };
  if (!document.body) return { ...empty, loading: true };

  // Elements of a frame belong to another document, where "instanceof" does not work.
  type El = HTMLElement & HTMLInputElement;
  const style = (el: Element) => el.ownerDocument.defaultView!.getComputedStyle(el);
  // Signs that nobody sees, such as a soft hyphen, can stand in the middle of a word.
  const squash = (s: string) => s.replace(/\p{Cf}/gu, "").replace(/\s+/g, " ").trim();
  /** Stands for the bracket of the tool's own numbers until the end, so that no text of the page can look like one. */
  const OWN = "\ufdd0";
  const tidy = (s: string) => squash(s.replaceAll(OWN, ""));
  const area = (el: Element) => { const r = el.getBoundingClientRect(); return r.width * r.height; };
  // Only the first font of the list: many pages name one with signs as the last resort for their normal text.
  const isIcons = (fonts: string) => /icon|awesome|symbol/i.test(fonts.split(",")[0]!) && !isGreek(fonts);
  /** This font shows other letters than the ones that are written: its "m" can be a "µ". */
  const isGreek = (fonts: string) => /^\s*["']?symbol["']?\s*(,|$)/i.test(fonts);
  /** What a person can see. A box of one pixel is text for screen readers only. */
  const seen = (el: Element) => {
    if (!el.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true })) return false;
    const r = el.getBoundingClientRect();
    return !((r.width <= 1 || r.height <= 1) && style(el).overflow !== "visible" && style(el).display !== "inline") && !(r.right < -999 || r.left > 99_999);
  };
  /** The parts inside, also those that a component of the page keeps to itself. */
  const inside = (el: Element): Node[] => {
    if (el.tagName === "SLOT") { const given = (el as HTMLSlotElement).assignedNodes({ flatten: true }); return given.length ? given : [...el.childNodes]; }
    return [...(el.shadowRoot ?? el).childNodes];
  };
  const frameOf = (el: Element): Document | null => { try { return (el as HTMLIFrameElement).contentDocument; } catch { return null; } };
  /** Documents that stand in sight inside the page, made there or by the same host. */
  const papers = [...document.querySelectorAll("iframe,embed,object")].filter((e) => seen(e) && area(e) > 10_000).map((e) => (e as HTMLIFrameElement).src || (e as HTMLObjectElement).data || "").filter((at, i, list) => list.indexOf(at) === i && (at.startsWith("blob:") || (at.startsWith(`${origin}/`) && /\.pdf$/i.test(new URL(at).pathname))));
  /** Every element, also in frames of the site and in components. */
  const all = (root: Node, found: Element[] = []): Element[] => {
    for (const node of root.nodeType === 1 ? inside(root as Element) : [...root.childNodes]) {
      if (node.nodeType !== 1) continue;
      const el = node as Element;
      found.push(el);
      const frame = /^I?FRAME$/.test(el.tagName) ? frameOf(el)?.body : null;
      all(frame ?? el, found);
    }
    return found;
  };

  const elements = all(document.body);
  const isSecret = (el: Element) => el.matches('input[type="password"]');
  // The words of the browser's own autofill, and the three digits on the back. "Card number" alone can be the transport card, and a "security code" a check against robots.
  const isBank = (el: Element) => el.matches("input,select") && (/(^|\s)cc-/.test(el.getAttribute("autocomplete") ?? "") || /(^|[^a-z])(cv[vc]2?|ccv2?|csc)($|[^a-z])/i.test([el.getAttribute("name"), el.id, el.getAttribute("placeholder"), el.getAttribute("aria-label"), ...[...((el as HTMLInputElement).labels ?? [])].map((l) => l.textContent)].join(" ").replace(/([a-z])([A-Z])/g, "$1 $2")));
  if (elements.some((el) => isBank(el) && seen(el))) return { ...empty, stamp: "bank", bank: true };
  // The fields of a sign-in form, whose values nobody but the rider needs.
  // Without a form it is the smallest part of the page that also holds the name and a button with words, not the eye that shows the password.
  const around = (secret: Element) => {
    let el = secret.parentElement;
    while (el && el !== document.body && !(el.querySelector('input:not([type="password"],[type="hidden"],[type="checkbox"],[type="radio"],[type="submit"],[type="button"])') && [...el.querySelectorAll('button,a,[role="button"],input[type="submit"]')].some((b) => { const says = b.textContent || (b as HTMLInputElement).value || ""; return /\p{L}/u.test(says) && !/contrase|contrasin|password|pasahitz|clave|olvid|oblid|record|recuer|recup|regist|crear/i.test(says); }))) el = el.parentElement;
    return el === document.body ? null : el;
  };
  /** Out of sight together with a button of its own: a sign-in box that is not open. In a form around the whole page it would make everything the rider's. */
  const closed = (el: Element) => {
    let box = el;
    while (!seen(box) && box.parentElement && !seen(box.parentElement)) box = box.parentElement;
    return !seen(box) && box.querySelector('button,a,[role="button"],input[type="submit"]') !== null;
  };
  const signIns = elements.filter((el) => isSecret(el) && !closed(el)).map((el) => (el as HTMLInputElement).form ?? (seen(el) ? around(el) : null)).filter((el) => el !== null);
  const isSignIn = (el: Element) => isSecret(el) || signIns.some((part) => part === (el as HTMLInputElement).form || part.contains(el));
  if (q.op === "scroll") {
    let moved = false;
    for (const el of [document.scrollingElement, ...elements]) if (el && el.scrollHeight > el.clientHeight + 40 && (el === document.scrollingElement || /auto|scroll/.test(style(el).overflowY))) {
      const before = el.scrollTop;
      el.scrollTop = el.scrollHeight;
      moved ||= el.scrollTop !== before;
    }
    return { moved };
  }

  if (!words.open && elements.some((el) => isSecret(el) && seen(el))) return { ...empty, stamp: "login", login: true };
  const captcha = elements.some((el) => el.matches('iframe[src*="captcha" i],iframe[src*="turnstile" i],iframe[src*="challenges." i]') && !el.closest(".grecaptcha-badge") && seen(el) && area(el) > 2_500);

  const WAITING = /^(esta (acci[oó]n|consulta|operaci[oó]n) (puede|podr[ií]a) (llevar|tardar)|cargando|cargant|carregant|carregando|kargatzen|itxaron|espere|esperando|agarde|espereu|un momento|procesando|buscando|recuperando)\b[^\d]{0,60}$/i;
  const SPINNER = /(^|[-_\s])(loading|spinner|loader|cargando|blockui)([-_\s]|$)/i;
  const loading = (document.readyState !== "complete" && location.href !== "about:blank") || elements.some((el) => {
    const cls = el.getAttribute("class") ?? "";
    const sign = el.matches('[aria-busy="true"],[role="progressbar"]:not([aria-valuenow]),ion-loading,ion-spinner,mat-spinner,mat-progress-bar[mode="indeterminate"]') || (SPINNER.test(cls) && (el.textContent ?? "").trim().length < 60);
    return (sign || (!el.childElementCount && WAITING.test(tidy(el.textContent ?? "")))) && !/^(BODY|HTML)$/.test(el.tagName) && seen(el) && area(el) > 0;
  });

  /** Controls in the order of the page. Their place in this list is their number. */
  const controls: (Control & { el: El })[] = [];
  const elsewhere = new Set<string>();
  let pictures = 0;
  const CONTROL = 'a[href],button,summary,select,textarea,input:not([type="hidden"]),[role="button"],[role="link"],[role="tab"],[role="menuitem"],[role="option"],[role="checkbox"],[role="radio"],[role="switch"],[role="combobox"],[contenteditable="true"],[onclick],ion-button,ion-select,ion-checkbox,ion-radio,ion-tab-button,ion-segment-button,ion-datetime-button';
  const boxOf = (el: Element) => (el.tagName === "LABEL" ? ((el as HTMLLabelElement).control as El | null) : null);
  const isBox = (el: Element) => el.matches('input[type="checkbox"],input[type="radio"]');
  const isControl = (el: Element) => {
    if (el.matches(CONTROL)) return true;
    // The drawn box of a tick is often only its label. The real one is out of sight.
    const box = boxOf(el);
    if (box && isBox(box)) return !seen(box);
    // A page can make anything a button. What shows it to a person is the hand.
    if (style(el).cursor !== "pointer" || (el.parentElement && style(el.parentElement).cursor === "pointer")) return false;
    return el.tagName !== "LABEL" && !all(el).some((inner) => inner.matches(CONTROL) && seen(inner));
  };

  /** Whether the second is in the first as a person sees it, also where a component of the page places it. */
  const holds = (outer: Node, node: Node | null): boolean => { for (let n = node; n; n = (n as Element).assignedSlot ?? n.parentNode ?? (n as ShadowRoot).host ?? null) if (n === outer) return true; return false; };

  let lines: string[] = [];
  let line = "";
  const flush = () => { const text = squash(line); if (text) lines.push(text); line = ""; };
  /** The text of one part on its own, its lines joined. */
  const alone = (nodes: Node[], free = false) => {
    const before = [lines, line] as const;
    [lines, line] = [[], ""];
    for (const node of nodes) walk(node, free);
    flush();
    const text = lines.join(" / ");
    [lines, line] = before;
    return text;
  };
  /** While a name is put together, signs are left out of it and kept here. "gap": it holds a row with an empty place. */
  let naming = false;
  let unsaid: string[] = [];
  let gap = false;
  const nameOf = (el: Element) => { const before = naming; naming = true; asRows(el, true); const text = alone(inside(el), true); naming = before; return text; };
  const TELLS = /trash|papelera|arrow|caret|chevron|flecha|fletxa|alert|warn|aviso|exclamation|triangle|danger|error|asterisk|semafor|(^|[-_\s])(up|down|arriba|abajo|high|low|alt[oa]|baj[oa]|red|roj[oa]|green|verde|yellow|amarill[oa]|ok|check|times|cross|plus|minus|star|flag)(?=[-_.\s\d]|$)/i;
  /** A sign can say that the value beside it is too high, so none next to a number is left out in silence. */
  const sign = (el: Element, text = ""): string => {
    const file = (el.getAttribute("src") ?? el.querySelector("use")?.getAttribute("href") ?? "").replace(/^data:[^]*|[?#].*$/g, (m) => (m.startsWith("#") ? m : ""));
    const own = [...(el.getAttribute("class") ?? "").split(/\s+/), file.split(/[/#]/).at(-1)!].find((w) => TELLS.test(w));
    const said = tidy((text || own || "").replace(/\.\w{3,4}$/, "").replace(/[-_]+/g, " ")).slice(0, 40);
    if (naming) { unsaid.push(said ? ` (sign "${said}")` : ""); return ""; }
    return said ? ` (sign "${said}") ` : /\d\S*( \S{1,8})?\s*$/.test(line) ? " (a sign without words) " : "";
  };
  const labelOf = (el: Element) => {
    const named = (el.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean).map((id) => (el.getRootNode() as Document).getElementById(id)?.textContent ?? "").join(" ");
    return tidy(el.getAttribute("aria-label") || named || "");
  };
  /** A sign without words, by the name that the page gives it. */
  const signOf = (el: Element) => tidy(el.getAttribute("alt") || labelOf(el) || el.getAttribute("title") || el.querySelector("title")?.textContent || el.querySelector("[title]")?.getAttribute("title") || "");
  /** Some pages say with a colour alone which days are free. */
  const colour = (el: Element) => {
    for (let e: Element | null = el, i = 0; e && i < 3; e = e.parentElement, i++) {
      const [r = 0, g = 0, b = 0, a = 1] = (/^rgba?\(([^)]+)\)/.exec(style(e).backgroundColor)?.[1] ?? "0,0,0,0").split(/[,/ ]+/).map(Number);
      if (a < 0.2) continue;
      return g > r + 25 && g > b + 25 ? " (green)" : r > g + 60 && r > b + 60 ? " (red)" : "";
    }
    return "";
  };

  /** The heading of the column, or else the closest words around it that are not its own. */
  const beside = (el: Element) => {
    const cell = el.closest("td");
    const column = cell && document.getElementById(cell.getAttribute("aria-describedby") ?? "");
    if (column && tidy(column.textContent ?? "")) return tidy(column.textContent ?? "");
    if (cell && tidy(cell.textContent ?? "") === tidy(el.textContent ?? "")) {
      const above = [...(cell.closest("table")?.rows ?? [])].slice(0, (cell.parentElement as HTMLTableRowElement).rowIndex).filter((r) => r.cells.length > 1);
      // A row of headings, or else the first row. The one that stands over this cell, because cells can span several columns.
      const middle = (r: DOMRect) => r.left + r.width / 2;
      const head = tidy([...((above.findLast((r) => [...r.cells].every((c) => c.tagName === "TH")) ?? above[0])?.cells ?? [])].find((c) => { const r = c.getBoundingClientRect(); return r.left <= middle(cell.getBoundingClientRect()) && middle(cell.getBoundingClientRect()) < r.right; })?.textContent ?? "");
      if (head) return head.slice(0, 120);
    }
    const own = tidy(el.textContent ?? "");
    for (let e = el.parentElement, i = 0; e && i < 5 && !/^(BODY|TR|TABLE)$/.test(e.tagName); e = e.parentElement, i++) {
      const text = tidy(e.innerText ?? "").replace(own, "").trim();
      if (text) return text.slice(0, 120);
    }
    return "";
  };

  const ACTS = /(anul|crear|cancel|elimin|borra|delete|remove|baja|confirm|reserv|solicit|logout|salir|desconect)/i;
  const FORM = 'input,select,textarea,[contenteditable="true"]';
  function control(el: El): void {
    const box = boxOf(el);
    const real = box ?? el;
    const type = real.tagName === "INPUT" ? real.type : "";
    [unsaid, gap] = [[], false];
    const children = isBox(real) || /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) ? "" : nameOf(el);
    const [signs, gaps] = [unsaid.filter(Boolean), gap];
    const label = labelOf(el);
    const isField = real.matches(FORM) && !["button", "submit", "reset", "image"].includes(type);
    const labels = isField ? tidy([...(real.labels ?? [])].map((l) => nameOf(l)).join(" ")) : "";
    let name = isField ? label || labels || real.getAttribute("placeholder") || real.getAttribute("title") || "" : children || (/^(button|submit|reset)$/.test(type) ? real.value : "") || label || signOf(el);
    if (box) name = children || nameOf(el) || name;
    // A day of a calendar: "12" on screen, and the whole date for who cannot see it.
    if (!isField && label && children && label.toLowerCase() !== children.toLowerCase() && children.length < 8) name = `${children} (${label})`;
    // Two months side by side have the same numbers.
    else if (/^\d{1,2}$/.test(children) && /^\d{4}-\d\d-\d\d$/.test(el.getAttribute("data-date") ?? "")) name = `${children} (${el.getAttribute("data-date")})`;
    const under = beside(el);
    // A sign drawn by the page's style has no words. Its class often tells what it is.
    const drawn = [el, el.parentElement, el.firstElementChild].flatMap((e) => (e?.getAttribute("class") ?? "").split(/\s+/)).find((c) => /anul|elimin|cancel|borr|modific|edit|descarg|download|print|imprim|detal|ver|info|search|busc|close|cerrar|next|prev|menu|delete|trash|remove|log-?out|sign-?out/i.test(c));
    name = tidy(name) || `no words${drawn ? `, sign "${drawn.replace(/[-_]+/g, " ")}"` : ""}${under ? `, under "${under}"` : ""}`;
    // Words of the page must not look like a number of the tool.
    name = name.replace(/\[(?=\d+:)/g, "(");
    const href = el.tagName === "A" ? (el as unknown as HTMLAnchorElement) : null;
    let address = href ? (href.protocol === "javascript:" ? href.href : href.pathname + href.search + href.hash) : "";
    try { address = decodeURI(address); } catch { /* Older sites write letters in their own way, and then it stays as it is. */ }
    // What its title or its sign says about it counts like its words.
    const hints = [el.getAttribute("title") ?? "", label].map(tidy).filter((t) => t && ACTS.test(t) && !tidy(name).toLowerCase().includes(t.toLowerCase()));
    // The usual X of a button that only closes something is called "remove" too.
    const bin = /^(A|BUTTON)$/.test(el.tagName) && !ACTS.test(name) && !/^(cerrar|tancar|pechar|itxi|close|[x×])$/i.test(name) ? all(el).flatMap((e) => [...(e.getAttribute("class") ?? "").split(/\s+/), (e.getAttribute("src") ?? "").split("/").at(-1)!]).find((c) => /(^|[-_])(trash|papelera|delete|remove|elimin|anul|cancel)/i.test(c)) : undefined;
    const doing = hints.length > 0 || bin !== undefined;
    if (bin && !signs.length) signs.push(` (sign "${tidy(bin.replace(/\.\w{3,4}$/, "").replace(/[-_]+/g, " "))}")`);
    const hint = hints[0] ? ` (${hints[0]})`.replace(/\[(?=\d+:)/g, "(") : "";
    // A press on it also reaches the shell around it, which can do more than lead to another page.
    const shell = (e: Element | null): boolean => Boolean(e && (((e.hasAttribute("onclick") || !e.hasAttribute("role")) && isControl(e) && isShell(e)) || shell(e.parentElement)));
    const leads = href && !shell(el.parentElement) && /^https?:$/.test(href.protocol) && !el.hasAttribute("onclick") && !href.href.endsWith("#") ? href : null;
    const off = real.disabled || el.getAttribute("aria-disabled") === "true" || /(^|[-_\s])disabled([-_\s]|$)/.test(el.getAttribute("class") ?? "");
    const choice = isBox(real) || real.tagName === "SELECT" || /^(checkbox|radio|option)$/.test(el.getAttribute("role") ?? "") || /^ION-(CHECKBOX|RADIO)$/.test(el.tagName);
    const expanded = el.getAttribute("aria-expanded");
    const number = controls.push({
      el, number: controls.length + 1, name: name.slice(0, 300), hint: hint.slice(0, 200), off,
      kind: type === "file" ? "file" : choice ? "choice" : isField ? "field" : leads ? "link" : "button",
      toggle: el.tagName === "SUMMARY" || el.getAttribute("role") === "tab" || (!isField && (expanded !== null || /^(true|menu)$/.test(el.getAttribute("aria-haspopup") ?? "") || /^(dropdown|collapse|tab|pill)$/.test(el.getAttribute("data-toggle") ?? el.getAttribute("data-bs-toggle") ?? ""))),
      outside: Boolean(href && /^https?:$/.test(href.protocol) && !ours(href.host)), barred: isSignIn(real), under,
      acts: ACTS.test(address) || doing,
    });
    const on = isBox(real) ? real.checked : (el.getAttribute("aria-checked") ?? el.getAttribute("aria-selected") ?? el.getAttribute("aria-pressed")) === "true";
    const state = `${hint}${on ? " (chosen)" : type === "checkbox" ? " (not chosen)" : ""}${expanded === "false" ? " (closed)" : ""}${off ? " (off)" : ""}${/^\d{1,2}([:.]\d{2})?( |$)/.test(name) ? colour(el) : ""}${/\d/.test(name) || doing ? signs.slice(0, 3).join("") : ""}`;
    const inner = choice || isField || /^(BUTTON|A|SUMMARY|LABEL)$/.test(el.tagName) ? [] : within(el);
    if (el.tagName === "TR") line += `${OWN}${number}: open this row${state}]`;
    else if (real.tagName === "SELECT") {
      const options = [...(real as unknown as HTMLSelectElement).options].filter((o) => !o.disabled).map((o) => tidy(o.text)).filter(Boolean);
      const chosen = (real as unknown as HTMLSelectElement).selectedOptions[0];
      line += ` ${OWN}${number}: choose ${name} = ${tidy(chosen?.text ?? "") || "nothing yet"}${state}. It can be: ${options.slice(0, 60).join(" | ")}${options.length > 60 ? ` | and ${options.length - 60} more` : ""}] `;
    } else if (isField && !choice) {
      // A code that the rider got by SMS can stand here, typed by themselves in the window.
      const secret = isSignIn(real) || /\b(pin|otp|sms|token|clave|clau|password|c[oó]digo|codi|kodea?)\b|contrase|pasahitz/i.test(name) || /otp|sms|token|one-time|password|(^|[-_ ])pin([-_ ]|$)/i.test(`${real.getAttribute("autocomplete")} ${real.getAttribute("name")} ${real.id}`);
      const text = tidy(real.value ?? real.textContent ?? ""), value = text && secret ? "(filled in, and not shown)" : text;
      line += ` ${OWN}${number}: write ${name}${value ? ` = ${value}` : ""}${state}] `;
    } else if (children.length > 120 || gaps || inner.length || (children.includes(" / ") && !/^(BUTTON|A)$/.test(el.tagName))) {
      // A whole card that can be pressed: its text is read like any other, and what can be pressed inside it gets a number of its own.
      flush();
      lines.push(`${OWN}${number}: press to open this${state}]`);
      if (!asRows(el, !inner.length)) for (const node of inside(el)) walk(node, !inner.length);
      flush();
    } else line += ` ${OWN}${number}: ${name}${state}] `;
  }
  /** What can be pressed inside this one, without what a component keeps to itself. */
  const within = (el: Element) => all(el).filter((e) => e.getRootNode() === el.getRootNode() && e.matches(CONTROL) && seen(e));
  /** Only a shell around one button or link. Pressing the shell does not always press that. */
  const isShell = (el: Element) => {
    if (el.matches('a,button,summary,label,input,select,textarea,tr,[aria-expanded],[role="tab"],[role="option"],[role="checkbox"],[role="radio"],[role="switch"],[role="combobox"]')) return false;
    const [one, ...others] = within(el);
    return Boolean(one && !others.length && one.matches("a,button") && tidy(one.textContent ?? "") && tidy(one.textContent ?? "") === tidy(el.textContent ?? ""));
  };

  function cells(row: Element): Element[] { return [...row.children].filter((c) => /^T[HD]$/.test(c.tagName)); }
  /** A table, one line for each row. A cell that is empty stays empty, so that no value moves under another heading. */
  function table(el: HTMLTableElement, free: boolean): void {
    if (el.caption && seen(el.caption)) { walk(el.caption, free); flush(); }
    // What is taken out of the page has no place in it. What is only invisible keeps its place.
    const placed = (e: Element) => style(e).display !== "none";
    const rows = [...el.rows].filter((r) => r.closest("table") === el && placed(r));
    const nested = (cell: Element) => cell.querySelector("table") !== null;
    // One with a row of headings, or whose cells name theirs, holds values. Another one with tables inside is mostly there to place things on the page.
    const values = el.getAttribute("role") === "grid" || rows.some((r) => cells(r).length > 1 && (cells(r).every((c) => c.tagName === "TH" && !nested(c)) || cells(r).every((c) => c.hasAttribute("aria-describedby"))));
    const placing = !values && rows.some((r) => cells(r).some(nested));
    const grid: (string | null)[][] = rows.map(() => []);
    /** The rows that are read part after part, each on lines of its own. */
    const apart: (string[] | undefined)[] = [];
    /** Where each column is on the page, by the first cell seen there. */
    const at: DOMRect[] = [];
    let certain = true;
    rows.forEach((row, y) => {
      const own = cells(row).filter(placed) as HTMLTableCellElement[];
      const loose = placing && (own.length < 2 || own.some(nested));
      const from = lines.length;
      // A row that can be pressed as a whole gets a number of its own.
      let mark = "";
      if (!placing && !free && seen(row) && cells(row).some((c) => c.tagName === "TD") && isControl(row)) { control(row as unknown as El); mark = `${squash(line)} `; line = ""; }
      const rest = rows.slice(y).filter((r) => r.parentElement === row.parentElement).length;
      let x = 0;
      for (const cell of own) {
        while (grid[y]![x] !== undefined) x++;
        const visible = seen(row) && seen(cell);
        const start = lines.length;
        if (loose && visible) { walk(cell, free); flush(); if (lines.length === start && own.length > 2) lines.push("(empty)"); }
        const text = !visible ? null : loose ? "(above)" : mark + read(cell, free);
        if (text !== null) mark = "";
        const down = Math.min(cell.rowSpan || rest, rest);
        for (let dy = 0; dy < down; dy++) for (let dx = 0; dx < cell.colSpan; dx++) grid[y + dy]![x + dx] = text === null ? null : !dy && !dx ? text : dy ? (dx ? "" : loose ? text : `${text} (same)`) : "";
        if (text !== null && !loose && cell.colSpan === 1) {
          const box = cell.getBoundingClientRect();
          const middle = box.left + box.width / 2;
          at[x] ??= box;
          if (middle < at[x]!.left - 1 || middle > at[x]!.right + 1) certain = false;
        }
        x += cell.colSpan;
      }
      if (loose) apart[y] = lines.splice(from);
    });
    const width = Math.max(0, ...grid.map((r) => r.length));
    const columns = [...Array(width).keys()].filter((x) => grid.some((r) => typeof r[x] === "string"));
    if (!certain) lines.push(UNCERTAIN);
    grid.forEach((row, y) => {
      if (apart[y]) return void lines.push(...apart[y]);
      if (!seen(rows[y]!)) return;
      // A second table beside this one can go on with the same rows.
      if (!columns.some((x) => row[x])) return void (values && box(rows[y]!).height > 10 && lines.push("(empty row)"));
      const text = columns.length === 1 ? row[columns[0]!]! : columns.filter((x) => !placing || x < row.length).map((x) => row[x] ?? "").join(certain ? " | " : " / ");
      lines.push([rows[y]!, rows[y]!.parentElement!, el].some(isStruck) ? `(struck out: ${text})` : text);
    });
  }
  const UNCERTAIN = "(the tool is not certain which heading each value belongs to in lines with \" / \": look at them in the Chrome window)";
  /** A small mark that is only a colour, whose title says what it means. */
  const dot = (cell: Element) => { const mark = [cell, ...all(cell)].find((e) => e.getAttribute("title") && seen(e) && box(e).width < 40 && !/^rgba\(.*, 0\)$/.test(style(e).backgroundColor)); return mark ? `(sign "${tidy(mark.getAttribute("title")!).replaceAll("|", "¦")}")` : ""; };
  /** One place of a row. A place with only a sign is not empty. */
  const read = (cell: Element, free: boolean) => alone([cell], free).replaceAll("|", "¦") || dot(cell) || (all(cell).some((e) => e.matches("img,svg,i,canvas") && seen(e) && area(e) > 20) ? "(a sign without words)" : "");

  const isStruck = (el: Element) => style(el).textDecorationLine.includes("line-through");
  const box = (el: Element) => el.getBoundingClientRect();
  /** Nothing to read or press in it, such as a layer over a row that only shows a press. A small part with a title or a picture is a sign. */
  const isBare = (el: Element) => !tidy(el.textContent ?? "") && !(box(el).width < 100 && (el.getAttribute("title") || el.getAttribute("aria-label") || style(el).backgroundImage !== "none")) && ![el, ...all(el)].some((e) => e.matches("img,svg,i,canvas,input,select,textarea,button,a") || ["::before", "::after"].some((p) => /"[^"]+"/.test(e.ownerDocument.defaultView!.getComputedStyle(e, p).content)));
  const known = new Map<Element, Element[][]>();
  /** Rows that are read part after part, because their parts are long. */
  const tooLong = new Set<Element>();
  /** The lines of parts that a person sees side by side in this element, as in a table, whatever the page made them of. */
  const sideBySide = (el: Element): Element[][] => {
    const before = known.get(el);
    if (before) return before;
    const find = (): Element[][] => {
      if (el.getAttribute("role") === "row") {
        const inner = all(el);
        const cells = inner.filter((c) => /^(cell|gridcell|columnheader|rowheader)$/.test(c.getAttribute("role") ?? ""));
        // What stands beside the cells without being one is part of the row too.
        const free = inner.filter((e) => !cells.some((c) => c === e || holds(c, e) || holds(e, c)));
        const parts = [...cells, ...free.filter((e) => !free.some((other) => other !== e && holds(other, e)) && seen(e) && !isBare(e))].filter((c) => style(c).display !== "none").sort((a, b) => (a.compareDocumentPosition(b) & 4 ? -1 : 1));
        // The order on screen counts, unless they stand on several lines.
        return parts.length < 2 ? [] : [parts.every((c) => box(c).top < box(parts[0]!).bottom || box(c).top === box(parts[0]!).top) ? parts.toSorted((a, b) => box(a).left - box(b).left) : parts];
      }
      if ((el.shadowRoot && [...el.shadowRoot.children].some((c) => !/^(SLOT|STYLE|LINK)$/.test(c.tagName))) || el.childElementCount < 1 || [...el.childNodes].some((n) => n.nodeType === 3 && n.nodeValue!.trim())) return [];
      const flat = (e: Element): Element[] => [...e.children].flatMap((c) => (style(c).display === "contents" ? flat(c) : [c]));
      const kids = flat(el).filter((k) => !/^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/.test(k.tagName) && style(k).display !== "none" && !inFront.includes(k) && box(k).width > 1 && !isCaption(k));
      if (kids.length < 2 || !kids.every((k) => style(k).display !== "inline" && !k.querySelector("table"))) return [];
      // One part can be a long remark, but not a whole page beside its menu.
      const long = kids.filter((k) => tidy(k.textContent ?? "").length >= 120 || ((k as HTMLElement).innerText ?? "").trim().split(/\n+/).length > 3);
      if (long.length > 1 || long.some((k) => tidy(k.textContent ?? "").length > 600 || k.querySelector("h1,h2,h3,h4,ul,ol,form,button,input,a"))) { tooLong.add(el); return []; }
      const rows: Element[][] = [];
      for (const kid of kids) {
        const first = rows.at(-1)?.[0];
        if (first && (box(kid).top < box(first).bottom - 1 || Math.abs(box(kid).top - box(first).top) < 2)) rows.at(-1)!.push(kid); else rows.push([kid]);
      }
      for (const row of rows) row.sort((a, b) => box(a).left - box(b).left);
      // Something that stands beside several others is no row, and neither are buttons in a line.
      if (rows.some((r) => r.some((k, i) => i > 0 && box(k).left < box(r[i - 1]!).right - 3))) return [];
      return kids.every((k) => isControl(k) || (k.childElementCount === 1 && isControl(k.firstElementChild!))) ? [] : rows;
    };
    const found = find();
    known.set(el, found);
    return found;
  };
  /** The words of a field that stands beside them. They are already its name. */
  const isCaption = (el: Element) => { const field = el.tagName === "LABEL" ? (el as HTMLLabelElement).control : null; return Boolean(field?.matches(FORM) && !el.contains(field) && seen(field) && !labelOf(field)); };
  /** The row that shows where the columns are: the first of the widest among the rows that follow each other without anything between them, or in the part before them. */
  const guides = new Map<Element, Element[]>();
  const isRow = (el: Element) => sideBySide(el).some((r) => r.length > 1);
  const up = (el: Element): Element | null => el.parentElement ?? (el.getRootNode() as ShadowRoot).host ?? null;
  const down = (el: Element) => [...(el.shadowRoot ?? el).children].filter((c) => !/^(SCRIPT|STYLE|LINK|TEMPLATE)$/.test(c.tagName));
  /** The row inside of parts that hold nothing else, such as a component for each row. */
  const core = (el: Element): Element => { for (let e = el; ; ) { if (isRow(e)) return e; const [one, ...others] = down(e); if (!one || others.length) return el; e = one; } };
  /** The rows in a part of the page, such as the headings and the filters under them. */
  const rowsIn = (el: Element): Element[] => { const inner = core(el); return (isRow(inner) ? [inner] : down(inner).map(core)).filter(isRow); };
  /** Each part of the shorter row begins where one of the longer does. */
  const aligned = (a: Element[], b: Element[]) => { const [short, long] = a.length < b.length ? [a, b] : [b, a]; return short.every((k) => long.some((c) => Math.abs(box(k).left - box(c).left) <= 4)); };
  /** Rows that seem to belong to a longer one, but do not stand under its parts. */
  const doubtful = new Set<Element>();
  /** Rows whose longer one stands somewhere above and can belong to something else: a gap before a value is real, but not a place after the last one. */
  const far = new Set<Element>();
  const guideOf = (el: Element): Element[] => {
    const before = guides.get(el);
    if (before) return before;
    const grid = el.getAttribute("role") === "row" ? el.closest('[role="grid"],[role="table"],[role="treegrid"]') : null;
    const all = grid ? [...grid.querySelectorAll('[role="row"]')] : el.parentElement ? [...el.parentElement.children] : up(el) ? down(up(el)!) : [el];
    const ends = (e: Element) => !grid && !isRow(e) && tidy(e.textContent ?? "") !== "";
    const at = all.indexOf(el);
    const from = all.findLastIndex((e, i) => i < at && ends(e)) + 1;
    const to = all.findIndex((e, i) => i > at && ends(e));
    const block = all.slice(from, to === -1 ? undefined : to);
    const widest = (rows: Element[][]) => rows.reduce((a, b) => (b.length > a.length ? b : a), []);
    let guide = widest(block.flatMap(sideBySide));
    // The headings, or the other rows, can each stand in a part of their own.
    if (!grid && (guide.length || tooLong.has(el))) {
      let unit = el;
      while (up(unit) && down(up(unit)!).length === 1 && up(unit)!.tagName !== "BODY") unit = up(unit)!;
      const home = up(unit);
      const beside = home ? down(home) : [];
      const like = unit === el ? [] : beside.filter((e) => e !== unit && e.tagName === unit.tagName && e.className === unit.className).map(core);
      const list = up(el);
      const above = list?.previousElementSibling ? rowsIn(list.previousElementSibling) : [];
      // Headings can have taken their places from a row before them, and what stands under them must take the same.
      const heads = above.map(guideOf);
      const sure = list && down(list).every(isRow) && above.length === 1 ? heads : [];
      const longer = (rows: Element[][]) => rows.filter((r) => r.length > guide.length);
      const near = longer([...like.flatMap(sideBySide), ...sure]);
      const right = widest([...near, ...longer([...heads, ...beside.slice(0, Math.max(0, beside.indexOf(unit))).map(core).flatMap(sideBySide)])].filter((r) => aligned(r, guide)));
      if (right.length > widest(near.filter((r) => aligned(r, guide))).length) for (const e of block) far.add(e);
      if (right.length) guide = right;
      else if (widest(near).length > 2 && (guide.length > 2 || like.length)) for (const e of block) doubtful.add(e);
    }
    for (const e of block) guides.set(e, guide);
    return guide;
  };
  const LOOSE = "(the parts of the next row stand one after another here, and an empty place does not show: look at it in the Chrome window)";
  /** Where the tool already said that it is not certain. */
  const told = new Set<Element[]>();
  /** Prints rows that are made of other elements than those of a table. A place without a value must be seen as empty, or the next value moves into it. */
  const asRows = (el: Element, free: boolean): boolean => {
    const rows = sideBySide(el);
    if (!naming && tooLong.has(el) && guideOf(el).length > 2) { flush(); lines.push(LOOSE); }
    if (!rows.length) return false;
    const own = rows.reduce((a, b) => (b.length > a.length ? b : a));
    if (own.length < 2) return false;
    const guide = guideOf(el);
    const widest = own.length > guide.length ? own : guide;
    // Two parts are only a row of their own if they stand in another order than in the page's code.
    const turned = rows.some((r) => r.some((k, i) => i > 0 && k.compareDocumentPosition(r[i - 1]!) & 4));
    if (widest.length < (el.getAttribute("role") === "row" || turned || doubtful.has(el) ? 2 : 3)) return false;
    const within = (a: Element, b: Element) => { const middle = box(a).left + box(a).width / 2; return middle >= box(b).left && middle <= box(b).right; };
    /** Some part stands under another column than its place in the row says. Real cells say themselves which one they are. */
    const shifted = (row: Element[]) => el.getAttribute("role") !== "row" && row.length === widest.length && row.some((k, i) => !within(k, widest[i]!) && !within(widest[i]!, k) && widest.some((c) => within(k, c)));
    if (naming) { gap ||= rows.some((r) => r.length > 1 && (r.length < widest.length || shifted(r) || r.some((k) => !tidy((k as HTMLElement).innerText ?? "") && !all(k).some((e) => e.matches("img,svg,i,input,select"))))); return false; }
    for (const row of rows) {
      flush();
      if (row.length === 1) { walk(row[0]!, free); flush(); continue; }
      const places = widest.map((c) => row.filter((k) => within(k, c)));
      const fits = places.every((p) => p.length < 2) && places.flat().length === row.length;
      const parts = row.map((k) => (seen(k) ? read(k, free) : ""));
      if (!parts.some(Boolean)) continue;
      const text = doubtful.has(el) ? parts.join(" / ") : row.length === widest.length && !shifted(row) ? parts.join(" | ") : fits ? places.slice(0, far.has(el) ? places.findLastIndex((p) => p.length) + 1 : undefined).map(([k]) => (k ? parts[row.indexOf(k)]! : "")).join(" | ") : parts.join(" / ");
      // Several columns that each hold a list of their own: a list with a gap looks like a shorter one.
      const lists = new Set(parts.filter((p) => p.includes(" / ")).map((p) => p.split(" / ").length));
      if (!told.has(widest) && (doubtful.has(el) || (!fits && (row.length < widest.length || shifted(row))) || (lists.size > 1 && row.length > 2))) { told.add(widest); lines.push(UNCERTAIN); }
      lines.push(isStruck(el) ? `(struck out: ${text})` : text);
    }
    return true;
  };

  const front = elements.filter((el) => el.matches('dialog[open],[role="dialog"],[role="alertdialog"],[aria-modal="true"],.modal.show,.modal.in,.ui-dialog,.swal2-popup,ion-modal,ion-alert,ion-popover') && seen(el) && area(el) > 0 ||
    // Some pages open a question without calling it one: a box that stays in place, with a button, and that is no bar along an edge.
    (style(el).position === "fixed" && seen(el) && area(el) > 20_000 && el.getBoundingClientRect().top > 0 && el.getBoundingClientRect().width < innerWidth * 0.95 && all(el).some((e) => e.matches("button,a,input") && seen(e))));
  const inFront = front.filter((el) => !front.some((other) => other !== el && other.contains(el)));
  let reading: Element | undefined;

  function pseudo(el: Element, which: "::before" | "::after"): void {
    const style = el.ownerDocument.defaultView!.getComputedStyle(el, which);
    const text = style.content.replace(/attr\(([\w-]+)\)/g, (_all, name: string) => JSON.stringify(el.getAttribute(name) ?? "")).match(/"((?:[^"\\]|\\.)*)"/g)?.map((s) => s.slice(1, -1)).join("");
    if (!text?.trim() || style.display === "none") return;
    if (isIcons(style.fontFamily) || /^[\p{Co}\s]+$/u.test(text)) line += sign(el, labelOf(el) || el.getAttribute("title") || "");
    else if (/[\p{L}\p{N}]/u.test(text) || (!naming && /[<>≤≥±*!%°+↑↓▲▼⇧⇩⬆⬇]/u.test(text))) line += ` ${text} `;
  }

  /** Where the text before this one ends, and whether that was a part that floats beside others. */
  let last: DOMRect | undefined;
  let floated = false;
  /** A short part at the side of a line, such as a value at the right of its name. */
  const isAside = (node: Node) => node.nodeType === 1 && style(node as Element).float !== "none" && tidy(node.textContent ?? "").length < 60 && !/\n/.test(((node as HTMLElement).innerText ?? "").trim());
  /** The page's code can hold the part at the right before the words at its left. */
  const onScreen = (nodes: Node[]): Node[] => {
    const list: Node[] = [];
    let right: Node[] = [];
    let begun = false; // There are words on this line already, so what floats belongs to them and not to the next block.
    for (const node of nodes) {
      if (isAside(node) && style(node as Element).float === "right") { right.unshift(node); continue; }
      // What floats at the left stands on the line of what follows it.
      const ends = node.nodeName === "BR" || (!isAside(node) && (node.nodeType === 1 && !/^(inline|contents)/.test(style(node as Element).display) && seen(node as Element)));
      // What floats at the right above this one belongs to the name before it.
      if (isAside(node)) for (const over of right.filter((e) => box(e as Element).bottom <= box(node as Element).top + 1)) { list.push(over); right = right.filter((e) => e !== over); }
      if (ends && (begun || node.nodeName === "BR")) { list.push(...right); right = []; }
      list.push(node);
      if (ends) { list.push(...right); right = []; }
      begun = ends ? false : begun || ((node.nodeType === 3 || (node.nodeType === 1 && seen(node as Element))) && tidy(node.textContent ?? "") !== "");
    }
    return [...list, ...right];
  };
  /** Lines of a banner that shows one thing after another. shortcut: one with links in it still makes the page another one each time, until a site needs more. */
  const passing = new Set<string>();
  /** All that such a banner holds, in sight or not, so that a new text in it still makes another page. */
  const turning: string[] = [];
  /** "free": inside a control, where nothing else gets a number. */
  function walk(node: Node, free = false): void {
    if (node.nodeType === 3) {
      let text = node.nodeValue!.replaceAll(OWN, "");
      if (text.trim()) {
        const parent = (node.parentElement ?? (node.getRootNode() as ShadowRoot).host)!;
        const fonts = style(parent).fontFamily;
        // The letters of a font of signs are only the name of a picture.
        if (isIcons(fonts) || /^[\p{Co}\s]+$/u.test(text)) { line += sign(parent, /[\p{L}\p{N}]/u.test(text) ? text : ""); return; }
        if (isGreek(fonts)) text = text.replace(/\p{Co}+/gu, "(a sign without words)").replace(/(?<!\()\b\p{L}+/gu, (m) => ` (sign "${m}" of the font Symbol)`);
        const range = node.ownerDocument!.createRange();
        range.selectNodeContents(node);
        const boxes = range.getClientRects();
        // Two texts that a person sees apart are no single word or number, also where the page has no space between them.
        if (/\S$/.test(line) && /^\S/.test(text) && last && boxes[0] && (boxes[0].left - last.right > 1.5 || boxes[0].top > last.bottom - 1)) line += " ";
        if (floated && last && boxes[0] && boxes[0].top > last.bottom - 1) flush();
        floated = false;
        last = boxes[boxes.length - 1];
      }
      line += text;
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as El;
    if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|HEAD|LINK|META|OPTION|DATALIST)$/.test(el.tagName)) return;
    if (el.tagName === "BR") return flush();
    if (el !== reading && inFront.includes(el)) return;
    if (el.tagName !== "SLOT" && style(el).display !== "contents" && !seen(el)) return;
    const css = style(el);
    if (el.matches("img,svg,canvas,video,object,embed")) {
      const said = signOf(el);
      if (said) line += ` (${said}) `;
      const words = [...el.querySelectorAll("text")].map((t) => t.textContent).join(" ");
      if (words && !said) line += ` ${words} `;
      if (!words && !said && area(el) <= 20_000) line += sign(el);
      if ((/^(CANVAS|OBJECT|EMBED|VIDEO)$/i.test(el.tagName) || !said) && area(el) > 20_000) { pictures++; flush(); lines.push("(here the page shows a picture or a document that the tool does not read)"); }
      return;
    }
    if (/^I?FRAME$/.test(el.tagName)) {
      const frame = frameOf(el);
      flush();
      if (papers.includes((el as unknown as HTMLIFrameElement).src)) lines.push("(here the page shows a document)");
      else if (frame?.body && frame.contentType !== "application/pdf") walk(frame.body, free);
      else if (area(el) > 10_000) {
        const src = (el as unknown as HTMLIFrameElement).src;
        if (frame) pictures++; else elsewhere.add(/^https?:/.test(src) ? new URL(src).host : "another site");
        lines.push("(here the page shows a part that the tool does not read)");
      }
      return flush();
    }
    const label = labelOf(el) || tidy(el.getAttribute("title") ?? "");
    if (label && isIcons(css.fontFamily) && !el.childElementCount) { line += ` (${label}) `; return; }
    if (!el.childNodes.length && css.backgroundImage !== "none" && area(el) > 20 && area(el) < 5_000 && !isControl(el)) line += sign(el, label);
    if (!free && isControl(el) && !isShell(el)) { const block = !css.display.startsWith("inline"); if (block) flush(); control(el); if (block) flush(); return; }
    if (el.tagName === "TABLE" && (el as unknown as HTMLTableElement).rows.length) { flush(); table(el as unknown as HTMLTableElement, free); return; }
    if (asRows(el, free)) return;
    if (el.tagName === "DETAILS" && !(el as unknown as HTMLDetailsElement).open) { for (const child of el.children) if (child.tagName === "SUMMARY") { flush(); walk(child, free); flush(); } return; }
    // The words of a field are already its name.
    const own = el.tagName === "LABEL" && !free ? (el as unknown as HTMLLabelElement).control : null;
    if (own?.matches(FORM) && seen(own) && !labelOf(own)) { if (el.contains(own)) walk(own); return; }
    const aside = isAside(el);
    const block = !aside && (!/^(inline|contents)/.test(css.display) || /^(LI|DT|DD)$/.test(el.tagName));
    if (block || (aside && last && box(el).top > last.bottom - 1)) flush();
    if (aside) line += " ";
    const heading = /^H[1-6]$/.test(el.tagName) || el.getAttribute("role") === "heading";
    const from = lines.length;
    const struck = isStruck(el) && tidy(el.textContent ?? "") !== "";
    if (struck) line += " (struck out: ";
    // x10 with a raised 9 is not x109.
    if ((el.tagName === "SUP" || css.verticalAlign === "super") && /\S$/.test(line)) line += "^";
    pseudo(el, "::before");
    for (const child of onScreen(inside(el))) walk(child, free);
    pseudo(el, "::after");
    if (aside) { line += " "; floated = true; }
    if (el.matches('.carousel,.slick-slider,.swiper,.swiper-container,.owl-carousel,marquee,[aria-roledescription="carousel"]')) { flush(); for (const l of lines.slice(from)) if (!l.includes(OWN) && !/\d/.test(l)) passing.add(l); turning.push(tidy(el.textContent ?? "").split(" ").sort().join(" ")); }
    if (struck) line += ") ";
    if (block) flush(); else line += /^(TD|TH)$/.test(el.tagName) ? " " : "";
    if (heading && !free && lines.length === from + 1) lines[from] = `# ${lines[from]}`;
  }

  for (const part of inFront) { lines.push("== In front of the page =="); reading = part; walk(part); flush(); }
  const inFrontOf = controls.length;
  if (inFront.length) lines.push("== The page behind it ==");
  reading = undefined;
  walk(document.body);
  flush();
  const steadyLines = lines.filter((l) => !passing.has(l));
  const finish = (l: string) => l.replace(/\[(?=\s*\d+\s*:)/g, "(").replaceAll(OWN, "[");
  lines = lines.map(finish);

  if (lines.some((l) => /\b(tu|su|la|teva|seva|vostra) sess?i[oó]n? (ha|s'ha) (caduca|expira)[dt]/i.test(l))) return { ...empty, stamp: "login", login: true };

  // Two lists of the same names on two days must not have the same stamp, but a clock must not change it.
  // Only a line that is nothing but a clock of now, or the time left of a session.
  const now = Date.now();
  const isClock = (l: string) => {
    if (l.includes("|") || /\[\d+: /.test(l) || l.length > 90) return false;
    const [, h, m] = /^\D{0,30}(?:\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\D{1,5})?(\d{1,2}):(\d{2}):\d{2}\D{0,10}$/.exec(l) ?? [];
    return Boolean(h) && Math.abs(new Date(now).setHours(Number(h), Number(m)) - now) < 120_000;
  };
  // The time left to confirm goes down while the rider reads. Only that time is left out.
  const FILLERS = "(?:[\\s:,.]|(?:de|del|en|la|su|le|te|els|un|unos|solo|s[oó]lo|dentro|por|para|per|confirmar|inactividad|autom[aá]ticamente|autom[aà]ticament|aproximadamente|tiempo|temps|tempo|restante|restant|m[aá]ximo|sesi[oó]n|sessi[oó]|reserva|minutos)(?=[\\s:,.\\d]))*";
  const LEFT = new RegExp(`((?:^|[^\\p{L}])(?:dispone|disposa|disposes|quedan?|restan?|falten|faltan|tiempo|temps|tempo|caduca\\p{L}*|expira\\p{L}*|(?:sesi[oó]n?|sessi[oó])[^\\d\\n|[]{0,20}(?:termina|finaliza|cierra|cerrar|tancar)\\p{L}*)${FILLERS})(?:\\d{1,2}\\s*:\\s*\\d{2}(?:\\s*:\\s*\\d{2})?|(?:\\d{1,2} ?(?:min\\p{L}*|m|seg\\p{L}*|s)(?!\\p{L})[\\sy:,]*)+)`, "giu");
  // Any other time that goes down by itself is known by just that: the same line, a moment later, with a little less time in it.
  const memory = globalThis as unknown as { vialo?: { at: number; lines: string[]; down: Map<number, number> } };
  const seenBefore = memory.vialo;
  const down60 = seenBefore?.down ?? new Map<number, number>();
  const shape = (l: string) => l.replace(/\d+/g, "#");
  const plainLines = steadyLines.filter((l) => !l.includes(OWN));
  // Another page, or the same with something else on it: then nothing is known of its lines any more.
  if (seenBefore?.lines.length !== plainLines.length || plainLines.some((l, i) => shape(l) !== shape(seenBefore.lines[i]!))) down60.clear();
  else for (const [i, l] of plainLines.entries()) {
    const old = seenBefore.lines[i]!;
    if (old === l) continue;
    const [a, b] = [old, l].map((t) => t.match(/\d+/g)!.map(Number)) as [number[], number[]];
    const from = b.findIndex((n, i) => n !== a[i]);
    const to = b.findLastIndex((n, i) => n !== a[i]);
    // A day can become the one before it too: only seconds count, written as 4:59 or with their name.
    const place = [...l.matchAll(/\d+/g)][to]!;
    if (!l.slice(0, place.index).endsWith(":") && !/^\s*(s|"|seg\p{L}*)(?!\p{L})/iu.test(l.slice(place.index + place[0].length))) continue;
    const seconds = (n: number[]) => n.slice(from, to + 1).reduce((sum, x) => sum * 60 + x, 0);
    const less = seconds(a) - seconds(b);
    if (to - from < 3 && now - seenBefore.at < 3_000 && less > 0 && less <= (now - seenBefore.at) / 1000 + 2) down60.set(i, to);
  }
  memory.vialo = { at: now, lines: plainLines, down: down60 };
  const timeless = (l: string) => {
    const last = down60.get(plainLines.indexOf(l));
    if (last === undefined) return l;
    const numbers = [...l.matchAll(/\d+/g)];
    let first = last;
    // The minutes and the hours before those seconds.
    while (first > 0 && /^\s*(:|(h|m)\p{L}*[\s,.]*((y|e|i|eta)\s+)?)\s*$/iu.test(l.slice(numbers[first - 1]!.index + numbers[first - 1]![0].length, numbers[first]!.index))) first--;
    return l.slice(0, numbers[first]!.index) + l.slice(numbers[last]!.index + numbers[last]![0].length);
  };
  const steady = steadyLines.map(timeless).map(finish).filter((l) => !isClock(l)).join("\n").replace(LEFT, "$1") + turning.join("\n");
  let [h1, h2] = [0xdeadbeef, 0x41c6ce57];
  for (const char of `${location.pathname}${location.hash}\n${steady}`) { const c = char.codePointAt(0)!; h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
  const stamp = [h1, h2].map((h) => (h >>> 0).toString(16).padStart(8, "0")).join("").slice(0, 15) + "f"; // A letter at the end: no long number, which would be shortened for an AI.

  if (q.op === "look") {
    const simple = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const PAGER = /^((siguientes?|seguents?|seguintes?|hurrengoak?|next)( (pagina|page|orria|resultad?t?[oa]?s|citas|cites|\d+))?|(pagina|orria|page) (siguiente|seguent|seguinte|\d+)|(mostrar|ver|cargar|veure|carregar|amosar|cargar|ikusi|load|show) (mas|mes|mais|gehiago|more)( (?!informaci)\w+){0,2}|(mas|mes|mais) (resultad?t?[oa]?s|citas|cites|informes|documentos))$/;
    const more = controls.some((c) => !c.off && (PAGER.test(simple(c.name)) || /^[›»>]+$/.test(c.name) || /pag(ina|ing|er)/i.test(c.el.closest("[class*='pagin' i]")?.className?.toString() ?? "") && /^\d+$/.test(c.name))) ||
      elements.some((el) => el.matches("cdk-virtual-scroll-viewport,ion-infinite-scroll:not([disabled]),.v-virtual-scroll") && seen(el));
    return { stamp, title: tidy(document.title), lines, controls: controls.map((c) => ({ ...c, el: undefined })), loading, login: false, bank: false, captcha, pdf: papers.length > 0, elsewhere: [...elsewhere], pictures, front: inFront.length ? inFrontOf : null, more } satisfies Look;
  }

  // From here on something is pressed or written, once, and only on the very page that the person saw.
  if (stamp !== q.stamp) return { pressed: false, why: "changed" } satisfies Pressed;
  const chosen = controls[q.number - 1];
  if (!chosen) return { pressed: false, why: "missing" } satisfies Pressed;
  if (chosen.off) return { pressed: false, why: "off" } satisfies Pressed;
  if (chosen.outside || chosen.barred || chosen.kind === "file") return { pressed: false, why: "refused" } satisfies Pressed;
  const { el } = chosen;
  el.scrollIntoView({ block: "center", behavior: "instant" });
  const rect = el.getClientRects()[0] ?? el.getBoundingClientRect();
  const [clientX, clientY] = [rect.left + rect.width / 2, rect.top + rect.height / 2];
  // A person could not press what lies under something else.
  const top = (el.getRootNode() as Document).elementFromPoint(clientX, clientY);
  if (!(q.op === "press" && q.over) && (!top || !(holds(el, top) || holds(top, el)))) return { pressed: false, why: "covered" } satisfies Pressed;
  const view = el.ownerDocument.defaultView as unknown as typeof globalThis;
  const real = boxOf(el) ?? el;

  if (q.op === "fill") {
    const norm = (s: string) => tidy(s).toLowerCase();
    if (real.tagName === "SELECT") {
      const list = real as unknown as HTMLSelectElement;
      const same = [...list.options].filter((o) => !o.disabled && norm(o.text) === norm(q.value));
      // Two entries with the same name can be two people.
      if (same.length !== 1) return { pressed: false, why: "not a choice" } satisfies Pressed;
      list.selectedIndex = same[0]!.index;
    } else if (chosen.kind === "field") {
      el.focus();
      if (el.isContentEditable) el.textContent = q.value;
      // A page made with a framework notices only a value that is set the way the browser itself does.
      else Object.getOwnPropertyDescriptor((el.tagName === "TEXTAREA" ? view.HTMLTextAreaElement : view.HTMLInputElement).prototype, "value")!.set!.call(el, q.value);
    } else return { pressed: false, why: "not a choice" } satisfies Pressed;
    for (const name of ["input", "change"]) real.dispatchEvent(new view.Event(name, { bubbles: true, composed: true }));
    if (chosen.kind === "field") el.blur();
    return { pressed: true } satisfies Pressed;
  }
  // The same steps as a real press: some pages listen to the first, others to the last.
  const event = { bubbles: true, cancelable: true, composed: true, clientX, clientY, view: el.ownerDocument.defaultView, button: 0 };
  // A button that lies on this one is another button.
  const other = controls.some((c) => c.el !== el && holds(el, c.el) && top && holds(c.el, top));
  const target = (top && holds(el, top) && !other ? top : el) as El;
  target.dispatchEvent(new view.PointerEvent("pointerdown", { ...event, isPrimary: true, pointerType: "mouse" }));
  target.dispatchEvent(new view.MouseEvent("mousedown", event));
  target.dispatchEvent(new view.PointerEvent("pointerup", { ...event, isPrimary: true, pointerType: "mouse" }));
  target.dispatchEvent(new view.MouseEvent("mouseup", event));
  el.click();
  return { pressed: true } satisfies Pressed;
}
