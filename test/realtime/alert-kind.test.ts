/**
 * Station accessibility notices (realtime/alert-kind.ts). The texts are Renfe's own (GTFS-RT alerts, 19 Dec 2026;
 * Renfe Operadora, CC BY 4.0) unless marked invented. Renfe sets no effect code on any of them.
 */
import { describe, expect, it } from "vitest";
import { alertKind } from "../../src/realtime/alert-kind.js";

const kind = (es: string, effect = "UNKNOWN_EFFECT") => alertKind({ effect, header: {}, description: { es } });

describe("alertKind", () => {
  it("lifts, escalators and reduced-mobility access are accessibility notices", () => {
    expect(kind("Ascensor de la estación Zarzaquemada, con acceso a vía 1, sentido Móstoles-El Soto. Se encuentra fuera de servicio.")).toBe("accessibility");
    expect(kind("ASC 1 con acceso a vestibulo inferior a superior fuera de servicio por obras. LINEAS C8 Y C10 INNACESIBLE LA ESTACION")).toBe("accessibility");
    // 25 Dec 2026: the same abbreviation with "Nº".
    expect(kind("ASC Nº 3 DE LA ESTACION DE SOL SE ENCUENTRA FUERA DE SERVICIO CON DIRECCION A MEZANINA VIA 1 SENTIDO COLMENAR ALCOBENDAS.")).toBe("accessibility");
    expect(kind("ASC Nº3 CON ACCESO A ENTREPLANTA A VÍA 2 SENTIDO MÓSTOLES EL SOTO")).toBe("accessibility");
    expect(kind("Renfe Cercanías Málaga informa que la estación de Los Álamos no es accesible temporalmente para PMR. Rogamos disculpen las molestias")).toBe("accessibility");
    expect(kind("LA PEÑA. 1. trenbideko eskailera mekanikoak zerbitzuz kanpo daude. // LA PEÑA. Escalera mecánica de acceso a anden 1 fuera de servicio")).toBe("accessibility");
  });

  it("service notices stay service notices: closures, works, buses", () => {
    expect(kind("#MadC3 #MadC4 Por riesgo de aglomeraciones, el lunes 21 de diciembre desde las 17:00h hasta las 20:30h, los trenes no efectuarán parada en la estación de SOL, que permanecerá cerrada.")).toBe("service");
    expect(kind("#MadC5 Debido a obras de mejora en la infraestructura en la línea C-5, durante los días 19 y 20 de diciembre, los trenes no prestarán servicio entre las estaciones de Villaverde Alto y Atocha.")).toBe("service");
    expect(kind("Se prestará servicio de autobús para este recorrido.", "MODIFIED_SERVICE")).toBe("service");
    expect(kind("El acceso principal de la estación de Güenes se encuentra temporalmente cerrado debido a una avería.")).toBe("service");
  });

  it("a notice about a lift AND the service stays a service notice (invented); a published effect is taken at its word", () => {
    expect(kind("Ascensor fuera de servicio. Además, los trenes no efectuarán parada en la estación hasta las 20:00.")).toBe("service");
    expect(kind("Ascensor fuera de servicio por obras de mejora en la línea.")).toBe("service");
    expect(alertKind({ effect: "ACCESSIBILITY_ISSUE", header: { ca: "Ascensor fora de servei" }, description: {} })).toBe("accessibility");
    expect(kind("")).toBe("service");
  });
});
