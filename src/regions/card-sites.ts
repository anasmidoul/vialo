import { CARDS, type TransportCard } from "./cards.js";

/** see: what is on the card. topUp: money or trips onto it. */
export type Goal = "see" | "topUp";
export const isGoal = (text: string): text is Goal => text === "see" || text === "topUp";

/**
 * Where Vialo's window opens for a card, and the only hosts whose pages it reads there: any other one is the rider's.
 * Read on the operators' public pages on 30 December 2026. What the card is and its steps: cards.ts.
 */
export interface Site {
  see?: string;
  topUp?: string;
  /** With a dot in front: that domain and all under it. */
  hosts: string[];
  /** Which of the two pages needs the rider's account. False: they work with the number of the card. */
  signIn: boolean | Goal;
  /** The page only has a button that leads to the sign-in: its name, after that of what lies in front of it. Vialo presses each once, so that the rider sees the form at once. */
  enter?: string[];
  /** The name of the field that the first page must have. Some sites hold up their own program the first time, and the page comes without it: then Vialo loads it once more. */
  form?: string;
  /** Without https. Only for the invented sites of the tests. */
  http?: true;
}

export const needsAccount = (site: Site, goal: Goal) => site.signIn === true || site.signIn === goal;

const same = (url: string, signIn: boolean, ...hosts: string[]): Site => ({ see: url, topUp: url, signIn, hosts: hosts.length ? hosts : [new URL(url).host] });
const topUp = (url: string, ...hosts: string[]): Site => ({ topUp: url, signIn: false, hosts: hosts.length ? hosts : [new URL(url).host] });
const T_MOBILITAT: Site = { see: "https://t-mobilitat.cat/web/t-mobilitat/area-personal-privada", signIn: true, hosts: [".t-mobilitat.cat"] };
/** The shared platform of several coach companies: an account with the passes and a ticket for each trip. */
const AUTOBUSING = (company: string) => same(`https://${company}-bono.autobusing.es/auth/login`, true);
const INTERBUS: Site = { see: "https://comprasweb.interbus.es/venta/bonos-info", topUp: "https://comprasweb.interbus.es/venta/bonos", signIn: "topUp", hosts: ["comprasweb.interbus.es"] };

export const SITES: Record<string, Site> = {
  "cordoba-aucorsa": { see: "https://aucorsa.es/inicia-sesion/", topUp: "https://aucorsa.es/venta-y-gestion-de-tarjetas/", signIn: "see", hosts: [".aucorsa.es"] },
  "cordoba-san-sebastian-bono-virtual": AUTOBUSING("sansebastian"),
  "costa-del-sol-avanza": topUp("https://booking.avanzabus.com/user/recargaBonos.php"),
  "fuengirola-tarjeta-ciudadana": same("https://www.tarjetaciudadanafuengirola.com/TarjetaCiudadanaFuengirola/ciudadanos/login", true),
  "huelva-emtusa": { see: "https://recargas.emtusahuelva.es/es_ES/Autenticar", topUp: "https://recargas.emtusahuelva.es/?modo=recargas", signIn: true, hosts: [".emtusahuelva.es"] },
  "malaga-metro": same("https://recargas.metromalaga.es/es/home", false),
  "marbella-avanza": { ...topUp("https://marbella.avanzagrupo.com/es/tarifas-y-titulos-de-transporte/recarga-bonos"), form: "Bono" },
  "sevilla-tussam": { see: "https://tustar.tussam.es/es/user/login", topUp: "https://recargas.tussam.es/TPW/Common/index.do", signIn: "see", hosts: [".tussam.es"] },
  "fraga-urbano": { ...topUp("https://aragon.avanzagrupo.com/es/recarga-bono-fraga"), form: "Bono" },
  "therpasa-abono-virtual": AUTOBUSING("therpasa"),
  "zaragoza-lazo": topUp("https://lazo.app/recarga-lazo/"),
  "zaragoza-tarjeta-ciudadana": { see: "https://mi.tarjeta.zaragoza.es/login", signIn: true, hosts: ["mi.tarjeta.zaragoza.es"] },
  "asturias-conecta": same("https://www.ctaconecta.com/es/area-personal/", true),
  "gijon-tarjeta-ciudadana": same("https://www.gijon.es/app/login", true),
  "mallorca-tib": { see: "https://www.tib.org/ca/bitllets-i-tarifes/carrega-la-meva-targeta", topUp: "https://www.tib.org/ca/bitllets-i-tarifes/carrega-una-targeta", signIn: "see", enter: ["Accedir"], hosts: ["www.tib.org"] },
  "gran-canaria-autgc": topUp("https://www.bonos.autgc.org/"),
  "las-palmas-bonoguagua": { see: "https://www.guaguas.com/tarifas-carnets/consulta-tu-saldo", topUp: "https://www.guaguas.com/tarifas-carnets/recarga-online/bonoguagua", signIn: false, hosts: ["www.guaguas.com"] },
  "tenerife-ten-mas": same("https://portal.tenmas.es/tpw/entry/show", true, ".tenmas.es"),
  "cantabria-titc": same("https://recargatarjetasincontacto.transportedecantabria.es/loginTarjeta", false),
  "avila-avanza": { ...topUp("https://avila.avanzagrupo.com/recarga-de-bonos-online"), form: "Bono" },
  "burgos-bonobur": same("https://bonobur.aytoburgos.es/carga-saldo", false),
  "salamanca-de-transportes": same("https://recargas.salamancadetransportes.com/login", true),
  // The way on it, in words: Área de usuario > Bonos.
  "avanza-bono-madrid-segovia": { topUp: "https://www.avanzabus.com/", signIn: true, hosts: [".avanzabus.com"] },
  "segovia-avanza": topUp("https://segovia.avanzagrupo.com/recarga-online"),
  "valladolid-auvasa": { see: "https://www.auvasa.es/atencion-a-la-ciudadania/saldo-de-la-tarjeta/", topUp: "https://auvasa.e-pase.es/", signIn: "topUp", hosts: ["www.auvasa.es", "auvasa.e-pase.es"] },
  "talavera-urbanos": { see: "https://bonos.urbanostalavera.com/bonos/es/bonos/user", topUp: "https://bonos.urbanostalavera.com/bonos/es/bonos", signIn: false, hosts: ["bonos.urbanostalavera.com"] },
  "toledo-unauto": topUp("https://unauto.es/recarga-on-line/", ".unauto.es"),
  "caceres-vectalia": same("https://caceres.vectalia.es/login/", true),
  "barcelona-t-mobilitat": T_MOBILITAT,
  "barcelona-amb-t-metropolitana": T_MOBILITAT,
  "cambrils-t-bus": topUp("https://www.cambrils.cat/ca/serveis/aparcaments-i-mobilitat-de-cambrils/serveis/transport-public-urba/es-posa-en-marxa-la-t-bus", "www.cambrils.cat", "tramits.cambrils.cat"),
  "girona-atm": { see: "https://www.atmgirona.cat/consulta-de-caducitat/", signIn: false, hosts: ["www.atmgirona.cat"] },
  "lleida-atm": { see: "https://atmlleida.cat/consulta-de-caducitat/", signIn: false, hosts: ["atmlleida.cat"] },
  "sabadell-t-sabadell": { ...same("https://abt.t-sabadell.es/public/ca/login/", true), enter: ["Entrar"] },
  "terres-ebre-hife-bono-virtual": same("https://www.hife.es/client/login", true),
  "alicante-tam-mobilis": same("https://www.alicantemetropolitano.es/es/mi-tam", true),
  // The way in is its button "Zona personal".
  "alicante-tram-fgv": { see: "https://www.tramalacant.es/es/", signIn: true, hosts: ["www.tramalacant.es"] },
  "valencia-emt": { see: "https://www.emtvalencia.es/wp/", topUp: "https://www.emtvalencia.es/wp/recarga-on-line/", signIn: false, hosts: ["www.emtvalencia.es"] },
  "valencia-metrovalencia-tuin": { see: "https://www.metrovalencia.es/es/mis-viajes/", topUp: "https://www.metrovalencia.es/es/recarga-de-titulos/", signIn: true, hosts: ["www.metrovalencia.es"] },
  // The purse and its movements are on the site of its ticketing company, which the account opens.
  "galicia-mobt": { ...same("https://mobt.xunta.gal/app/auth/login", true, ".mobt.xunta.gal", "amtega.justride.tickets"), enter: ["Continuar dende o meu navegador", "Iniciar sesión"] },
  "santiago-stela": same("https://bonobus.stela.gal/es/recargar-tarjeta", false),
  "pamplona-tuc": { see: "https://www.recargatuc.es/mi-cuenta/", topUp: "https://www.recargatuc.es/#recarga", signIn: "see", hosts: [".recargatuc.es"] },
  "bizkaia-barik": { see: "https://www.ctb.eus/mibarik/", topUp: "https://www.ctb.eus/es/seleccion-tarjeta", signIn: "see", hosts: ["www.ctb.eus"] },
  // The sign-in goes through three ports of the same host.
  "gipuzkoa-mugi": same("https://gunepribatua.atgipuzkoa.eus:8453/login/es", true, "gunepribatua.atgipuzkoa.eus:8453", "gunepribatua.atgipuzkoa.eus:8454", "gunepribatua.atgipuzkoa.eus:8449"),
  "monbus-bonos": { see: "https://bonos.monbus.es/bonos/es/bonos/user", topUp: "https://bonos.monbus.es/bonos/es/bonos/recarga", signIn: false, hosts: ["bonos.monbus.es"] },
  "larioja-metropolitano": { see: "https://recargasmetropolitano.jimenezmovilidad.es/", topUp: "https://recargasmetropolitano.jimenezmovilidad.es/recarga-anonima/recarga", signIn: "see", hosts: ["recargasmetropolitano.jimenezmovilidad.es"] },
  "logrono-bonobus": { ...same("https://transporteurbano.logrono.es/fees", true), enter: ["Iniciar sesión/Registrarse"] },
  "lorca-limusa": topUp("https://recargas.limusa.es/tienda/"),
  "murcia-interbus-bono-digital": INTERBUS,
  "interbus-bonos-navarra-toledo": INTERBUS,
  "la-union-burundesa-bono-virtual": AUTOBUSING("launion"),
  "samar-bono-virtual": AUTOBUSING("samar"),
  "jimenez-dorado-bono-virtual": AUTOBUSING("jimenezdorado"),
  "cevesa-bono-virtual": AUTOBUSING("cevesa"),
  "linecar-bono-virtual": AUTOBUSING("linecar"),
  "basebus-bono-virtual": AUTOBUSING("basebus"),
  "movelia-bonos": { ...same("https://www.movelia.es/es/app#/bonos-ministerio/bono-home", true), enter: ["Añade y gestiona tus bonos"] },
  "jimenez-movilidad-abonos": { topUp: "https://taquilla.jimenezmovilidad.es/", signIn: true, hosts: ["taquilla.jimenezmovilidad.es"] },
};

/**
 * Left to the rider's own browser. The site tells every robot, or AI ones by name, to stay out of the pages that Vialo would read
 * (robots.txt), or its terms allow no other means than its own (Metro de Sevilla, Renfe). Read on 30 December 2026.
 */
export const REFUSED = new Set(["castilla-y-leon-buscyl", "vigo-passvigo", "sant-cugat-moventis", "tenerife-ten-mas-movil", "sevilla-metro", "abono-unico", "renfe-bono-ave", "renfe-regional-avant"]);

export const cardOf = (id: string): TransportCard | undefined => CARDS.find((c) => c.id === id);
