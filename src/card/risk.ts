import type { Control } from "./look.js";

/** Letters and digits only, so that accents, capitals and signs do not matter. */
export const plainWords = (text: string) => text.normalize("NFD").replace(/[\p{M}\p{Cf}]/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

const any = (...words: string[]) => new RegExp(words.join("|"));

/** Left to the rider, whoever asks. In Spanish, Catalan, Galician, Basque and English. */
const RIDER_ONLY = any(
  // Pays, or goes to pay: with a bank card saved in the account, this press alone can charge it.
  "\\b(pagar|pague|paga|pago|pagament|pagamento|ordaindu|ordainketa|pay|payment|checkout|bizum|visa|mastercard|paypal)\\b",
  "\\b(realizar|finalizar|confirmar|completar|tramitar|terminar|efectuar|formalizar|finalitzar|realitzar|tramitar|completa|finaliza|confirma) (la |el |mi |tu |su |teva |meva )?(compra|pedido|recarga|carrega|comanda|operacion|operacio|venta)\\b", "\\bcomprar (ahora|ara|agora|ya)\\b", "\\b(buy|order|place order) now\\b",
  // Pays by itself later, or keeps a bank card.
  "\\b(auto ?recarga|auto ?recarrega|domicili\\w+|recurrente|recurrent|suscri\\w+|subscri\\w+)\\b", "\\b(recarga|recarrega|carrega|renovacion|renovacio|pago)s? (automatic|periodic|recurrent)\\w*", "\\bautomatic\\w* (top ?up|recarga)",
  "\\b(guardar|recordar|anadir|agregar|registrar|desar|afegir|save|add) (la |esta |una |mi |nueva |nova )*(tarjeta|targeta|tarxeta|card) (bancaria|de credito|de debito|de credit|de debit)",
  // Moves money or ends something for good.
  "\\b(transferir|traspas\\w+|transfer|reembols\\w+|devolu\\w+|devolver|refund)\\b", "\\b(eliminar|borrar|esborrar|suprimir|cancelar|dar de baja|darse de baja|donar de baixa|tancar|cerrar|delete) (la |el |mi |tu |su |meva |teva |esta |este )*(cuenta|compte|conta|usuario|usuari|perfil|account|registro)\\b", "\\bdar(se|me)? de baja\\b",
  // Signs in or out, and who the rider is.
  "\\b(contrasena|contrasenya|contrasinal|pasahitza|password|clave|pin)\\b", "\\b(iniciar|inicia|inicie|inicio de|iniciar la) (sesion|sessio)\\b", "\\b(log ?in|sign ?in|identificarse|identificar me|saioa hasi)\\b", "\\b(cerrar|pechar|tancar|finalizar) (la |tu |mi )?(sesion|sessio)\\b", "\\b(desconectar(se)?|salir|sair|sortir|logout|log out|sign out|saioa itxi|irten)\\b",
  "\\b(registr(o|arse|arme|ate|a t|e se)|crear (una |tu |mi )?(cuenta|compte|conta)|crea (tu|una) cuenta|sign up)\\b", "\\b(modificar|actualizar|actualitzar|editar|cambiar|canviar) (los |tus |sus |mis |el |la |les |meus |meves |teves |mi |tu |su )*(datos|dades|perfil|telefon|correo|correu|email|direccion|domicili)",
);
/** Whole names. On some of these sites that button is the last one before the money moves (TIB "Cargar", Barik "Comprar", Burgos "Cargar saldo"). */
const LAST = /^(comprar|cargar|carrega|carregar|erosi|kargatu)( (el )?saldo)?$/;
/** Cookies: refusing them changes nothing for the rider. */
const NO_COOKIES = /^(rechazar|rebutjar|denegar|rexeitar|reject)( all| todo| todas| tot| totes)?( las| les| the)?( cookies)?( opcionales| no necesarias)?$/;
const CHANGES = /\b(anul|cancel|elimin|borrar|esborra|suprimi|confirm|reserv|solicit|sol licit|pedir|enviar|guardar|desar|gorde|grabar|registrar|acept|accept|onartu|modific|cambi|canvi|aldatu|renov|marcar|tramit|finaliz|(des)?bloquear|(des)?bloquejar|(des)?activar|validar|asignar|(des)?vincular|asociar|anadir|afegir|engadir|gehitu|si$|bai$|ok$)/;
/** Choosing one of these says something in the rider's name. */
const DECLARES = /\b(acept(o|a|ar)|accept(o|a|ar)|consent|consient|autoriz|autoritz|declar|he leid|he llegit|lin e acepto|confirm|de acuerdo|d acord|onartzen|ados nago)/;
/** Whole names that only show something, or go back. */
const SHOWS = /^((ver|veure|ikusi|consultar?|mostrar|visualizar|abrir|obrir|volver|tornar|itzuli|atras|enrere|cerrar|tancar|pechar|itxi|buscar|cercar|filtrar|filtros?|limpiar|ordenar|imprimir|inicio|inici|hasiera|menu|detalles?|detall|informacion|mas|mes|menos|anterior(es)?|primera|ultima|saldo|movimientos|moviments|historial|viajes|viatges|caducidad)( (a|al|el|la|los|las|els|les|de|del|en|mi|mis|mas|mes|su|sus|todos?|todas?|tots|totes|saldo|movimientos|moviments|historial|viajes|viatges|recargas?|recarregues|tarjetas?|targetes?|targeta|titulos?|titols?|bonos?|abonos?|caducidad|detalles?|detall|listado|lista|llista|inicio|inici|menu|pagina|ultimos|ultimas|informacion|ventana|\d{1,4}))*|(pagina )?\d{1,4})$/;
/** On a link these say nothing about where it leads. */
const VAGUE = /^(si|bai|ok|continuar|continua|jarraitu|seguir|siguiente|finalizar|entendido|dacord|no words.*)$/;

/**
 * "never": Vialo does not press it, the rider can. "yes": it can change or order something, so the rider says yes to it first.
 * "free": it only shows something, or fills in a form that is not sent yet. What nobody knows needs a yes.
 */
export function risk(control: Control): "free" | "yes" | "never" {
  const name = plainWords(control.name);
  if (control.kind === "file" || control.outside || control.barred) return "never";
  // A field or a choice is not sent yet, and "how to pay" is one of them.
  const waits = control.kind === "field" || control.kind === "choice";
  if (!waits && RIDER_ONLY.test(plainWords(control.name + control.hint)) && !(SHOWS.test(name) && !control.acts)) return "never";
  if (!waits && control.kind !== "link" && LAST.test(name)) return "never";
  if (control.kind === "field") return "free";
  if (control.kind === "choice") return name.startsWith("no words") ? "never" : riskyChoice(control.name) ? "yes" : "free";
  if (NO_COOKIES.test(name)) return "free";
  const changes = CHANGES.test(name) || control.acts;
  if (control.toggle || SHOWS.test(name)) return changes && !SHOWS.test(name) ? "yes" : control.acts ? "yes" : "free";
  if (changes) return "yes";
  if (control.kind === "link") return VAGUE.test(name) || DECLARES.test(name) ? "yes" : "free";
  return "yes";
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
  .replace(/\b(?:\d{10,}|\d{4}(?:[ -]\d{4}){2,}(?:[ -]\d{1,4})?)\b/g, (n) => `…${n.replace(/\D/g, "").slice(-4)}`)
  .replace(/\b(?:[XYZ]-?\d{7}|\d{8})[ -]?[A-Z]\b/g, "(ID number)");
