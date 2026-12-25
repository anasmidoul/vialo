/** Words of train_status summaries per rider language (primary subtag); default: English phrases, Spanish labels (as stop_board). */
import { boardPhrases } from "../stops/phrases.js";
import type { DataStatus } from "../stops/types.js";
import type { TrainLabel, TrainNoteCode, TrainRunState } from "./types.js";

const TO_STATUS: Record<TrainLabel, DataStatus> = {
  LIVE: "EN TIEMPO REAL",
  "LIVE ESTIMATE": "ESTIMACIÓN EN VIVO",
  SCHEDULED: "HORARIO",
  "NO LIVE DATA": "SIN DATOS EN TIEMPO REAL",
};

export interface TrainPhrases {
  label: (l: TrainLabel) => string;
  state: Record<TrainRunState, string>;
  late: (min: number) => string;
  early: (min: number) => string;
  onTime: string;
  noDelay: string;
  /** The feed's delay and the reported position disagree (TrainView.delayConflict). */
  delayUnclear: (atLeastMin: number) => string;
  /** The feed's delay comes with a stop prediction long past (TrainView.delayConflict "outdated-update"). */
  delayOutdated: string;
  /** One feed reports the train cancelled, its twin's feed running (TrainView.delayConflict "cancel-conflict"). */
  cancelUnclear: (ownFeedCancelled: boolean) => string;
  next: (name: string, time: string) => string;
  position: (source: string, age: string) => string;
  estimatedPosition: string;
  stalePosition: string;
  ago: (s: number) => string;
  running: (n: number) => string;
  /** List header when no listed train's operator has live trip updates now (feeds stale or unavailable). */
  runningNotLive: (n: number) => string;
  noneMatch: string;
  /** Empty list when no trip-update feed is live now. */
  noneLive: string;
  /** List mode, cancelled_only: header and empty answer. */
  cancelledList: (n: number) => string;
  noneCancelled: string;
  /** Age of the live feeds a list was built from, e.g. "live data 20 s old". */
  feedAge: (age: string) => string;
  ambiguous: (n: string) => string;
  notFound: (n: string, date: string) => string;
  cancelled: string;
  sources: string;
  /** The same train under another number in another timetable, e.g. "Cercanías C2 84910, Lorca-Sutullena → Murcia del Carmen". */
  alsoRunsAs: (names: string) => string;
  /** Said of the other number when this one is cancelled and that feed does not report it cancelled. */
  notCancelledThere: string;
  /** In a list: the train's timetable times come from the previous daily file (TrainView.timetableFromPreviousFile). */
  olderTimetable: string;
  notes: Record<TrainNoteCode, (n: number) => string>;
}

const iso = (d: string) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`;

const EN: Omit<TrainPhrases, "label"> = {
  state: { "not-started": "not departed yet", running: "running", arrived: "arrived", finished: "finished", cancelled: "CANCELLED" },
  late: (m) => `+${m} min`,
  early: (m) => `${m} min early`,
  onTime: "on time per the feed",
  noDelay: "no live delay",
  delayUnclear: (m) => `delay unclear: feed and reported position disagree (at least +${m} min if the position is right)`,
  delayOutdated: "delay unknown: the feed's update is out of date",
  cancelUnclear: (own) => `cancellation unclear: ${own ? "reported cancelled in its feed, running in the other" : "running in its feed, reported cancelled in the other"}`,
  next: (n, t) => `next: ${n} ${t}`,
  position: (s, a) => `${s}, ${a}`,
  estimatedPosition: "estimated position (timetable + live delay)",
  stalePosition: "last reported position is not current",
  ago: (s) => (s < 60 ? `${s} s ago` : `${Math.round(s / 60)} min ago`),
  running: (n) => `${n} train(s) running with live data`,
  runningNotLive: (n) => `${n} train(s) in the last live report, which is not current: no live data now`,
  noneMatch: "No running train with live data matches these filters.",
  noneLive: "No live train data now: the live feeds are not current or not available.",
  cancelledList: (n) => `${n} train(s) reported cancelled in the live feeds`,
  noneCancelled: "No train matching these filters is reported cancelled in the live feeds.",
  feedAge: (a) => `live data ${a} old`,
  ambiguous: (n) => `Train number ${n} matches several trains; not picking one:`,
  notFound: (n, d) => `No train ${n} in the timetable on ${iso(d)}.`,
  cancelled: "cancelled",
  sources: "Sources",
  alsoRunsAs: (s) => `also runs as ${s}`,
  notCancelledThere: "not reported cancelled in that feed",
  olderTimetable: "timetable from the previous daily file, may have changed",
  notes: {
    "position-old": (n) => `The last reported position is ${n} s old: not a current position.`,
    "position-after-arrival": () => "A position is still reported after the scheduled arrival: not a current position.",
    "position-before-departure": () => "Position reported before the scheduled departure (the train may be waiting at its origin).",
    "several-positions": (n) => `${n} positions are reported for this train number (coupled portions or segments); all are listed.`,
    variants: (n) => `Runs as ${n} timetable trips that day (segments of one run).`,
    leftover: () => "The feed still lists this train after its scheduled arrival: leftover entry, not live information.",
    estimates: () => "Arrival estimates = timetable + current delay (LIVE ESTIMATE), not per-station predictions.",
    "twin-live": () => "Live data from the same train under its other number.",
    "skipped-stops": (n) => `The feed says the train will not call at ${n} of its stops (marked skipped).`,
    "delay-outdated": (n) => `The feed's delay comes with a station prediction ${n} min in the past: out of date, not used.`,
    "position-cancelled": () => "A position is still reported, but the feed reports this train cancelled: not the position of a running train.",
    "position-behind": () => "The reported position is behind where the live delay places the train: not used as the current position.",
    "delay-conflict": (n) => `The feed's delay contradicts the train's reported position (a stop it should have left ${n} min ago): delay unknown; if the position is right, at least ${n} min late.`,
    "cancel-conflict": () => "The live feeds for this train disagree: one reports it cancelled, the other running. Whether it runs is unclear: times are scheduled, not known to be on time.",
    "older-timetable": () => "Timetable times from the previous daily file: they may have changed.",
  },
};

const ES: Omit<TrainPhrases, "label"> = {
  state: { "not-started": "aún no ha salido", running: "en circulación", arrived: "ha llegado", finished: "finalizado", cancelled: "CANCELADO" },
  late: (m) => `+${m} min`,
  early: (m) => `${m} min adelantado`,
  onTime: "en hora según el feed",
  noDelay: "sin retraso en tiempo real",
  delayUnclear: (m) => `retraso incierto: el feed y la posición comunicada no cuadran (al menos +${m} min si la posición es correcta)`,
  delayOutdated: "retraso desconocido: la actualización del feed está desfasada",
  cancelUnclear: (own) => `cancelación incierta: ${own ? "cancelado según sus datos, en circulación según los otros" : "en circulación según sus datos, cancelado según los otros"}`,
  next: (n, t) => `próxima: ${n} ${t}`,
  position: (s, a) => `${s}, ${a}`,
  estimatedPosition: "posición estimada (horario + retraso en vivo)",
  stalePosition: "la última posición comunicada no es actual",
  ago: (s) => (s < 60 ? `hace ${s} s` : `hace ${Math.round(s / 60)} min`),
  running: (n) => `${n} tren(es) en circulación con datos en tiempo real`,
  runningNotLive: (n) => `${n} tren(es) en el último informe en tiempo real, que no es actual: sin datos en tiempo real ahora`,
  noneMatch: "Ningún tren en circulación con datos en tiempo real cumple estos filtros.",
  noneLive: "Sin datos de trenes en tiempo real ahora: los feeds en tiempo real no son actuales o no están disponibles.",
  cancelledList: (n) => `${n} tren(es) cancelado(s) según los datos en tiempo real`,
  noneCancelled: "Los datos en tiempo real no indican ningún tren cancelado que cumpla estos filtros.",
  feedAge: (a) => `datos en tiempo real de hace ${a}`,
  ambiguous: (n) => `El número ${n} corresponde a varios trenes; no se elige ninguno:`,
  notFound: (n, d) => `No hay tren ${n} en el horario del ${iso(d)}.`,
  cancelled: "cancelado",
  sources: "Fuentes",
  alsoRunsAs: (s) => `también circula como ${s}`,
  notCancelledThere: "sin cancelación en esos datos",
  olderTimetable: "horario del archivo diario anterior, puede haber cambiado",
  notes: {
    "position-old": (n) => `La última posición comunicada tiene ${n} s: no es la posición actual.`,
    "position-after-arrival": () => "Se sigue comunicando una posición después de la llegada prevista: no es la posición actual.",
    "position-before-departure": () => "Posición comunicada antes de la salida prevista (el tren puede estar esperando en origen).",
    "several-positions": (n) => `Se comunican ${n} posiciones para este número de tren (composiciones acopladas o tramos); se listan todas.`,
    variants: (n) => `Circula como ${n} viajes del horario ese día (tramos de un mismo recorrido).`,
    leftover: () => "El feed sigue listando este tren después de su llegada prevista: entrada residual, no es información en tiempo real.",
    estimates: () => "Llegadas estimadas = horario + retraso actual (ESTIMACIÓN EN VIVO), no predicciones por estación.",
    "twin-live": () => "Datos en tiempo real del mismo tren con su otro número.",
    "skipped-stops": (n) => `Según el feed, el tren no efectuará parada en ${n} de sus estaciones (marcadas como suprimidas).`,
    "delay-outdated": (n) => `El retraso del feed va con una previsión de estación de hace ${n} min: desfasado, no se usa.`,
    "position-cancelled": () => "Se sigue comunicando una posición, pero el feed indica que este tren está cancelado: no es la posición de un tren en circulación.",
    "position-behind": () => "La posición comunicada va por detrás de donde el retraso en vivo sitúa el tren: no se usa como posición actual.",
    "delay-conflict": (n) => `El retraso del feed no cuadra con la posición comunicada (una estación que debería haber dejado hace ${n} min): retraso desconocido; si la posición es correcta, al menos ${n} min de retraso.`,
    "cancel-conflict": () => "Los datos en tiempo real de este tren no coinciden: unos lo dan por cancelado y otros en circulación. No se sabe si circula: horario previsto, sin confirmar que vaya en hora.",
    "older-timetable": () => "Horario del archivo diario anterior: puede haber cambiado.",
  },
};

const CA: Omit<TrainPhrases, "label"> = {
  state: { "not-started": "encara no ha sortit", running: "en circulació", arrived: "ha arribat", finished: "finalitzat", cancelled: "CANCEL·LAT" },
  late: (m) => `+${m} min`,
  early: (m) => `${m} min avançat`,
  onTime: "a l'hora segons el feed",
  noDelay: "sense retard en temps real",
  delayUnclear: (m) => `retard incert: el feed i la posició comunicada no quadren (almenys +${m} min si la posició és correcta)`,
  delayOutdated: "retard desconegut: l'actualització del feed està desfasada",
  cancelUnclear: (own) => `cancel·lació incerta: ${own ? "cancel·lat segons les seves dades, en circulació segons les altres" : "en circulació segons les seves dades, cancel·lat segons les altres"}`,
  next: (n, t) => `propera: ${n} ${t}`,
  position: (s, a) => `${s}, ${a}`,
  estimatedPosition: "posició estimada (horari + retard en directe)",
  stalePosition: "l'última posició comunicada no és actual",
  ago: (s) => (s < 60 ? `fa ${s} s` : `fa ${Math.round(s / 60)} min`),
  running: (n) => `${n} tren(s) en circulació que tenen dades en temps real`,
  runningNotLive: (n) => `${n} tren(s) a l'últim informe en temps real, que no és actual: sense dades en temps real ara`,
  noneMatch: "Cap tren en circulació que tingui dades en temps real compleix aquests filtres.",
  noneLive: "Sense dades de trens en temps real ara: els feeds en temps real no són actuals o no estan disponibles.",
  cancelledList: (n) => `${n} tren(s) cancel·lat(s) segons les dades en temps real`,
  noneCancelled: "Les dades en temps real no indiquen cap tren cancel·lat que compleixi aquests filtres.",
  feedAge: (a) => `dades en temps real de fa ${a}`,
  ambiguous: (n) => `El número ${n} correspon a diversos trens; no se'n tria cap:`,
  notFound: (n, d) => `No hi ha cap tren ${n} a l'horari del ${iso(d)}.`,
  cancelled: "cancel·lat",
  sources: "Fonts",
  alsoRunsAs: (s) => `també circula com ${s}`,
  notCancelledThere: "sense cancel·lació en aquelles dades",
  olderTimetable: "horari del fitxer diari anterior, pot haver canviat",
  notes: {
    "position-old": (n) => `L'última posició comunicada té ${n} s: no és la posició actual.`,
    "position-after-arrival": () => "Encara es comunica una posició després de l'arribada prevista: no és la posició actual.",
    "position-before-departure": () => "Posició comunicada abans de la sortida prevista (el tren pot estar esperant a l'origen).",
    "several-positions": (n) => `Es comuniquen ${n} posicions per a aquest número de tren (composicions acoblades o trams); es llisten totes.`,
    variants: (n) => `Circula com ${n} viatges de l'horari aquell dia (trams d'un mateix recorregut).`,
    leftover: () => "El feed encara llista aquest tren després de l'arribada prevista: entrada residual, no és informació en temps real.",
    estimates: () => "Arribades estimades = horari + retard actual (ESTIMACIÓ EN DIRECTE), no prediccions per estació.",
    "twin-live": () => "Dades en temps real del mateix tren sota el seu altre número.",
    "skipped-stops": (n) => `Segons el feed, el tren no farà parada a ${n} de les seves estacions (marcades com a suprimides).`,
    "delay-outdated": (n) => `El retard del feed porta una previsió d'estació de fa ${n} min: desfasat, no s'utilitza.`,
    "position-cancelled": () => "Encara es comunica una posició, però el feed indica que aquest tren està cancel·lat: no és la posició d'un tren en circulació.",
    "position-behind": () => "La posició comunicada va per darrere d'on el retard en directe situa el tren: no s'utilitza com a posició actual.",
    "delay-conflict": (n) => `El retard del feed contradiu la posició comunicada (una estació que hauria d'haver deixat fa ${n} min): retard desconegut; si la posició és correcta, almenys ${n} min de retard.`,
    "cancel-conflict": () => "Les dades en temps real d'aquest tren no coincideixen: unes el donen per cancel·lat i les altres en circulació. No se sap si circula: horari previst, sense confirmar que vagi a l'hora.",
    "older-timetable": () => "Horari del fitxer diari anterior: pot haver canviat.",
  },
};

const TABLES: Record<string, Omit<TrainPhrases, "label">> = { en: EN, es: ES, ca: CA };

export function trainPhrases(language: string | undefined): TrainPhrases & { primary: string } {
  const primary = (language ?? "").trim().toLowerCase().split(/[-_]/)[0] ?? "";
  const labels = boardPhrases(language).labels;
  const table = Object.hasOwn(TABLES, primary) ? TABLES[primary]! : EN;
  return { ...table, label: (l) => labels[TO_STATUS[l]], primary };
}
