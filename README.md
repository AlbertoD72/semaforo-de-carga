# Semáforo de carga

Aplicación web que adapta el entrenamiento del día según cómo se encuentra una persona con espondilitis.
Lee una rutina de Hevy y guarda una copia adaptada ("Semáforo – hoy") sin modificar la original.

- Preguntas de estado basadas en el cuestionario BASDAI.
- Silueta para marcar las zonas con dolor o hinchazón.
- Historial guardado solo en el navegador.

**Aviso:** es un prototipo. Las reglas de ajuste son provisionales y no sustituyen el consejo médico.
No es una app oficial de Hevy.

## Puesta en marcha

Cloudflare Worker con archivos estáticos (`public/`) y servidor (`src/worker.js`).
Necesita dos secretos, que se configuran en Cloudflare y nunca en el código:
`HEVY_CLIENT_ID` y `HEVY_CLIENT_SECRET`.

Dirección de retorno en Hevy: `https://<tu-dirección>/oauth/callback`
