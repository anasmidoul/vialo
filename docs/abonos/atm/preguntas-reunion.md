# Preguntas para la reunión técnica con la ATM

> Note for the sender (delete before sharing): the twelve questions from the proposal come first, then follow-ups grouped by topic. The blocker each one resolves is in brackets (see [../README.md](../README.md)). In the meeting, ask for written confirmation or the documents behind each answer.

## Preguntas principales

1. ¿Puede una empresa independiente o una startup convertirse en canal de comercialización externo autorizado de la T-mobilitat? ¿Y un proyecto de código abierto con una entidad jurídica detrás? [B1]
2. ¿Puede Vialo acceder a la ccTIU virtual? ¿Con qué figura: canal de venta externo, servicio de movilidad u otra? [B1, B2]
3. ¿Existe un proceso de incorporación técnica (onboarding)? ¿Quién lo gestiona y cuáles son sus pasos y plazos orientativos? [B2]
4. ¿Hay un entorno de pruebas (sandbox o preproducción) con cuentas y soportes de prueba? [B3]
5. ¿Están disponibles las especificaciones de las API y los SDK? ¿En qué formato (OpenAPI, SOAP, TOMP-API)? [B2]
6. ¿Puede la ccTIU ofrecer tanto operaciones de venta como consultas de cuenta y de soportes? [B5]
7. ¿Permite consultar los títulos y soportes que ya tiene una persona, o se limita a nuevas ventas y recargas? [B5]
8. ¿Se puede obtener el resultado de cada transacción de forma programática (consulta de estado, notificaciones o callbacks)? [B6]
9. ¿Qué certificaciones, acuerdos y seguros se requieren? [B8]
10. ¿Cuáles son las comisiones y los costes por transacción? [B8]
11. ¿Puede un agente conversacional de inteligencia artificial ser considerado proveedor de servicios de movilidad? [B9]
12. ¿Está la PIM abierta actualmente a nuevas integraciones externas? [B10]

## Autorización y cuentas [B4]

13. ¿Existe o está prevista una autorización delegada con consentimiento de la persona usuaria (por ejemplo, OAuth 2.0 con inicio de sesión en una página de la ATM)? ¿Qué alcances (scopes) habría?
14. Si no existe, ¿cómo identifica un canal externo el soporte de una persona? ¿Se verifica que el soporte le pertenece?
15. ¿Se pueden revocar los permisos desde el área privada de la T-mobilitat?
16. ¿Cómo se tratan las personas a cargo (menores, dependientes)? ¿Puede un canal actuar sobre ellas con el consentimiento de la persona responsable?

## Operaciones [B5]

17. ¿Qué Operativas Dinámicas están disponibles para un canal externo: consulta, carga, recarga, cambio de título, devolución, bloqueo, duplicado?
18. Para tarjetas físicas, ¿cómo funciona la carga pendiente? ¿Se puede consultar si el título ya se ha escrito en la tarjeta?
19. ¿Se pueden vender títulos bonificados? ¿Cómo se comprueba el perfil?
20. ¿Hay límites por operación o por persona?

## Transacciones y pagos [B6, B7]

21. ¿Cada operación tiene un identificador de transacción? ¿Admite claves de idempotencia del canal?
22. ¿Qué estados devuelve el sistema y cuáles son definitivos?
23. ¿Cómo se gestiona el pago: página de pago de la ATM, pasarela propia del canal o liquidación posterior? ¿Quién es el comercio ante la persona usuaria?
24. ¿Cómo se gestionan las devoluciones y las incidencias de pago iniciadas desde un canal?
25. ¿Qué hay que hacer si una operación queda en estado desconocido (por ejemplo, tras un tiempo de espera agotado)?

## Seguridad, datos y homologación [B8]

26. ¿Qué nivel del Esquema Nacional de Seguridad se exige?
27. ¿Qué papel tendría el canal en protección de datos: encargado del tratamiento o responsable independiente? ¿Hay un modelo de contrato?
28. ¿En qué consiste la homologación para un canal (pruebas, entornos, documentación)?
29. ¿Se exige auditoría o prueba de penetración? ¿Qué seguros (responsabilidad civil profesional, ciberriesgo) y con qué coberturas?
30. ¿Qué requisitos de marca e identificación hay (uso del nombre T-mobilitat, avisos obligatorios)?

## Comercial y calendario [B8, B10]

31. ¿Existe un modelo de comisión para canales externos? ¿Es el previsto para los proveedores de la PIM?
32. ¿Cuál es el calendario previsto de la PIM y de la apertura a proveedores externos?
33. ¿Hay un programa piloto o de innovación en el que Vialo pudiera participar?
34. ¿Hay alguna otra vía que la ATM prefiera: integrarse a través de un canal existente (un operador o un integrador) en lugar de como canal nuevo?
35. ¿Cuál sería la persona o unidad de contacto para continuar?
