import type { Control } from "./look.js";

/** Letters and digits only, so that accents, capitals and signs do not matter. */
export const plainWords = (text: string) => text.normalize("NFD").replace(/[\p{M}\p{Cf}]/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

const any = (...words: string[]) => new RegExp(words.join("|"));

/** Left to the rider, whoever asks. In Spanish, Catalan, Galician, Basque and English. */
const RIDER_ONLY = any(
  // Pays, or goes to pay: with a bank card saved in the account, this press alone can charge it.
  "\\b(pagar|abonar|pague|paga|pago|pagament|pagamento|ordaindu|ordainketa|pay|payment|checkout|bizum|visa|mastercard|paypal)\\b",
  "\\b(realizar|finalizar|confirmar|completar|tramitar|terminar|efectuar|formalizar|finalitzar|realitzar|tramitar|completa|finaliza|confirma|realiza|finalitza|realitza) (la |el |mi |tu |su |teva |meva )?(compra|pedido|recarga|recarrega|carrega|comanda|operacion|operacio|venta)\\b", "\\bcomprar (ahora|ara|agora|ya)\\b", "\\b(buy|order|place order) now\\b",
  // Pays by itself later, or keeps a bank card.
  "\\b(auto ?recarga|auto ?recarrega|domicili\\w+|recurrente|recurrent|suscri\\w+|subscri\\w+)\\b", "\\b(recarga|recarrega|carrega|renovacion|renovacio|pago)s? (automatic|periodic|recurrent)\\w*", "\\bautomatic\\w* (top ?up|recarga)",
  "\\b(guardar|recordar|anadir|agregar|registrar|desar|afegir|save|add) (la |esta |una |mi |nueva |nova )*(tarjeta|targeta|tarxeta|card) (bancaria|de credito|de debito|de credit|de debit)",
  // Moves money or ends something for good.
  "\\b(transferir|traspas\\w+|transfer|reembols\\w+|devolu\\w+|devolver|refund)\\b", "\\b(eliminar|borrar|esborrar|suprimir|cancelar|dar de baja|darse de baja|donar de baixa|tancar|cerrar|pechar|delete) (la |el |a |o |mi |tu |su |meu |teu |meva |teva |mina |tua |esta |este )*(cuenta|compte|conta|usuario|usuari|perfil|account|registro)\\b", "\\b(dar|donar) ?(se|me)? de (baja|baixa)\\b", "\\b(solicitar|tramitar|pedir|confirmar) (la |el |mi )?(baja|baixa)\\b", "\\bbaja (de|del) (la |mi )?(usuario|cuenta|servicio)\\b", "\\bkontua (ezabatu|itxi)\\b",
  // Signs in or out, and who the rider is.
  "\\b(contrasena|contrasenya|contrasinal|pasahitza|password|clave|pin)\\b", "\\b(iniciar|inicia|inicie|inicio de|iniciar la) (sesion|sessio)\\b", "\\b(log ?in|sign ?in|identificarse|identificar me|saioa hasi)\\b", "\\b(cerrar|cierra|pechar|tancar?|finalizar) (la |tu |mi )?(sesion|sessio)\\b", "\\b(descon+ecta(r|t|te|rse)?|salir|sair|sortir|surt|logout|log out|sign out|saioa itxi|irten)\\b",
  "\\b(registr(o(?! de (viajes|usos|recargas|movimientos)\\b)|arse|arme|ate|a t|e se)|crear (una |tu |mi )?(cuenta|compte|conta)|crea (tu|una) cuenta|sign up)\\b", "\\b(modificar|actualizar|actualitzar|editar|cambiar|canviar) (los |tus |sus |mis |el |la |les |meus |meves |teves |mi |tu |su )*(datos|dades|perfil|telefon|correo|correu|email|direccion|domicili)",
);
/** Whether these words are about something that is the rider's. "Recargar sin registro" does not register anybody. */
export const isRiders = (text: string) => RIDER_ONLY.test(plainWords(text).replace(/\b(sin|sense) (registr\w+|iniciar (sesion|sessio))\b/g, ""));
/** Whole names. On some of these sites that button is the last one before the money moves (TIB "Cargar", Barik "Comprar", Burgos "Cargar saldo"). */
const LAST = /^(comprar|cargar|carrega|carregar|erosi|kargatu)( (el )?saldo)?$/;
/** A tick or an entry of a list that keeps the bank card, or pays by itself from then on. In the words of Metro de Málaga: "Deseo almacenar mi tarjeta de crédito". */
const KEEPS = /\b(guard|record|recuerd|almacen|desa|save|gorde)\w*\b.*\b(tarjeta|targeta|tarxeta|txartela|card)|\bauto ?recarr?e?ga|\b(recarga|recarrega|top ?up)s? (automatic|periodic|recurrent)|\bautomatic\w* (recarga|recarrega|top ?up)/;
export const keepsCard = (value: string) => KEEPS.test(plainWords(value));
/** A bank card saved in the account, as "Visa **** 1234" or "terminada en 1234". With one, any button of the page can be the one that pays. */
export const showsSavedCard = (lines: string[]) => lines.map((l) => l.replace(/\b(dni|nif|nie|m[oóò]bil|m[oó]vil|tel[eéè]fono?)(?![\p{L}])[^\p{L}]*/giu, " ")).some((l) =>
  /(?:[*•·●]{2,}|(?:\b|\d)x{4,}|\.{4,})[ -]?\d{4}\b/i.test(l) ||
  // Logos of accepted cards stand beside "© 2026" and amounts.
  /\b(visa|mastercard|maestro|american express|amex)\b(?:(?!©|copyright).){0,30}\b\d{4}\b(?!\s*\p{Sc})/iu.test(l) ||
  /\b(?:(?:termina|acaba)(?:d[ao])?|finalitzada|ending|ends) \p{L}{2,3}\W{1,3}\d{4}\b/iu.test(l));
/** Cookies: refusing them changes nothing for the rider. */
const NO_COOKIES = /^(rechazar|rebutjar|denegar|rexeitar|reject)( all| todo| todas| tot| totes)?( las| les| the)?( cookies)?( opcionales| no necesarias)?$/;
const CHANGES = /\b(anul|cancel|elimin|borrar|esborra|suprimi|confirm|reserv|solicit|sol licit|pedir|enviar|guardar|desar|gorde|grabar|registrar|acept|accept|onartu|modific|cambi|canvi|aldatu|renov|marcar|tramit|finaliz|(des)?bloquear|(des)?bloquejar|(des)?activar|validar|asignar|(des)?vincular|asociar|anadir|afegir|engadir|gehitu|si$|bai$|ok$)/;
/** Choosing one of these says something in the rider's name. */
const DECLARES = /\b(acept(o|a|ar)|accept(o|a|ar)|consent|consient|autoriz|autoritz|declar|he leid|he llegit|lin e acepto|confirm|de acuerdo|d acord|onartzen|ados nago)/;
/** Whole names that only show something, or go back. */
const SHOWS = /^((ver|veure|ikusi|consultar?|mostrar|visualizar|abrir|obrir|volver|tornar|itzuli|atras|enrere|cerrar|tancar|pechar|itxi|buscar|cercar|filtrar|filtros?|limpiar|ordenar|imprimir|inicio|inici|hasiera|menu|detalles?|detall|informacion|mas|mes|menos|anterior(es)?|primera|ultima|saldo|movimientos|moviments|historial|viajes|viatges|caducidad|cargar mas|carregar mes|cargar mais)( (a|al|el|la|los|las|els|les|de|del|en|mi|mis|mas|mes|su|sus|todos?|todas?|tots|totes|saldo|movimientos|moviments|historial|viajes|viatges|recargas?|recarregues|tarjetas?|targetes?|targeta|titulos?|titols?|bonos?|abonos?|caducidad|detalles?|detall|listado|lista|llista|inicio|inici|menu|pagina|ultimos|ultimas|informacion|ventana|\d{1,4}))*|(pagina )?\d{1,4})$/;
/** A button that opens a menu of what can be done, and does none of it. In the words of T-mobilitat: "Accions". */
const MENU = /^((mas|mes|mais|more|ver|veure|ikusi) )?(acciones|accions|opciones|opcions|actions|options|ekintzak|aukerak)\b/;
/** Names of the parts of an account, made of these words only: "Les meves targetes", "Historial de recàrregues", "Últimas validaciones". */
const LISTS = (() => {
  const part = "(comprobar|consultar) (la )?(tarjeta|targeta)|tarjetas|targetes|tarxetas|txartelak|(mi|la meva|a mina|nire) (tarjeta|targeta|tarxeta|txartela)|titulos|titols|bonos|abonos|abonaments|recargas|recarregues|movimientos|moviments|movementos|mugimenduak|viajes|viatges|viaxes|bidaiak|validaciones|validacions|usos|suports|soportes|consumos|consums|operaciones|operacions|saldos?|saldoa|caducidad|caducitat|caducidade|validez|validesa|vigencia|actividad|activitat|historial|historico|historic|cuenta|compte|conta|kontua|perfil|(area|zona) personal|facturas|factures|compras|compres|informacion|informacio|detalles|detalls|detall";
  const glue = "gestion|gestio|gestionar|comprobar|online|datos personales|dades personals|zona|el|la|els|les|los|las|os|as|mis?|meus?|meves|nire|tus?|teus?|teves|sus?|seus?|seves|ultim[oa]s|ultimes|ultims|azken|consulta|consultar|ver|veure|ikusi|resumen|resum|extractos?|extracte|general|expirats|expirados|fisicos|fisics|realizados|listado|llistat|area|de|del|dels|d|en|e|y|i|eta|transporte?";
  return new RegExp(`^(?=.*\\b(${part})\\b)((${part}|${glue})( |$))+$`);
})();
/** Beside CHANGES, what a button with an unknown name may still order while the rider only asks about the card. */
const ORDERS = /\b(compr[aeo]\w*|contrat\w*|recarreg\w*|recarg\w*|carreg\w*|carga\w*|canje\w*|bescanvi\w*|regal\w*|alta|duplica\w*|perd\w*|rob\w*|denunci\w*|extravi\w*|paus\w*|congel\w*|emitir|emetre|demana\w*|generar?|traslad\w*|actuali[tz]\w*|nuev[oa]|nova|nou|crear?|compart\w*|unir\w*|enlla\w*|enlaz\w*|introdu\w*|add|new|buy|order|renew|block|delete|remove|send|submit|update|euros?|eur)\b/;
/** Whatever its address says: "+ Info" orders nothing. */
const INFO = /^((mas|mes|mais|more) )?info(rmacion|rmacio|rmation)?$/;
/** A drawing without words that is known to only show something. */
const SHOWING_SIGN = /^no words sign (?=.*(info|detal|\bver\b|view|eye|search|busc|menu|next|prev|chevron|arrow|expand))/;
/** On a link these say nothing about where it leads. */
const VAGUE = /^(si|bai|ok|continuar|continua|jarraitu|seguir|siguiente|finalizar|entendido|dacord|no words.*)$/;

/**
 * "never": Vialo does not press it, the rider can. "yes": it can change or order something, so the rider says yes to it first.
 * "free": it only shows something, or fills in a form that is not sent yet.
 * What nobody knows needs a yes, but not while the rider only asks about the card ("looking"): every site has names of its own for what
 * opens the details ("Accions", "+ Info"), and a list of them is never complete. What pays, changes or orders is still known by its words.
 */
export function risk(control: Control, looking = false): "free" | "yes" | "never" {
  const name = plainWords(control.name);
  if (control.kind === "file" || control.outside || control.barred) return "never";
  // A field or a choice is not sent yet, and "how to pay" is one of them.
  const waits = control.kind === "field" || control.kind === "choice";
  if (!waits && isRiders(control.name + control.hint) && !(SHOWS.test(name) && !control.acts)) return "never";
  if (!waits && LAST.test(name)) return control.kind === "link" ? "yes" : "never";
  if (control.kind === "field") return "free";
  if (control.kind === "choice") return name.startsWith("no words") || keepsCard(name) ? "never" : riskyChoice(control.name) ? "yes" : "free";
  if (NO_COOKIES.test(name)) return "free";
  if (looking && INFO.test(name) && !control.hint) return "free";
  const changes = CHANGES.test(name) || control.acts;
  if (LISTS.test(name) && !changes) return "free";
  if (control.toggle || MENU.test(name) || SHOWS.test(name)) return changes && !SHOWS.test(name) ? "yes" : control.acts ? "yes" : "free";
  if (changes) return "yes";
  if (control.kind === "link") return VAGUE.test(name) || DECLARES.test(name) ? "yes" : "free";
  if (!looking || ORDERS.test(name) || DECLARES.test(name) || /\p{Sc}/u.test(control.name)) return "yes";
  return !VAGUE.test(name) || SHOWING_SIGN.test(name) ? "free" : "yes";
}

/** Choosing this entry of a list says or orders something at once, or keeps a bank card. */
export const riskyChoice = (value: string) => { const w = plainWords(value); return DECLARES.test(w) || /\b(guardar|recordar|desar|save|automatic\w*|auto ?recarga|domicili\w+)\b/.test(w); };

/** A card, ID, phone or bank number, also with spaces. A date or an amount is none. */
export const isPersonalNumber = (value: string) => {
  const rest = value.replace(/\b\d{1,2}[/.-]\d{1,2}[/.-]\d{4}\b|\b\d{4}-\d{2}-\d{2}\b/g, " ");
  return /\d{7,}/.test(rest.replace(/(?<=\d)[ .-](?=\d)/g, ""));
};

/** What an AI gets of the numbers on a page: enough to tell two cards apart. The rider sees all of them in the window. */
export const maskNumbers = (text: string) => text
  // From seven digits on, as in isPersonalNumber. A day written as 20261230 is none.
  .replace(/(?<![\d.,])(?!20\d{2}[01]\d[0-3]\d(?!\d))\d{7,9}(?![\d\p{L}]|[.,]\d)/gu, (n) => `…${n.slice(-4)}`)
  .replace(/(?<!\d)(?:\d{10,}|\d{4}(?:[ -]\d{4}){2,}(?:[ -]\d{1,4})?)\b/g, (n) => `…${n.replace(/\D/g, "").slice(-4)}`)
  .replace(/\b(?:[XYZxyz]-?\d{7}|\d{8})(?:[ -]?[A-Z]|[a-z])\b/g, "(ID number)");
