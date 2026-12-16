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
  next: (name: string, time: string) => string;
  position: (source: string, age: string) => string;
  estimatedPosition: string;
  stalePosition: string;
  ago: (s: number) => string;
  running: (n: number) => string;
  noneMatch: string;
  ambiguous: (n: string) => string;
  notFound: (n: string, date: string) => string;
  cancelled: string;
  sources: string;
  /** The same train under another number in another timetable, e.g. "Cercanías C2 84910, Lorca-Sutullena → Murcia del Carmen". */
  alsoRunsAs: (names: string) => string;
  /** Said of the other number when this one is cancelled and that feed does not report it cancelled. */
  notCancelledThere: string;
  notes: Record<TrainNoteCode, (n: number) => string>;
}

const iso = (d: string) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`;

const EN: Omit<TrainPhrases, "label"> = {
  state: { "not-started": "not departed yet", running: "running", arrived: "arrived", finished: "finished", cancelled: "CANCELLED" },
  late: (m) => `+${m} min`,
  early: (m) => `${m} min early`,
  onTime: "on time per the feed",
  noDelay: "no live delay",
  next: (n, t) => `next: ${n} ${t}`,
  position: (s, a) => `${s}, ${a}`,
  estimatedPosition: "estimated position (timetable + live delay)",
  stalePosition: "last reported position is not current",
  ago: (s) => (s < 60 ? `${s} s ago` : `${Math.round(s / 60)} min ago`),
  running: (n) => `${n} train(s) running with live data`,
  noneMatch: "No running train with live data matches these filters.",
  ambiguous: (n) => `Train number ${n} matches several trains; not picking one:`,
  notFound: (n, d) => `No train ${n} in the timetable on ${iso(d)}.`,
  cancelled: "cancelled",
  sources: "Sources",
  alsoRunsAs: (s) => `also runs as ${s}`,
  notCancelledThere: "not reported cancelled in that feed",
  notes: {
    "position-old": (n) => `The last reported position is ${n} s old: not a current position.`,
    "position-after-arrival": () => "A position is still reported after the scheduled arrival: not a current position.",
    "position-before-departure": () => "Position reported before the scheduled departure (the train may be waiting at its origin).",
    "several-positions": (n) => `${n} positions are reported for this train number (coupled portions or segments); all are listed.`,
    variants: (n) => `Runs as ${n} timetable trips that day (segments of one run).`,
    leftover: () => "The feed still lists this train after its scheduled arrival: leftover entry, not live information.",
    estimates: () => "Arrival estimates = timetable + current delay (LIVE ESTIMATE), not per-station predictions.",
    "twin-live": () => "Live data from the same train under its other number.",
  },
};

const ES: Omit<TrainPhrases, "label"> = {
  state: { "not-started": "aún no ha salido", running: "en circulación", arrived: "ha llegado", finished: "finalizado", cancelled: "CANCELADO" },
  late: (m) => `+${m} min`,
  early: (m) => `${m} min adelantado`,
  onTime: "en hora según el feed",
  noDelay: "sin retraso en tiempo real",
  next: (n, t) => `próxima: ${n} ${t}`,
  position: (s, a) => `${s}, ${a}`,
  estimatedPosition: "posición estimada (horario + retraso en vivo)",
  stalePosition: "la última posición comunicada no es actual",
  ago: (s) => (s < 60 ? `hace ${s} s` : `hace ${Math.round(s / 60)} min`),
  running: (n) => `${n} tren(es) en circulación con datos en tiempo real`,
  noneMatch: "Ningún tren en circulación con datos en tiempo real cumple estos filtros.",
  ambiguous: (n) => `El número ${n} corresponde a varios trenes; no se elige ninguno:`,
  notFound: (n, d) => `No hay tren ${n} en el horario del ${iso(d)}.`,
  cancelled: "cancelado",
  sources: "Fuentes",
  alsoRunsAs: (s) => `también circula como ${s}`,
  notCancelledThere: "sin cancelación en esos datos",
  notes: {
    "position-old": (n) => `La última posición comunicada tiene ${n} s: no es la posición actual.`,
    "position-after-arrival": () => "Se sigue comunicando una posición después de la llegada prevista: no es la posición actual.",
    "position-before-departure": () => "Posición comunicada antes de la salida prevista (el tren puede estar esperando en origen).",
    "several-positions": (n) => `Se comunican ${n} posiciones para este número de tren (composiciones acopladas o tramos); se listan todas.`,
    variants: (n) => `Circula como ${n} viajes del horario ese día (tramos de un mismo recorrido).`,
    leftover: () => "El feed sigue listando este tren después de su llegada prevista: entrada residual, no es información en tiempo real.",
    estimates: () => "Llegadas estimadas = horario + retraso actual (ESTIMACIÓN EN VIVO), no predicciones por estación.",
    "twin-live": () => "Datos en tiempo real del mismo tren con su otro número.",
  },
};

const CA: Omit<TrainPhrases, "label"> = {
  state: { "not-started": "encara no ha sortit", running: "en circulació", arrived: "ha arribat", finished: "finalitzat", cancelled: "CANCEL·LAT" },
  late: (m) => `+${m} min`,
  early: (m) => `${m} min avançat`,
  onTime: "a l'hora segons el feed",
  noDelay: "sense retard en temps real",
  next: (n, t) => `propera: ${n} ${t}`,
  position: (s, a) => `${s}, ${a}`,
  estimatedPosition: "posició estimada (horari + retard en directe)",
  stalePosition: "l'última posició comunicada no és actual",
  ago: (s) => (s < 60 ? `fa ${s} s` : `fa ${Math.round(s / 60)} min`),
  running: (n) => `${n} tren(s) en circulació que tenen dades en temps real`,
  noneMatch: "Cap tren en circulació que tingui dades en temps real compleix aquests filtres.",
  ambiguous: (n) => `El número ${n} correspon a diversos trens; no se'n tria cap:`,
  notFound: (n, d) => `No hi ha cap tren ${n} a l'horari del ${iso(d)}.`,
  cancelled: "cancel·lat",
  sources: "Fonts",
  alsoRunsAs: (s) => `també circula com ${s}`,
  notCancelledThere: "sense cancel·lació en aquelles dades",
  notes: {
    "position-old": (n) => `L'última posició comunicada té ${n} s: no és la posició actual.`,
    "position-after-arrival": () => "Encara es comunica una posició després de l'arribada prevista: no és la posició actual.",
    "position-before-departure": () => "Posició comunicada abans de la sortida prevista (el tren pot estar esperant a l'origen).",
    "several-positions": (n) => `Es comuniquen ${n} posicions per a aquest número de tren (composicions acoblades o trams); es llisten totes.`,
    variants: (n) => `Circula com ${n} viatges de l'horari aquell dia (trams d'un mateix recorregut).`,
    leftover: () => "El feed encara llista aquest tren després de l'arribada prevista: entrada residual, no és informació en temps real.",
    estimates: () => "Arribades estimades = horari + retard actual (ESTIMACIÓ EN DIRECTE), no prediccions per estació.",
    "twin-live": () => "Dades en temps real del mateix tren sota el seu altre número.",
  },
};

const TABLES: Record<string, Omit<TrainPhrases, "label">> = { en: EN, es: ES, ca: CA };

export function trainPhrases(language: string | undefined): TrainPhrases & { primary: string } {
  const primary = (language ?? "").trim().toLowerCase().split(/[-_]/)[0] ?? "";
  const labels = boardPhrases(language).labels;
  const table = Object.hasOwn(TABLES, primary) ? TABLES[primary]! : EN;
  return { ...table, label: (l) => labels[TO_STATUS[l]], primary };
}
