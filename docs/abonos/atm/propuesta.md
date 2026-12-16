# Vialo Abonos: propuesta de integración con la T-mobilitat

**Para:** Consorci de l'Autoritat del Transport Metropolità (ATM), Área de T-mobilitat y Área de Sistemas e Innovación
**De:** [Nombre y apellidos], [cargo], Vialo ([entidad jurídica])
**Fecha:** [fecha]
**Objeto:** solicitar una reunión técnica para valorar si Vialo puede convertirse en canal de comercialización externo autorizado o en proveedor de servicios de movilidad de la T-mobilitat.

> Note for the sender (delete before sending): bracketed fields are yours to fill. Every statement about Vialo below was true on 16 Dec 2026; re-check the production facts before sending. Nothing here claims users, agreements or an endorsement.

---

## 1. Resumen

Vialo es un servidor de código abierto que permite a los asistentes de inteligencia artificial responder con datos oficiales sobre el transporte público de Cataluña. Proponemos ampliarlo con **Vialo Abonos**: la gestión de los títulos de transporte de una persona mediante una conversación. Consultar soportes y títulos, comprar y recargar, gestionar los cambios que permita la normativa y verificar cada operación.

No tenemos acceso a cuentas de la T-mobilitat. Queremos obtenerlo **únicamente por los mecanismos que la ATM autorice**, y cumpliendo los requisitos de homologación, seguridad, protección de datos, contratación y comerciales que correspondan. Pedimos una reunión técnica para entender si es posible y cómo.

## 2. Qué es Vialo hoy

- **Servidor MCP** (Model Context Protocol, el estándar abierto con el que asistentes como Claude se conectan a herramientas externas) con diez herramientas de consulta:
  - paradas y próximas salidas;
  - líneas;
  - transporte cercano;
  - incidencias;
  - planificación de rutas;
  - comprobación de incidencias en un trayecto;
  - tarifas por trayecto y recomendación del título más conveniente según el patrón de viajes;
  - informe de cobertura.
- **En producción** en `https://mcp.vialoo.es/mcp` desde el 15 de diciembre de 2026. Es un servicio público, anónimo y sin estado: no guarda datos personales. Web: https://www.vialoo.es.
- **Datos:**
  - GTFS agregado de la ATM, con tarifas GTFS-Fares v2 del Sistema Tarifario Integrado, a través del Punto de Acceso Nacional;
  - tiempo real de Rodalies (Renfe) y de los autobuses metropolitanos (AMB);
  - incidencias públicas.
  - Se respetan y muestran las atribuciones que exige cada fuente.
- **Contrato de honestidad,** comprobado por tests:
  - nunca se inventa una hora, un retraso o una tarifa;
  - cada dato indica si es en tiempo real, una estimación o el horario programado, y de qué fuente procede.
- **Idiomas:** castellano, catalán e inglés.
- **Código abierto** con licencia MIT. [Repositorio: indicar si es público o si se facilita bajo petición.]
- Vialo no es un producto oficial de la ATM ni de ningún operador, y no afirma lo contrario.

## 3. La propuesta: Vialo Abonos

Una persona pide a su asistente, en lenguaje natural:

- «¿Qué títulos tengo y cuándo caducan?»
- «Recarga mi T-usual en la tarjeta para el mes que viene.»
- «Empiezo a trabajar en Sant Cugat en enero, ¿qué me conviene?»

Vialo prepara la operación exacta y la muestra para su confirmación: soporte, título, zonas, inicio de validez e importe oficial. La ejecuta por el canal oficial y comprueba el resultado.

**Operaciones que querríamos soportar,** por fases y siempre que la ATM las ponga a disposición de los canales:

1. **Información de cuenta y soportes:** soportes vinculados, títulos activos, validez, estado del soporte.
2. **Historial:** compras y recargas recientes.
3. **Compra y recarga de títulos** en el soporte que elija la persona, con precio oficial y confirmación explícita.
4. **Estado de cada transacción** hasta su resultado definitivo.
5. **Gestión de títulos permitida por la normativa:** cambio de título agotado, devolución dentro de plazo, gestión de personas a cargo si la cuenta lo permite.

**Lo que Vialo no hará nunca:**

- pedir o guardar la contraseña de la T-mobilitat;
- tratar datos de tarjetas de pago;
- leer o escribir en tarjetas físicas;
- usar interfaces no autorizadas;
- presentar como completada una operación sin confirmación del sistema oficial.

## 4. Por qué una interfaz conversacional

- **De la intención a la operación correcta.** Muchas personas saben adónde y con qué frecuencia viajan, pero no qué título les conviene. Vialo ya calcula esa recomendación con las tarifas oficiales y puede convertirla en la compra correcta en el soporte correcto.
- **Las normas, explicadas en el momento de decidir:** cambio de título solo cuando el actual está agotado, devoluciones en 24 horas y antes de la primera validación, diferencias entre tarjeta y móvil, documentación de las bonificaciones. Así se reducen errores y consultas a atención al cliente.
- **Todo el viaje en un mismo sitio:** planificar la ruta, ver incidencias en tiempo real y tener el título adecuado.
- **Accesibilidad e idiomas:** una conversación en castellano, catalán o inglés puede ayudar a quien tiene dificultades con las aplicaciones.
- **Complemento, no sustituto, de la app T-mobilitat.** La app sigue siendo el sistema de referencia, la validación y la cartera. Vialo aporta un canal más, ya integrado en los asistentes que la gente utiliza.

## 5. Encaje con la arquitectura T-mobilitat, tal como la entendemos

Lo que sigue se basa solo en documentación pública. Puede estar incompleto o desactualizado, y les agradeceríamos que lo corrigieran.

- **ccTIU virtual (exp. C-18/2023).** La plataforma permite que «actores externos (canales de venta externo, servicios de movilidad…)» ejecuten Operativas Dinámicas «sin necesidad de tener conocimiento tecnológico (servicios de seguridad criptográfica incluidos)». Es el mecanismo que preferiríamos: Vialo nunca gestionaría claves ni criptografía, y todas las operaciones se ejecutarían dentro de la infraestructura de la ATM.
- **Integración de canales de comercialización externos (exp. C-41/2022).** Entendemos que es la plataforma prevista para incorporar canales externos de forma interoperable. Querríamos saber si admite nuevos canales y con qué proceso.
- **Plataforma Integrada de Movilidad, PIM (exp. C-8/2023 y C-9/2023).** Se describe como una «plataforma de plataformas» con API para proveedores de servicios de movilidad y un modelo de comisión por transacción. Querríamos saber en qué estado está y si contempla un papel para un asistente conversacional.
- **Homologación (exp. C-43/2022 y C-4/2024).** Entendemos que existe un proceso de homologación de integradores y proveedores, y estamos dispuestos a seguirlo.

## 6. Cómo lo construiríamos

- **Servicio separado** del servidor público actual, que seguiría siendo anónimo y de solo lectura.
- **Autorización delegada:**
  - la persona inicia sesión en la página de la ATM, nunca en Vialo;
  - Vialo recibe un permiso limitado y revocable;
  - las credenciales se guardan cifradas con gestión de claves y se eliminan al desvincular la cuenta.
- **Pago** en el flujo que la ATM determine (página de pago propia o pasarela homologada). Vialo no ve datos de tarjeta.
- **Confirmación expresa** antes de cada operación, ligada a su contenido exacto: título, soporte, zonas, inicio de validez e importe.
- **Identificador único e idempotencia** en cada operación, para que un reintento nunca provoque un doble cobro.
- **Ciclo de vida explícito:** preparada → pendiente de confirmación → pendiente en el canal oficial → pago pendiente → completada, fallida, rechazada, caducada o desconocida.
  - Solo el sistema oficial puede marcar una operación como completada.
  - Si no hay respuesta tras un envío, el estado es «desconocido» y se consulta antes de reintentar.
- **Minimización de datos:**
  - registro de auditoría sin contraseñas, sin datos de pago y sin números de tarjeta impresos;
  - registros técnicos sin argumentos;
  - conservación limitada al mínimo legal.
- **Desarrollo y pruebas en el entorno de pruebas de la ATM,** si existe, antes de cualquier uso real.

## 7. Nuestros compromisos

- Usar exclusivamente las API, SDK y mecanismos que la ATM autorice.
- Seguir el proceso de homologación y las pruebas en los entornos que la ATM determine.
- Cumplir el RGPD y la LOPDGDD: encargo de tratamiento o el reparto de responsabilidades que se acuerde, evaluación de impacto y especial cuidado con los menores y las personas a cargo.
- Cumplir el Esquema Nacional de Seguridad en el nivel que se requiera, y someternos a revisiones de seguridad.
- Formalizar los acuerdos contractuales, seguros y condiciones comerciales que correspondan.
- Identificar siempre a la ATM como vendedora y a Vialo como canal, sin sugerir un respaldo que no exista.
- Retirar o pausar la funcionalidad de inmediato si la ATM lo solicita.

## 8. Qué les pedimos

Una reunión técnica para resolver estas preguntas (el detalle está en el documento de preguntas adjunto):

1. ¿Puede una empresa independiente o una startup convertirse en canal de comercialización externo autorizado?
2. ¿Puede Vialo acceder a la ccTIU?
3. ¿Existe un proceso de incorporación técnica?
4. ¿Hay un entorno de pruebas (sandbox)?
5. ¿Están disponibles las especificaciones de las API y los SDK?
6. ¿Puede la ccTIU ofrecer tanto operaciones de venta como consultas de cuenta y de soportes?
7. ¿Permite consultar los títulos y soportes existentes de una persona, o se limita a nuevas ventas y recargas?
8. ¿Se puede obtener el resultado de cada transacción de forma programática?
9. ¿Qué certificaciones, acuerdos y seguros se requieren?
10. ¿Cuáles son las comisiones y los costes por transacción?
11. ¿Puede un agente conversacional de inteligencia artificial ser considerado proveedor de servicios de movilidad?
12. ¿Está la PIM abierta actualmente a nuevas integraciones externas?

Quedamos a su disposición para ampliar cualquier punto, hacer una demostración del servicio actual o adaptar la propuesta a sus requisitos.

[Nombre y apellidos]
[Cargo] · Vialo
[Correo electrónico] · [Teléfono]
https://www.vialoo.es
