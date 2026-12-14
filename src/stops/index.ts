/**
 * Live Stop & Location Intelligence: pure functions over StaticStore + RealtimeService +
 * region config. Results are plain JSON-serializable data with a natural-language `summary`.
 */
export { resolveStop, linesAtStop } from "./resolve.js";
export { stopBoard } from "./board.js";
export { nearby } from "./nearby.js";
export { alertsNear, alertsForStop } from "./alerts.js";
export type * from "./types.js";
