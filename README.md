[Read this page in English](README.en.md)

# Transferencia de archivos entre navegadores

Una página web para pasar un archivo de un equipo a otro con un enlace.

**[Abrir la página](https://svn11x.github.io/transfer_p2p/)**

![La página con el panel para elegir un archivo, generar el enlace de envío y ver el estado.](docs/images/capture-page.es.svg)

## La idea en un minuto

Quieres pasar un video de tu computador a otra persona. Es muy grande para el correo y no quieres dejarlo guardado en un servicio.

Con la página lo haces así:

1. **📂 Elige.** Selecciona el archivo.
2. **🔗 Comparte.** Pulsa **Generar enlace de envío** y manda el enlace.
3. **📥 Recibe.** La otra persona abre el enlace.
4. **⏳ Espera.** Las dos páginas deben seguir abiertas hasta terminar.

## Palabras que vas a encontrar

| Palabra | Qué significa |
| --- | --- |
| Conexión directa | Los dos navegadores se envían los datos entre sí. |
| WebRTC | La función del navegador que permite esa conexión. |
| PeerJS | Una biblioteca que facilita usar WebRTC. |
| Relay | Un intermediario que reenvía los datos al instante. |
| Worker | Un programa pequeño que corre en Cloudflare, un servicio en la nube. |

## Inicio rápido

Para usarlo basta con [abrir la página](https://svn11x.github.io/transfer_p2p/). No instalas nada ni creas cuenta.

Para publicar tu propio Worker necesitas [Git](https://git-scm.com/downloads), [Node.js](https://nodejs.org/), que ejecuta las herramientas, y una cuenta de Cloudflare. En una terminal, la ventana donde se dan órdenes con texto:

```bash
git clone https://github.com/SVN11X/transfer_p2p
cd transfer_p2p/worker
npm install
npx wrangler login
npm run deploy
```

Al terminar aparece la dirección de tu Worker. Cópiala en `config.js`. La [guía de despliegue](GUIA_DESPLIEGUE.md) explica cada paso y cómo publicar la página.

## Un paso más: qué pasa por dentro

![Primero se intenta una conexión directa con PeerJS, luego otra con WebRTC nativo y al final un relay de Cloudflare.](docs/images/how-it-works.es.svg)

La página prueba tres caminos en orden: conexión directa con PeerJS, conexión directa con WebRTC y, si ambas fallan, un relay en Cloudflare. El Worker coordina la sesión y el enlace dura 4 horas. Cloudflare no guarda el archivo, pero sí su nombre y tamaño mientras coordina.

Cualquiera que tenga el enlace puede recibir el archivo. Por el relay los datos no van cifrados de extremo a extremo, así que el intermediario podría leerlos. No envíes nada confidencial.

## Para profundizar

| Si quieres | Lee |
| --- | --- |
| Publicar tu copia y resolver fallas | [Guía de despliegue](GUIA_DESPLIEGUE.md) |
| Ver los tiempos y reintentos | [config.js](config.js) |
| Leer el código del Worker | [worker/src/index.js](worker/src/index.js) |

## Contribuir

Puedes abrir un issue, que es un aviso o una pregunta en GitHub, o proponer un cambio.

## Licencia

Todavía no se ha elegido una licencia. Mientras tanto, los derechos son del autor.
