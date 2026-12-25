/**
 * Dates in a notice's text (realtime/alert-dates.ts). The first texts are Renfe's own (GTFS-RT alerts, 19 Dec 2026;
 * Renfe Operadora, CC BY 4.0): Renfe publishes every notice open-ended from the day it is posted, so its text is the only
 * place its dates appear. The rest are invented to pin the cases where the text must not be read.
 */
import { describe, expect, it } from "vitest";
import { alertTextDates } from "../../src/realtime/alert-dates.js";

describe("alertTextDates: Renfe's texts", () => {
  it("C5 works on 19 and 20 Dec (a station named after a date is not a date)", () => {
    const t =
      "#MadC5 Debido a obras de mejora en la infraestructura en la línea C-5, durante los días 19 y 20 de diciembre, los trenes no prestarán servicio entre las estaciones de Villaverde Alto y Atocha. Durante este tiempo, las estaciones de Puente Alcocer, Orcasitas y Doce de Octubre permanecerán cerradas. Recomendamos consultar horarios antes de viajar.";
    expect(alertTextDates(t, "20261215")).toEqual(["20261219", "20261220"]);
  });

  it("Sol closed on Monday 21 Dec, 17:00–20:30 (times are not open-ended wording; the weekday agrees)", () => {
    const t = "#MadC3 #MadC4 Por riesgo de aglomeraciones, el lunes 21 de diciembre desde las 17:00h hasta las 20:30h, los trenes no efectuarán parada en la estación de SOL, que permanecerá cerrada.";
    expect(alertTextDates(t, "20261219")).toEqual(["20261221"]);
  });

  it("a range: Rodalies works from 15 to 21 Dec", () => {
    const t = "Circulación interrumpida entre Vilanova i la Geltrú y Gavà por obras en la estación de Castelldefels del 15 al 21 de diciembre. Servicio alternativo por carretera con autobuses directos entre Sant Vicenç de Calders y El Prat de Llobregat.";
    expect(alertTextDates(t, "20261215")).toEqual(["20261215", "20261216", "20261217", "20261218", "20261219", "20261220", "20261221"]);
  });

  it("a list with years, across the new year", () => {
    const t = "Con motivo de las festividades, los servicios de Cercanías València adaptan sus horarios tanto a sus trenes como en los servicios que se están realizando por transporte alterativo por carretera para los días 24, 25 y 31 de diciembre de 2026, y por el 1 de enero de 2027.";
    expect(alertTextDates(t, "20261217")).toEqual(["20261224", "20261225", "20261231", "20270101"]);
  });

  it("a bilingual text: the Basque half is ignored, the Spanish date read", () => {
    const t = "#DonostiaAldiriakC1 Abenduaren 21ean, Santo Tomas eguna dela eta, Donostiako Aldirietako zerbitzua indartuko da tren bereziekin. // #SanSebastianC1 El 21 de diciembre, con motivo de la festividad de Santo Tomás, se reforzará el servicio con trenes especiales.";
    expect(alertTextDates(t, "20261214")).toEqual(["20261221"]);
  });

  it("open-ended wording gives no dates: new timetables from a date, a rule from a date, a numeric date", () => {
    expect(alertTextDates("#Línea C3. Entran en vigor nuevos horarios a partir del 30 de noviembre.", "20261126")).toBeNull();
    expect(alertTextDates("Desde el día 3 de febrero, el transporte de bicicletas se rige por las condiciones generales.", "20250609")).toBeNull();
    expect(alertTextDates("#NUEVOS HORARIOS# A partir del 21-12-26, entrarán en vigor nuevos horarios en las líneas C1, C2, C3 y C6.", "20261217")).toBeNull();
  });

  it("no date in the text: no dates (lift notices, open-ended works)", () => {
    expect(alertTextDates("Ascensor de la estación de Zarzaquemada, con acceso a vía 1, sentido Móstoles-El Soto. Se encuentra fuera de servicio.", "20261205")).toBeNull();
    expect(alertTextDates("#MadC9 Por obras de reforma integral en la línea C-9, se encuentra suspendido el servicio de trenes entre las estaciones de Cercedilla-Puerto de Navacerrada-Los Cotos.", "20260327")).toBeNull();
  });
});

describe("alertTextDates: when the text must not be read", () => {
  it("a year is the first that puts the date no more than 60 days before the start", () => {
    expect(alertTextDates("Obras los días 2 y 3 de enero.", "20261228")).toEqual(["20270102", "20270103"]);
    expect(alertTextDates("Obras del 28 de diciembre al 3 de enero.", "20261220")).toEqual(["20261228", "20261229", "20261230", "20261231", "20270101", "20270102", "20270103"]);
  });

  it("a month the text names outside a date read here: no dates", () => {
    expect(alertTextDates("Obras durante el mes de enero y los días 19 y 20 de diciembre.", "20261215")).toBeNull();
    expect(alertTextDates("OBRAS LOS DÍAS 19 Y 20 DE DICIEMBRE. CERRADA LA ESTACIÓN DE DOCE DE OCTUBRE.", "20261215")).toBeNull();
  });

  it.each([
    "Obras entre el 19 y el 23 de diciembre.",
    "Obras entre los días 19 al 23 de diciembre.",
    "Obras los días 19 al 23 de diciembre.",
    "Obras el 19 y el 20 de diciembre.",
    "Obras el sábado 19 y domingo 20 de diciembre.",
    "Obras el sábado 19 y el domingo 20 de diciembre.",
    "Obras los días 19, 20 y también el 23 de diciembre.",
    "Obras el día 19 y del 21 al 23 de diciembre.",
    "Obras del 19 al 20 y el 23 de diciembre.",
    "Obras del 19 a 23 de diciembre.",
    "Obras 19-23 de diciembre.",
    "Obras el 19 e igualmente el día 23 de diciembre.",
    "Obras entre los días 19 y 23 de diciembre.",
    "Obras entre 19 y 23 de diciembre.",
    "Obras de 19 a 23 de diciembre.",
    "Obras del 19 de diciembre a 23 de diciembre.",
    "Obras desde 19 de diciembre a 23 de diciembre.",
    "OBRAS LOS DÍAS 19 AL 23 DE DICIEMBRE.",
    "Obras os días 3 e 4 de abril.",
    "La estación permanecerá cerrada salvo el 25 de diciembre.",
  ])("a day the text gives outside a date read here: no dates (%s)", (text) => {
    expect(alertTextDates(text, "20261215")).toBeNull();
  });

  it("other numbers are not days: lines, times, train counts, tracks", () => {
    const day = ["20261221"];
    expect(alertTextDates("El lunes 21 de diciembre, de 17:00h a 20:30h, los trenes de la línea C-5 circulan por la vía 2.", "20261219")).toEqual(day);
    expect(alertTextDates("El 21 de diciembre se suprimen 4 trenes de la C4, con retrasos de 10 minutos en el resto.", "20261219")).toEqual(day);
    expect(alertTextDates("El 21 de diciembre el servicio termina a las 22 h y el tren de las 23.", "20261219")).toEqual(day);
  });

  it("an end without a start, a weekday that disagrees, an impossible date: no dates", () => {
    expect(alertTextDates("Servicio por carretera hasta el 15 de enero.", "20261215")).toBeNull();
    expect(alertTextDates("El martes 21 de diciembre la estación estará cerrada.", "20261219")).toBeNull();
    expect(alertTextDates("Obras el 31 de noviembre.", "20261115")).toBeNull();
  });
});
