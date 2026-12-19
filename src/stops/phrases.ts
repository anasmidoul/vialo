/**
 * The words of a stop board summary in the rider's language (a BCP-47 code; its primary subtag picks the
 * table). Without one, or for a language with no table, the summary keeps its default: English phrases
 * with the Spanish labels. Only the text changes: structuredContent keeps its values (DataStatus, reasons).
 */
import type { DataStatus } from "./types.js";

type Plural = (n: number) => string;
export interface BoardPhrases {
  labels: Record<DataStatus, string>;
  canceled: string;
  notHere: string;
  header: (stop: string, hhmm: string) => string;
  late: (min: number) => string;
  early: (min: number) => string;
  atEarlierStop: (delay: string) => string;
  via: (name: string, hhmm: string) => string;
  there: (hhmm: string) => string;
  /** The same train under another line or destination (train twins). */
  alsoRunsAs: (s: string) => string;
  platformChanged: (stopId: string) => string;
  sourceUnverified: string;
  more: (n: number, window: number) => string;
  nextLive: string;
  earlier: (list: string, extra: number) => string;
  noLive: (line: string | undefined, window: number) => string;
  noDeparture: (line: string | undefined, towards: string | undefined, window: number, timetableNote: boolean) => string;
  lineNotHere: (line: string, linesHere: string) => string;
  noLinesInTimetable: string;
  /** A station listed for its access data only: the operator has no usable timetable here. */
  noTimetable: (operators: string) => string;
  /** Stops with lines reachable on foot from such a station: "Name [id] (lines; N min walk)" joined. */
  walkTo: (list: string) => string;
  canceledLater: (list: string) => string;
  notLive: (list: string) => string;
  liveFeed: (list: string) => string;
  why: Record<string, string>;
  whyOther: (code: string) => string;
  noLiveData: string;
  /** Lines whose timetable times are nominal (service runs by frequency). */
  nominal: (list: string) => string;
  /** Lines with a train matched by number to the previous daily timetable file (BoardRow.timetableFromPreviousFile). */
  olderTimetable: (list: string) => string;
  /** Lines that stop here only on request (GTFS pickup_type 2 phone the agency, 3 tell the driver). */
  onRequest: (how: "phone-agency" | "tell-driver", list: string) => string;
  secondsOld: (s: number) => string;
  fetchedAgo: (s: number) => string;
  replay: string;
  alertsCurrent: (n: number, replay: string, ages: string, list: string) => string;
  alertsUnverified: (n: number, quote: string) => string;
  alertsLocated: (n: number, ref: string, list: string) => string;
  alertsUnnamed: (n: number, ref: string, list: string) => string;
  notCurrent: (n: number, all: boolean) => string;
  /** As alertsUnverified / notCurrent, when the alert feed is current but not usable for another reason (e.g. its selectors do not match the timetable). */
  alertsNotUsable: (n: number, quote: string) => string;
  notUsable: (n: number, all: boolean) => string;
  alertsUnchecked: (operators: string) => string;
  andMore: Plural;
  lines: (list: string) => string;
  effect: (gtfsEffect: string) => string;
  forDepartures: (list: string, n: number) => string;
  forTrain: (dates: string[]) => string;
  shortened: string;
  sources: string;
}

const iso = (d: string) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`;
const SPANISH_LABELS: Record<DataStatus, string> = {
  "EN TIEMPO REAL": "EN TIEMPO REAL",
  "ESTIMACIÓN EN VIVO": "ESTIMACIÓN EN VIVO",
  HORARIO: "SEGÚN HORARIO",
  "SIN DATOS EN TIEMPO REAL": "SIN DATOS EN TIEMPO REAL",
};

const ENGLISH_PHRASES: Omit<BoardPhrases, "labels" | "canceled" | "notHere"> = {
  header: (stop, hhmm) => `Next departures at ${stop} (as of ${hhmm}):`,
  late: (m) => `${m} min late`,
  early: (m) => `${m} min early`,
  atEarlierStop: (d) => `${d} at an earlier stop`,
  via: (n, t) => ` (via ${n} ${t})`,
  there: (t) => ` (there ${t})`,
  alsoRunsAs: (s) => ` (also runs as ${s})`,
  platformChanged: (id) => ` — platform changed (now ${id})`,
  sourceUnverified: " (source format unverified)",
  more: (n, w) => `(${n} more in the next ${w} min)`,
  nextLive: "Next live: ",
  earlier: (list, extra) => `Earlier, no live prediction: ${list}${extra ? `; and ${extra} more` : ""}.`,
  noLive: (line, w) => `No live prediction${line ? ` for line ${line}` : ""} here in the next ${w} min: the times below are not live.`,
  noDeparture: (line, towards, w, note) =>
    `No ${line ? `line ${line} ` : ""}departure${towards ? ` stopping later at '${towards}'` : ""} in the next ${w} min${note ? " (see the timetable note: this is not evidence of no service)" : ""}.`,
  lineNotHere: (line, here) => `Line ${line} does not stop here (lines here: ${here}). Not substituted by a similar line.`,
  noLinesInTimetable: "none in the timetable",
  noTimetable: (ops) => `${ops}: no valid timetable and no open live data, so no departures can be listed here (station and entrance information only).`,
  walkTo: (list) => `Departures from stops a short walk away: ${list}.`,
  canceledLater: (list) => `Canceled later in the window: ${list}.`,
  notLive: (list) => `Not live: ${list}.`,
  liveFeed: (list) => `Live feed: ${list}.`,
  why: {
    "unknown-operator": "no live source",
    "operator-has-no-realtime": "no live source",
    "no-live-source-configured": "no live source",
    "endpoint-unverified": "no verified live source",
    "operator-has-no-trip-feed": "no live source for departures",
    "disabled-on-server": "live data switched off on this server",
    "missing-credentials": "live data not configured on this server",
    "live-listed-separately": "timetable rows; live predictions listed separately",
    "no-update-for-trip": "trip not in the live feed",
    "trip-update-stale": "the feed's update for the trip is too old",
    "delay-contradicted": "the feed's delay contradicts the train's reported position",
    "delay-outdated": "the feed's delay is out of date",
    "cancellation-conflict": "cancellation unclear: one live feed reports it cancelled, the other running",
    "stale-feed": "live feed too old",
    "fetch-failed": "live feed unavailable",
    "clock-skew": "live feed timestamped ahead of this server's clock",
    "decode-failed": "live feed unreadable",
    "invalid-credentials": "live data rejected the server's credentials",
    "auth-rejected": "live data rejected the server's credentials",
    "low-resolution-rate": "live feed matches too few timetable trips to trust",
    "no-prediction-at-stop": "no live prediction for this stop",
    "update-for-later-stops-only": "no live prediction for this stop",
    "no-matching-live-predictions": "no live prediction for this line here",
    "live-not-requested": "not checked live",
    "no-trip-updates": "the live feed has no trips for this network right now",
    "missing-feed-timestamp": "live feed without a timestamp, freshness unknown",
    "static-feed-expired": "timetable out of date, live data cannot be matched",
  },
  whyOther: (code) => `no reliable live data: ${code}`,
  noLiveData: "no live data",
  nominal: (list) => `Approximate times (service runs by frequency): ${list}.`,
  olderTimetable: (list) => `Timetable times from the previous daily file, may have changed: ${list}.`,
  onRequest: (how, list) => `Stops here on request only (${how === "phone-agency" ? "phone the operator in advance" : "signal the driver"}): ${list}.`,
  secondsOld: (s) => `${s} s old`,
  fetchedAgo: (s) => `fetched ${s} s ago`,
  replay: "[REPLAY of recorded snapshot — not current data]",
  alertsCurrent: (n, replay, ages, list) => `${n} alert(s) affect this stop or its lines${replay}${ages ? ` (alert snapshot ${ages})` : ""}: ${list}.`,
  alertsUnverified: (n, q) => `${n} alert(s) from a snapshot that is not current (not verified), e.g. ${q}.`,
  alertsLocated: (n, ref, list) => `${n} alert(s) on a line here name a stop or train not found in the timetable (not placed at this stop)${ref}: ${list}.`,
  alertsUnnamed: (n, ref, list) => `${n} network-wide alert(s) (no line or stop named) may apply here${ref}: ${list}.`,
  notCurrent: (n, all) => `; ${all ? "" : `${n} of them `}from a snapshot that is not current (not verified)`,
  alertsNotUsable: (n, q) => `${n} alert(s) not verified (the alert feed is current but not usable as live), e.g. ${q}.`,
  notUsable: (n, all) => `; ${all ? "" : `${n} of them `}not verified (alert feed not usable as live)`,
  alertsUnchecked: (ops) => `Alerts not checked live for ${ops}.`,
  andMore: (n) => `; and ${n} more`,
  lines: (list) => `lines ${list}`,
  effect: (e) => e.toLowerCase().replace(/_/g, " "),
  forDepartures: (list, n) => `for the ${list} departure${n === 1 ? "" : "s"} only`,
  forTrain: (dates) => `for a specific train${dates.length ? ` on ${dates.map(iso).join(", ")}` : " (service day not identified)"} only`,
  shortened: "(shortened; full text available)",
  sources: "Sources",
};

/** Default (no language, or one without a table): English phrases, Spanish labels, as before. */
const DEFAULT: BoardPhrases = { ...ENGLISH_PHRASES, labels: SPANISH_LABELS, canceled: "CANCELADO", notHere: "NO PARA AQUÍ" };

const ENGLISH: BoardPhrases = {
  ...ENGLISH_PHRASES,
  labels: { "EN TIEMPO REAL": "LIVE", "ESTIMACIÓN EN VIVO": "LIVE ESTIMATE", HORARIO: "SCHEDULED", "SIN DATOS EN TIEMPO REAL": "NO LIVE DATA" },
  canceled: "CANCELED",
  notHere: "DOES NOT STOP HERE",
};

const SPANISH_EFFECTS: Record<string, string> = {
  NO_SERVICE: "sin servicio",
  REDUCED_SERVICE: "servicio reducido",
  SIGNIFICANT_DELAYS: "retrasos importantes",
  DETOUR: "desvío",
  ADDITIONAL_SERVICE: "servicio adicional",
  MODIFIED_SERVICE: "servicio modificado",
  OTHER_EFFECT: "otro efecto",
  UNKNOWN_EFFECT: "efecto desconocido",
  STOP_MOVED: "parada trasladada",
  NO_EFFECT: "sin efecto",
  ACCESSIBILITY_ISSUE: "problema de accesibilidad",
};
const SPANISH: BoardPhrases = {
  labels: SPANISH_LABELS,
  canceled: "CANCELADO",
  notHere: "NO PARA AQUÍ",
  header: (stop, hhmm) => `Próximas salidas en ${stop} (a las ${hhmm}):`,
  late: (m) => `${m} min de retraso`,
  early: (m) => `${m} min de adelanto`,
  atEarlierStop: (d) => `${d} en una parada anterior`,
  via: (n, t) => ` (pasa por ${n} a las ${t})`,
  there: (t) => ` (allí a las ${t})`,
  alsoRunsAs: (s) => ` (también circula como ${s})`,
  platformChanged: (id) => ` — cambio de andén (ahora ${id})`,
  sourceUnverified: " (formato de la fuente sin verificar)",
  more: (n, w) => `(${n} más en los próximos ${w} min)`,
  nextLive: "Próximo en tiempo real: ",
  earlier: (list, extra) => `Antes, sin predicción en tiempo real: ${list}${extra ? `; y ${extra} más` : ""}.`,
  noLive: (line, w) => `Sin predicción en tiempo real${line ? ` para la línea ${line}` : ""} aquí en los próximos ${w} min: las horas de abajo no son en tiempo real.`,
  noDeparture: (line, towards, w, note) =>
    `Ninguna salida${line ? ` de la línea ${line}` : ""}${towards ? ` que pare después en '${towards}'` : ""} en los próximos ${w} min${note ? " (ver la nota del horario: no prueba que no haya servicio)" : ""}.`,
  lineNotHere: (line, here) => `La línea ${line} no para aquí (líneas aquí: ${here}). No se sustituye por una línea parecida.`,
  noLinesInTimetable: "ninguna en el horario",
  noTimetable: (ops) => `${ops}: sin horario válido ni datos abiertos en tiempo real, así que aquí no se pueden mostrar salidas (solo información de la estación y sus accesos).`,
  walkTo: (list) => `Salidas desde paradas a poca distancia a pie: ${list}.`,
  canceledLater: (list) => `Canceladas más tarde: ${list}.`,
  notLive: (list) => `Sin tiempo real: ${list}.`,
  liveFeed: (list) => `Datos en tiempo real: ${list}.`,
  why: {
    "unknown-operator": "sin fuente en tiempo real",
    "operator-has-no-realtime": "sin fuente en tiempo real",
    "no-live-source-configured": "sin fuente en tiempo real",
    "endpoint-unverified": "sin fuente en tiempo real verificada",
    "operator-has-no-trip-feed": "sin fuente en tiempo real de salidas",
    "disabled-on-server": "tiempo real desactivado en este servidor",
    "missing-credentials": "tiempo real no configurado en este servidor",
    "live-listed-separately": "horario; las predicciones en tiempo real van aparte",
    "no-update-for-trip": "el viaje no figura en los datos en tiempo real",
    "trip-update-stale": "la actualización del viaje es demasiado antigua",
    "delay-contradicted": "el retraso publicado no cuadra con la posición del tren",
    "delay-outdated": "el retraso publicado está desfasado",
    "cancellation-conflict": "cancelación incierta: unos datos en tiempo real lo dan por cancelado y otros en circulación",
    "stale-feed": "datos en tiempo real demasiado antiguos",
    "fetch-failed": "datos en tiempo real no disponibles",
    "clock-skew": "datos en tiempo real con hora posterior a la del servidor",
    "decode-failed": "datos en tiempo real ilegibles",
    "invalid-credentials": "el proveedor rechazó las credenciales del servidor",
    "auth-rejected": "el proveedor rechazó las credenciales del servidor",
    "low-resolution-rate": "los datos en tiempo real coinciden con muy pocos viajes del horario",
    "no-prediction-at-stop": "sin predicción en tiempo real para esta parada",
    "update-for-later-stops-only": "sin predicción en tiempo real para esta parada",
    "no-matching-live-predictions": "sin predicción en tiempo real para esta línea aquí",
    "live-not-requested": "no consultado en tiempo real",
    "no-trip-updates": "los datos en tiempo real no traen ahora ningún viaje de esta red",
    "missing-feed-timestamp": "datos en tiempo real sin hora, antigüedad desconocida",
    "static-feed-expired": "horario caducado, los datos en tiempo real no se pueden asociar",
  },
  whyOther: (code) => `sin datos fiables en tiempo real: ${code}`,
  noLiveData: "sin datos en tiempo real",
  nominal: (list) => `Horario aproximado (servicio por frecuencia): ${list}.`,
  olderTimetable: (list) => `Horario del archivo diario anterior, puede haber cambiado: ${list}.`,
  onRequest: (how, list) => `Parada solo a petición (${how === "phone-agency" ? "llame antes al operador" : "haga una señal al conductor"}): ${list}.`,
  secondsOld: (s) => `de hace ${s} s`,
  fetchedAgo: (s) => `consultados hace ${s} s`,
  replay: "[REPRODUCCIÓN de una captura grabada — no son datos actuales]",
  alertsCurrent: (n, replay, ages, list) => `${n} aviso(s) afectan a esta parada o sus líneas${replay}${ages ? ` (avisos ${ages})` : ""}: ${list}.`,
  alertsUnverified: (n, q) => `${n} aviso(s) de una captura que no es actual (sin verificar), p. ej. ${q}.`,
  alertsLocated: (n, ref, list) => `${n} aviso(s) de una línea de aquí nombran una parada o tren que no está en el horario (no se sitúan en esta parada)${ref}: ${list}.`,
  alertsUnnamed: (n, ref, list) => `${n} aviso(s) generales (sin línea ni parada) pueden aplicarse aquí${ref}: ${list}.`,
  notCurrent: (n, all) => `; ${all ? "" : `${n} de ellos `}de una captura que no es actual (sin verificar)`,
  alertsNotUsable: (n, q) => `${n} aviso(s) sin verificar (el feed de avisos es actual pero no utilizable en tiempo real), p. ej. ${q}.`,
  notUsable: (n, all) => `; ${all ? "" : `${n} de ellos `}sin verificar (feed de avisos no utilizable en tiempo real)`,
  alertsUnchecked: (ops) => `Avisos no consultados en tiempo real para ${ops}.`,
  andMore: (n) => `; y ${n} más`,
  lines: (list) => `líneas ${list}`,
  effect: (e) => SPANISH_EFFECTS[e] ?? e.toLowerCase().replace(/_/g, " "),
  forDepartures: (list, n) => `solo para ${n === 1 ? "la salida" : "las salidas"} ${list}`,
  forTrain: (dates) => `solo para un tren concreto${dates.length ? ` el ${dates.map(iso).join(", ")}` : " (día de servicio no identificado)"}`,
  shortened: "(resumido; texto completo disponible)",
  sources: "Fuentes",
};

const CATALAN_EFFECTS: Record<string, string> = {
  NO_SERVICE: "sense servei",
  REDUCED_SERVICE: "servei reduït",
  SIGNIFICANT_DELAYS: "retards importants",
  DETOUR: "desviament",
  ADDITIONAL_SERVICE: "servei addicional",
  MODIFIED_SERVICE: "servei modificat",
  OTHER_EFFECT: "altre efecte",
  UNKNOWN_EFFECT: "efecte desconegut",
  STOP_MOVED: "parada traslladada",
  NO_EFFECT: "sense efecte",
  ACCESSIBILITY_ISSUE: "problema d'accessibilitat",
};
const CATALAN: BoardPhrases = {
  labels: { "EN TIEMPO REAL": "EN TEMPS REAL", "ESTIMACIÓN EN VIVO": "ESTIMACIÓ EN DIRECTE", HORARIO: "SEGONS HORARI", "SIN DATOS EN TIEMPO REAL": "SENSE DADES EN TEMPS REAL" },
  canceled: "CANCEL·LAT",
  notHere: "NO PARA AQUÍ",
  header: (stop, hhmm) => `Properes sortides a ${stop} (a les ${hhmm}):`,
  late: (m) => `${m} min de retard`,
  early: (m) => `${m} min d'avançament`,
  atEarlierStop: (d) => `${d} en una parada anterior`,
  via: (n, t) => ` (passa per ${n} a les ${t})`,
  there: (t) => ` (allà a les ${t})`,
  alsoRunsAs: (s) => ` (també circula com ${s})`,
  platformChanged: (id) => ` — canvi d'andana (ara ${id})`,
  sourceUnverified: " (format de la font sense verificar)",
  more: (n, w) => `(${n} més en els propers ${w} min)`,
  nextLive: "Pròxim en temps real: ",
  earlier: (list, extra) => `Abans, sense predicció en temps real: ${list}${extra ? `; i ${extra} més` : ""}.`,
  noLive: (line, w) => `Sense predicció en temps real${line ? ` per a la línia ${line}` : ""} aquí en els propers ${w} min: les hores de sota no són en temps real.`,
  noDeparture: (line, towards, w, note) =>
    `Cap sortida${line ? ` de la línia ${line}` : ""}${towards ? ` que pari després a '${towards}'` : ""} en els propers ${w} min${note ? " (vegeu la nota de l'horari: no prova que no hi hagi servei)" : ""}.`,
  lineNotHere: (line, here) => `La línia ${line} no para aquí (línies aquí: ${here}). No se substitueix per una línia semblant.`,
  noLinesInTimetable: "cap a l'horari",
  noTimetable: (ops) => `${ops}: sense horari vàlid ni dades obertes en temps real, així que aquí no es poden mostrar sortides (només informació de l'estació i els seus accessos).`,
  walkTo: (list) => `Sortides des de parades a poca distància a peu: ${list}.`,
  canceledLater: (list) => `Cancel·lades més tard: ${list}.`,
  notLive: (list) => `Sense temps real: ${list}.`,
  liveFeed: (list) => `Dades en temps real: ${list}.`,
  why: {
    "unknown-operator": "sense font en temps real",
    "operator-has-no-realtime": "sense font en temps real",
    "no-live-source-configured": "sense font en temps real",
    "endpoint-unverified": "sense font en temps real verificada",
    "operator-has-no-trip-feed": "sense font en temps real de sortides",
    "disabled-on-server": "temps real desactivat en aquest servidor",
    "missing-credentials": "temps real no configurat en aquest servidor",
    "live-listed-separately": "horari; les prediccions en temps real van a part",
    "no-update-for-trip": "el viatge no consta a les dades en temps real",
    "trip-update-stale": "l'actualització del viatge és massa antiga",
    "delay-contradicted": "el retard publicat contradiu la posició del tren",
    "delay-outdated": "el retard publicat està desfasat",
    "cancellation-conflict": "cancel·lació incerta: unes dades en temps real el donen per cancel·lat i les altres en circulació",
    "stale-feed": "dades en temps real massa antigues",
    "fetch-failed": "dades en temps real no disponibles",
    "clock-skew": "dades en temps real datades després de l'hora del servidor",
    "decode-failed": "dades en temps real il·legibles",
    "invalid-credentials": "el proveïdor ha rebutjat les credencials del servidor",
    "auth-rejected": "el proveïdor ha rebutjat les credencials del servidor",
    "low-resolution-rate": "les dades en temps real corresponen a molt pocs viatges de l'horari",
    "no-prediction-at-stop": "sense predicció en temps real per a aquesta parada",
    "update-for-later-stops-only": "sense predicció en temps real per a aquesta parada",
    "no-matching-live-predictions": "sense predicció en temps real per a aquesta línia aquí",
    "live-not-requested": "no consultat en temps real",
    "no-trip-updates": "les dades en temps real no porten ara cap viatge d'aquesta xarxa",
    "missing-feed-timestamp": "dades en temps real sense hora, antiguitat desconeguda",
    "static-feed-expired": "horari caducat, les dades en temps real no es poden associar",
  },
  whyOther: (code) => `sense dades fiables en temps real: ${code}`,
  noLiveData: "sense dades en temps real",
  nominal: (list) => `Horari aproximat (servei per freqüència): ${list}.`,
  olderTimetable: (list) => `Horari del fitxer diari anterior, pot haver canviat: ${list}.`,
  onRequest: (how, list) => `Parada només a petició (${how === "phone-agency" ? "truqueu abans a l'operador" : "feu un senyal al conductor"}): ${list}.`,
  secondsOld: (s) => `de fa ${s} s`,
  fetchedAgo: (s) => `consultades fa ${s} s`,
  replay: "[REPRODUCCIÓ d'una captura enregistrada — no són dades actuals]",
  alertsCurrent: (n, replay, ages, list) => `${n} avís(os) afecten aquesta parada o les seves línies${replay}${ages ? ` (avisos ${ages})` : ""}: ${list}.`,
  alertsUnverified: (n, q) => `${n} avís(os) d'una captura que no és actual (sense verificar), p. ex. ${q}.`,
  alertsLocated: (n, ref, list) => `${n} avís(os) d'una línia d'aquí esmenten una parada o tren que no és a l'horari (no se situen en aquesta parada)${ref}: ${list}.`,
  alertsUnnamed: (n, ref, list) => `${n} avís(os) generals (sense línia ni parada) poden aplicar-se aquí${ref}: ${list}.`,
  notCurrent: (n, all) => `; ${all ? "" : `${n} d'ells `}d'una captura que no és actual (sense verificar)`,
  alertsNotUsable: (n, q) => `${n} avís(os) sense verificar (el feed d'avisos és actual però no utilitzable en temps real), p. ex. ${q}.`,
  notUsable: (n, all) => `; ${all ? "" : `${n} d'ells `}sense verificar (feed d'avisos no utilitzable en temps real)`,
  alertsUnchecked: (ops) => `Avisos no consultats en temps real per a ${ops}.`,
  andMore: (n) => `; i ${n} més`,
  lines: (list) => `línies ${list}`,
  effect: (e) => CATALAN_EFFECTS[e] ?? e.toLowerCase().replace(/_/g, " "),
  forDepartures: (list, n) => `només per a ${n === 1 ? "la sortida" : "les sortides"} ${list}`,
  forTrain: (dates) => `només per a un tren concret${dates.length ? ` el ${dates.map(iso).join(", ")}` : " (dia de servei no identificat)"}`,
  shortened: "(resumit; text complet disponible)",
  sources: "Fonts",
};

const BY_LANGUAGE: Record<string, BoardPhrases> = { en: ENGLISH, es: SPANISH, ca: CATALAN };

/** The phrases for a rider's language code (e.g. en-GB → English); the default without one. */
export function boardPhrases(language: string | undefined): BoardPhrases {
  const primary = (language ?? "").trim().toLowerCase().split(/[-_]/)[0] ?? "";
  return Object.hasOwn(BY_LANGUAGE, primary) ? BY_LANGUAGE[primary]! : DEFAULT;
}
