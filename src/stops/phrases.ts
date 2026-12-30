/**
 * The words of a stop board summary in the rider's language (a BCP-47 code; its primary subtag picks the
 * table). Without one, or for a language with no table, the summary keeps its default: English phrases
 * with the Spanish labels. Only the text changes: structuredContent keeps its values (DataStatus, reasons).
 */
import { describeExpired, isoDay, type ExpiredTimetable } from "../store/horizon.js";
import type { DataStatus } from "./types.js";

/** At most 8 line names. */
const capLines = (lines: string[]): string => `${lines.slice(0, 8).join(", ")}${lines.length > 8 ? ", …" : ""}`;

type Plural = (n: number) => string;
export interface BoardPhrases {
  labels: Record<DataStatus, string>;
  canceled: string;
  notHere: string;
  header: (stop: string, hhmm: string) => string;
  late: (min: number) => string;
  early: (min: number) => string;
  atEarlierStop: (delay: string) => string;
  /** A row whose last live update is outdated (carried-update-outdated): said on the row itself. */
  outdatedUpdate: string;
  /** Such a row kept after its timetable time (it may still be running late): "scheduled HH:MM (passed)". */
  scheduledPassed: (hhmm: string) => string;
  outdatedMayBeLate: string;
  via: (name: string, hhmm: string) => string;
  there: (hhmm: string) => string;
  platformChanged: (stopId: string) => string;
  sourceUnverified: string;
  more: (n: number, window: number) => string;
  nextLive: string;
  earlier: (list: string, extra: number) => string;
  noLive: (line: string | undefined, window: number) => string;
  noDeparture: (line: string | undefined, towards: string | undefined, window: number, timetableNote: boolean) => string;
  lineNotHere: (line: string, linesHere: string) => string;
  /** lineNotHere at a station of an operator without a timetable, which may run the line. */
  lineNotInTimetable: (line: string, operators: string, linesHere: string) => string;
  /** A line filter that also lists the line's lettered variants (C4 → C4a, C4b). */
  lineVariants: (line: string, variants: string) => string;
  noLinesInTimetable: string;
  /** A station listed for its access data only: the operator has no usable timetable here. */
  noTimetable: (operators: string) => string;
  /** A listed run whose published times further on are impossible (store/repair.ts): not planned across. */
  impossibleHop: (line: string, from: string, fromTime: string, to: string, toTime: string, km: number | null) => string;
  /** A listed departure whose stop call does not fit its run (store/repair.ts): not planned from or to. */
  callExcluded: (line: string) => string;
  /** Lines here whose published service on this weekday ended (store/gaps.ts); weekdays Monday = 0, date YYYY-MM-DD. */
  weekdayGap: (lines: string[], weekdays: number[], lastDate: string) => string;
  /** Operators or lines whose loaded timetable ends before `date` (YYYYMMDD). */
  expired: (expired: ExpiredTimetable[], date: string) => string;
  /** Lines with almost no published service today (store/gaps.ts ThinServiceNote). */
  thinService: (lines: string[]) => string;
  /** Lines whose published timetable does not know that today is a public holiday. */
  holidayNotInTimetable: (lines: string[]) => string;
  /** A line asked for that its publisher lists without any trip (store/gaps.ts). */
  lineWithoutTrips: (line: string) => string;
  /** Stops with lines reachable on foot from such a station: "Name [id] (lines; N min walk)" joined. */
  walkTo: (list: string) => string;
  /** After a rail operator's bus line (operators with labelBusRoutes). */
  busRoute: string;
  /** A station id with no line of its own whose board points to stops nearby (Madrid: Metro Ligero stations not linked to their platforms). */
  noOwnLines: string;
  canceledLater: (list: string) => string;
  skippedLater: (list: string) => string;
  notLive: (list: string) => string;
  liveFeed: (list: string) => string;
  why: Record<string, string>;
  whyOther: (code: string) => string;
  noLiveData: string;
  /** Lines whose timetable times are nominal (service runs by frequency). */
  nominal: (list: string) => string;
  secondsOld: (s: number) => string;
  fetchedAgo: (s: number) => string;
  replay: string;
  alertsCurrent: (n: number, replay: string, ages: string, list: string) => string;
  alertsUnverified: (n: number, quote: string) => string;
  alertsLocated: (n: number, ref: string, list: string) => string;
  alertsUnnamed: (n: number, ref: string, list: string) => string;
  notCurrent: (n: number, all: boolean) => string;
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
  outdatedUpdate: "last live update is outdated",
  scheduledPassed: (t) => `scheduled ${t} (passed)`,
  outdatedMayBeLate: "last live update is outdated; it may still be running late",
  via: (n, t) => ` (via ${n} ${t})`,
  there: (t) => ` (there ${t})`,
  platformChanged: (id) => ` — platform changed (now ${id})`,
  sourceUnverified: " (source format unverified)",
  more: (n, w) => `(${n} more in the next ${w} min)`,
  nextLive: "Next live: ",
  earlier: (list, extra) => `Earlier, no live prediction: ${list}${extra ? `; and ${extra} more` : ""}.`,
  noLive: (line, w) => `No live prediction${line ? ` for line ${line}` : ""} here in the next ${w} min: the times below are not live.`,
  noDeparture: (line, towards, w, note) =>
    `No ${line ? `line ${line} ` : ""}departure${towards ? ` stopping later at '${towards}'` : ""} in the next ${w} min${note ? " (see the timetable note: this is not evidence of no service)" : ""}.`,
  lineNotHere: (line, here) => `Line ${line} does not stop here (lines here: ${here}). Not substituted by a similar line.`,
  lineNotInTimetable: (line, ops, here) => `Line ${line} is not in the timetable available here (lines in it: ${here}); if it is a line of ${ops}, it cannot be shown.`,
  lineVariants: (line, v) => `Line ${line} includes its variants here: ${v}.`,
  noLinesInTimetable: "none in the timetable",
  weekdayGap: (lines, days, last) =>
    `${lines.length > 1 ? "Lines" : "Line"} ${lines.join(", ")}: the published timetable has no ${weekdayRanges(days, EN_DAYS, (a, b) => `${a}–${b}`)} service after ${last}, while other days continue. This is a gap in the published data, not evidence that there is no service.`,
  expired: (expired, date) => describeExpired(expired, date)!,
  thinService: (lines) =>
    `${lines.length > 1 ? "Lines" : "Line"} ${capLines(lines)}: the published timetable has little or no service today, unlike other weeks. It can be a holiday or a hole in the published data, so do not take it as proof that there is no service: check with the operator.`,
  holidayNotInTimetable: (lines) =>
    `Today is a public holiday, and the published timetable of ${lines.length > 1 ? "lines" : "line"} ${capLines(lines)} may be a normal day's: check with the operator.`,
  lineWithoutTrips: (line) => `Line ${line} is published without any trips, so its departures cannot be listed (a gap in the published data, not evidence that there is no service).`,
  impossibleHop: (line, from, ft, to, tt, km) => `Line ${line}: the published times from ${from} (${ft}) to ${to} (${tt}) are not possible${km !== null ? ` (${Math.round(km)} km)` : ""}, so journeys are not planned across that stretch; the times shown are as published.`,
  callExcluded: (line) => `Line ${line}: the published time or position of this stop does not fit the rest of the run, so journeys are not planned from or to it here; the time shown is as published.`,
  noTimetable: (ops) => `${ops}: no valid timetable and no open live data, so its departures cannot be listed (station and entrance information only).`,
  walkTo: (list) => `Departures from stops a short walk away: ${list}.`,
  busRoute: " (bus)",
  noOwnLines: "No timetabled line is listed under this id itself: ask for one of the stops above.",
  canceledLater: (list) => `Canceled later in the window: ${list}.`,
  skippedLater: (list) => `Running, but not stopping here: ${list}.`,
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
    "carried-update-outdated": "the feed's update for the trip names a stop it passed long ago",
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
    "offline": "live data not fetched (offline)",
    "static-feed-expired": "timetable expired, so live data cannot be matched",
    "no-feed-for-scope": "no feed covers these stops or lines",
    "operator-has-no-resolution": "live data cannot be matched to the timetable",
    "trips-not-resolvable": "live data cannot be matched to the timetable",
    "http-status": "live feed answered with an error",
    "operator-excluded": "operator left out of this answer",
  },
  whyOther: (code) => `no reliable live data: ${code}`,
  noLiveData: "no live data",
  nominal: (list) => `Approximate times (service runs by frequency): ${list}.`,
  secondsOld: (s) => `${s} s old`,
  fetchedAgo: (s) => `fetched ${s} s ago`,
  replay: "[REPLAY of recorded snapshot — not current data]",
  alertsCurrent: (n, replay, ages, list) => `${n} alert(s) affect this stop or its lines${replay}${ages ? ` (alert snapshot ${ages})` : ""}: ${list}.`,
  alertsUnverified: (n, q) => `${n} alert(s) from a snapshot that is not current (not verified), e.g. ${q}.`,
  alertsLocated: (n, ref, list) => `${n} alert(s) on a line here name a stop or train not found in the timetable (not placed at this stop)${ref}: ${list}.`,
  alertsUnnamed: (n, ref, list) => `${n} network-wide alert(s) (no line or stop named) may apply here${ref}: ${list}.`,
  notCurrent: (n, all) => `; ${all ? "" : `${n} of them `}from a snapshot that is not current (not verified)`,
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
  outdatedUpdate: "la última actualización en tiempo real está desfasada",
  scheduledPassed: (t) => `hora programada ${t} (ya pasó)`,
  outdatedMayBeLate: "la última actualización en tiempo real está desfasada; puede que aún pase con retraso",
  via: (n, t) => ` (pasa por ${n} a las ${t})`,
  there: (t) => ` (allí a las ${t})`,
  platformChanged: (id) => ` — cambio de andén (ahora ${id})`,
  sourceUnverified: " (formato de la fuente sin verificar)",
  more: (n, w) => `(${n} más en los próximos ${w} min)`,
  nextLive: "Próximo en tiempo real: ",
  earlier: (list, extra) => `Antes, sin predicción en tiempo real: ${list}${extra ? `; y ${extra} más` : ""}.`,
  noLive: (line, w) => `Sin predicción en tiempo real${line ? ` para la línea ${line}` : ""} aquí en los próximos ${w} min: las horas de abajo no son en tiempo real.`,
  noDeparture: (line, towards, w, note) =>
    `Ninguna salida${line ? ` de la línea ${line}` : ""}${towards ? ` que pare después en '${towards}'` : ""} en los próximos ${w} min${note ? " (ver la nota del horario: no prueba que no haya servicio)" : ""}.`,
  lineNotHere: (line, here) => `La línea ${line} no para aquí (líneas aquí: ${here}). No se sustituye por una línea parecida.`,
  lineNotInTimetable: (line, ops, here) => `La línea ${line} no está en el horario disponible aquí (líneas en él: ${here}); si es de ${ops}, no se puede mostrar.`,
  lineVariants: (line, v) => `La línea ${line} incluye aquí sus variantes: ${v}.`,
  noLinesInTimetable: "ninguna en el horario",
  weekdayGap: (lines, days, last) =>
    `${lines.length > 1 ? "Líneas" : "Línea"} ${lines.join(", ")}: el horario publicado no tiene servicio ${days.length > 1 ? "los días" : "el"} ${weekdayRanges(days, ES_DAYS, (a, b) => `de ${a} a ${b}`)} después del ${last}, aunque los demás días sigue. Es un hueco en los datos publicados, no prueba de que no haya servicio.`,
  expired: (expired, date) =>
    `El horario cargado no cubre el ${isoDay(date)} para: ${expired.map((e) => (e.routes ? `${e.name}, líneas ${capLines(e.routes)} (termina el ${isoDay(e.lastServiceDate)})` : `${e.name} (termina el ${isoDay(e.lastServiceDate)})`)).join("; ")}. Si faltan salidas es porque ese horario ha terminado, no porque no haya servicio.`,
  thinService: (lines) =>
    `${lines.length > 1 ? "Líneas" : "Línea"} ${capLines(lines)}: el horario publicado tiene hoy poco o ningún servicio, a diferencia de otras semanas. Puede ser un festivo o un hueco en los datos publicados, así que no prueba que no haya servicio: consulte al operador.`,
  holidayNotInTimetable: (lines) =>
    `Hoy es festivo y el horario publicado de ${lines.length > 1 ? "las líneas" : "la línea"} ${capLines(lines)} puede ser el de un día normal: consulte al operador.`,
  lineWithoutTrips: (line) => `La línea ${line} se publica sin ningún viaje, así que no se pueden mostrar sus salidas (un hueco en los datos publicados, no prueba de que no haya servicio).`,
  impossibleHop: (line, from, ft, to, tt, km) => `Línea ${line}: los horarios publicados de ${from} (${ft}) a ${to} (${tt}) no son posibles${km !== null ? ` (${Math.round(km)} km)` : ""}, así que no se planifican viajes por ese tramo; las horas mostradas son las publicadas.`,
  callExcluded: (line) => `Línea ${line}: la hora o la ubicación publicada de esta parada no encaja con el resto del recorrido, así que no se planifican viajes desde ni hasta ella aquí; la hora mostrada es la publicada.`,
  noTimetable: (ops) => `${ops}: sin horario válido ni datos abiertos en tiempo real, así que no se pueden mostrar sus salidas (solo información de la estación y sus accesos).`,
  walkTo: (list) => `Salidas desde paradas a poca distancia a pie: ${list}.`,
  busRoute: " (autobús)",
  noOwnLines: "Ninguna línea con horario figura bajo este identificador: consulte una de las paradas de arriba.",
  canceledLater: (list) => `Canceladas más tarde: ${list}.`,
  skippedLater: (list) => `Circulan, pero no paran aquí: ${list}.`,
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
    "carried-update-outdated": "la actualización del viaje se refiere a una parada que pasó hace rato",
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
    "offline": "tiempo real no consultado (sin conexión)",
    "static-feed-expired": "horario caducado, así que no se pueden cruzar los datos en tiempo real",
    "no-feed-for-scope": "ninguna fuente cubre estas paradas o líneas",
    "operator-has-no-resolution": "los datos en tiempo real no se pueden cruzar con el horario",
    "trips-not-resolvable": "los datos en tiempo real no se pueden cruzar con el horario",
    "http-status": "la fuente en tiempo real respondió con un error",
    "operator-excluded": "operador excluido de esta respuesta",
  },
  whyOther: (code) => `sin datos fiables en tiempo real: ${code}`,
  noLiveData: "sin datos en tiempo real",
  nominal: (list) => `Horario aproximado (servicio por frecuencia): ${list}.`,
  secondsOld: (s) => `de hace ${s} s`,
  fetchedAgo: (s) => `consultados hace ${s} s`,
  replay: "[REPRODUCCIÓN de una captura grabada — no son datos actuales]",
  alertsCurrent: (n, replay, ages, list) => `${n} aviso(s) afectan a esta parada o sus líneas${replay}${ages ? ` (avisos ${ages})` : ""}: ${list}.`,
  alertsUnverified: (n, q) => `${n} aviso(s) de una captura que no es actual (sin verificar), p. ej. ${q}.`,
  alertsLocated: (n, ref, list) => `${n} aviso(s) de una línea de aquí nombran una parada o tren que no está en el horario (no se sitúan en esta parada)${ref}: ${list}.`,
  alertsUnnamed: (n, ref, list) => `${n} aviso(s) generales (sin línea ni parada) pueden aplicarse aquí${ref}: ${list}.`,
  notCurrent: (n, all) => `; ${all ? "" : `${n} de ellos `}de una captura que no es actual (sin verificar)`,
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
  outdatedUpdate: "l'última actualització en temps real està desfasada",
  scheduledPassed: (t) => `hora programada ${t} (ja ha passat)`,
  outdatedMayBeLate: "l'última actualització en temps real està desfasada; potser encara arriba tard",
  via: (n, t) => ` (passa per ${n} a les ${t})`,
  there: (t) => ` (allà a les ${t})`,
  platformChanged: (id) => ` — canvi d'andana (ara ${id})`,
  sourceUnverified: " (format de la font sense verificar)",
  more: (n, w) => `(${n} més en els propers ${w} min)`,
  nextLive: "Pròxim en temps real: ",
  earlier: (list, extra) => `Abans, sense predicció en temps real: ${list}${extra ? `; i ${extra} més` : ""}.`,
  noLive: (line, w) => `Sense predicció en temps real${line ? ` per a la línia ${line}` : ""} aquí en els propers ${w} min: les hores de sota no són en temps real.`,
  noDeparture: (line, towards, w, note) =>
    `Cap sortida${line ? ` de la línia ${line}` : ""}${towards ? ` que pari després a '${towards}'` : ""} en els propers ${w} min${note ? " (vegeu la nota de l'horari: no prova que no hi hagi servei)" : ""}.`,
  lineNotHere: (line, here) => `La línia ${line} no para aquí (línies aquí: ${here}). No se substitueix per una línia semblant.`,
  lineNotInTimetable: (line, ops, here) => `La línia ${line} no és a l'horari disponible aquí (línies que hi ha: ${here}); si és de ${ops}, no es pot mostrar.`,
  lineVariants: (line, v) => `La línia ${line} inclou aquí les seves variants: ${v}.`,
  noLinesInTimetable: "cap a l'horari",
  weekdayGap: (lines, days, last) =>
    `${lines.length > 1 ? "Línies" : "Línia"} ${lines.join(", ")}: l'horari publicat no té servei ${days.length > 1 ? "els dies" : "el"} ${weekdayRanges(days, CA_DAYS, (a, b) => `de ${a} a ${b}`)} després del ${last}, tot i que la resta de dies continua. És un buit en les dades publicades, no prova que no hi hagi servei.`,
  expired: (expired, date) =>
    `L'horari carregat no cobreix el ${isoDay(date)} per a: ${expired.map((e) => (e.routes ? `${e.name}, línies ${capLines(e.routes)} (acaba el ${isoDay(e.lastServiceDate)})` : `${e.name} (acaba el ${isoDay(e.lastServiceDate)})`)).join("; ")}. Si falten sortides és perquè aquest horari s'ha acabat, no perquè no hi hagi servei.`,
  thinService: (lines) =>
    `${lines.length > 1 ? "Línies" : "Línia"} ${capLines(lines)}: l'horari publicat té avui poc servei o cap, a diferència d'altres setmanes. Pot ser un festiu o un buit en les dades publicades, així que no prova que no hi hagi servei: consulteu l'operador.`,
  holidayNotInTimetable: (lines) =>
    `Avui és festiu i l'horari publicat de ${lines.length > 1 ? "les línies" : "la línia"} ${capLines(lines)} pot ser el d'un dia normal: consulteu l'operador.`,
  lineWithoutTrips: (line) => `La línia ${line} es publica sense cap viatge, així que no es poden mostrar les seves sortides (un buit en les dades publicades, no prova que no hi hagi servei).`,
  impossibleHop: (line, from, ft, to, tt, km) => `Línia ${line}: els horaris publicats de ${from} (${ft}) a ${to} (${tt}) no són possibles${km !== null ? ` (${Math.round(km)} km)` : ""}, així que no es planifiquen viatges per aquesta part del recorregut; les hores mostrades són les publicades.`,
  callExcluded: (line) => `Línia ${line}: l'hora o la ubicació publicada d'aquesta parada no correspon a la resta del recorregut, així que no es planifiquen viatges des d'ella ni fins a ella aquí; l'hora mostrada és la publicada.`,
  noTimetable: (ops) => `${ops}: sense horari vàlid ni dades obertes en temps real, així que no es poden mostrar les seves sortides (només informació de l'estació i els seus accessos).`,
  walkTo: (list) => `Sortides des de parades a poca distància a peu: ${list}.`,
  busRoute: " (autobús)",
  noOwnLines: "Sota aquest identificador no hi ha cap línia programada: consulteu una de les parades de dalt.",
  canceledLater: (list) => `Cancel·lades més tard: ${list}.`,
  skippedLater: (list) => `Circulen, però no paren aquí: ${list}.`,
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
    "carried-update-outdated": "l'actualització del viatge es refereix a una parada que va passar fa estona",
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
    "offline": "temps real no consultat (sense connexió)",
    "static-feed-expired": "horari caducat, així que no es poden encreuar les dades en temps real",
    "no-feed-for-scope": "cap font no cobreix aquestes parades o línies",
    "operator-has-no-resolution": "les dades en temps real no corresponen a l'horari",
    "trips-not-resolvable": "les dades en temps real no corresponen a l'horari",
    "http-status": "la font en temps real ha retornat un error",
    "operator-excluded": "operador exclòs d'aquesta resposta",
  },
  whyOther: (code) => `sense dades fiables en temps real: ${code}`,
  noLiveData: "sense dades en temps real",
  nominal: (list) => `Horari aproximat (servei per freqüència): ${list}.`,
  secondsOld: (s) => `de fa ${s} s`,
  fetchedAgo: (s) => `consultades fa ${s} s`,
  replay: "[REPRODUCCIÓ d'una captura enregistrada — no són dades actuals]",
  alertsCurrent: (n, replay, ages, list) => `${n} avís(os) afecten aquesta parada o les seves línies${replay}${ages ? ` (avisos ${ages})` : ""}: ${list}.`,
  alertsUnverified: (n, q) => `${n} avís(os) d'una captura que no és actual (sense verificar), p. ex. ${q}.`,
  alertsLocated: (n, ref, list) => `${n} avís(os) d'una línia d'aquí esmenten una parada o tren que no és a l'horari (no se situen en aquesta parada)${ref}: ${list}.`,
  alertsUnnamed: (n, ref, list) => `${n} avís(os) generals (sense línia ni parada) poden aplicar-se aquí${ref}: ${list}.`,
  notCurrent: (n, all) => `; ${all ? "" : `${n} d'ells `}d'una captura que no és actual (sense verificar)`,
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
/** Weekdays (Monday = 0) as ranges of consecutive days: "Monday–Thursday, Saturday". */
function weekdayRanges(days: number[], names: readonly string[], join: (a: string, b: string) => string): string {
  const sorted = [...new Set(days)].sort((a, b) => a - b);
  const out: string[] = [];
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j]! + 1) j++;
    out.push(j > i ? join(names[sorted[i]!]!, names[sorted[j]!]!) : names[sorted[i]!]!);
    i = j + 1;
  }
  return out.join(", ");
}
const EN_DAYS = Object.freeze(["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]);
const ES_DAYS = Object.freeze(["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"]);
const CA_DAYS = Object.freeze(["dilluns", "dimarts", "dimecres", "dijous", "divendres", "dissabte", "diumenge"]);

/** A reason code worded as the board words it, for answer text; the code itself stays in structuredContent. */
export function reasonText(code: string | null | undefined, language?: string): string {
  const P = boardPhrases(language);
  return code && Object.hasOwn(P.why, code) ? P.why[code]! : P.noLiveData;
}

export function boardPhrases(language: string | undefined): BoardPhrases {
  const primary = (language ?? "").trim().toLowerCase().split(/[-_]/)[0] ?? "";
  return Object.hasOwn(BY_LANGUAGE, primary) ? BY_LANGUAGE[primary]! : DEFAULT;
}
