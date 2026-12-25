/**
 * Whether a notice is about station accessibility only (a lift, an escalator, access for reduced mobility) rather than
 * about the service. Renfe sets no effect code on these (UNKNOWN_EFFECT, 19 Dec 2026: 44 of 68 notices were lifts,
 * escalators or reduced-mobility access), so its Spanish text is read; a source that publishes ACCESSIBILITY_ISSUE
 * (TMB's adapter) is taken at its word.
 *
 * Conservative by construction: the text must name a lift, escalator or reduced-mobility access AND name nothing about
 * the service (trains, circulation, suspension, buses, timetables, a closure, a stop, delays, works on the line). A
 * notice with both stays a service notice. The kind only chooses where a notice is listed; nothing is dropped.
 */
import type { RtAlert } from "./types.js";

const ACCESS = /\bascensor(?:es)?\b|\bASC\s*(?:N\s*[º°o.]\s*)?\d|\bescaleras? mec[aá]nicas?\b|\belevador(?:es)?\b|\bPMR\b|\bmovilidad reducida\b|\bin+accesib|\baccesib/i;
const SERVICE = /\btren(?:es)?\b|circulaci[oó]n|servicio ferroviario|\bno efectuar|\bno prestar|suspend|interrump|\bautob[uú]s|carretera|horario|\bcerrad[ao]s?\b|\bcierre\b|\bparada\b|\bretras|\bdemora|\bobras de (?:mejora|reforma)/i;

export type AlertKind = "accessibility" | "service";

export function alertKind(alert: Pick<RtAlert, "effect" | "header" | "description">): AlertKind {
  if (alert.effect === "ACCESSIBILITY_ISSUE") return "accessibility";
  const text = [alert.header.es, alert.description.es].filter((x) => x?.trim()).join(" ");
  return text && ACCESS.test(text) && !SERVICE.test(text) ? "accessibility" : "service";
}
