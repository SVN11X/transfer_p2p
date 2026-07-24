# Guía de despliegue desde cero

Esta versión no utiliza almacenamiento de archivos en Cloudflare. No necesitas activar R2 ni presionar botones de suscripción de almacenamiento.

## Parte 1: crear o usar una cuenta gratuita de Cloudflare

1. Entra al panel de Cloudflare y crea una cuenta.
2. Mantén la cuenta en **Workers Free**.
3. No actives una suscripción de Object Storage.
4. No necesitas comprar un dominio; Cloudflare entregará una dirección terminada en `workers.dev`.

## Parte 2: preparar el Worker en Windows

### 1. Comprobar Node.js

Abre PowerShell y ejecuta:

```powershell
node --version
npm.cmd --version
```

### 2. Abrir PowerShell en la carpeta `worker`

Descomprime el repositorio. Entra a la carpeta:

```text
transfer_p2p-gratis\worker
```

Haz clic en la barra de dirección del Explorador, escribe `powershell` y presiona Enter.

### 3. Instalar Wrangler

```powershell
npm.cmd install
```

### 4. Iniciar sesión en Cloudflare

```powershell
npx.cmd wrangler login
```

Edge se abrirá. Presiona **Allow** o **Permitir** y vuelve a PowerShell.

Comprueba la cuenta:

```powershell
npx.cmd wrangler whoami
```

### 5. Desplegar

```powershell
npm.cmd run deploy
```

La primera vez, Cloudflare puede pedirte crear un subdominio `workers.dev`. Elige un nombre disponible.

Al terminar aparecerá una URL parecida a:

```text
https://transferencia-gratuita-api.nombre-elegido.workers.dev
```

Copia esa URL.

También puedes ejecutar todo el proceso con:

```powershell
.\deploy.ps1
```

## Parte 3: comprobar la API

Abre en Edge:

```text
https://TU-URL.workers.dev/api/health
```

Debe responder algo parecido a:

```json
{
  "ok": true,
  "service": "transferencia-gratuita-api",
  "relay": true,
  "storage": false
}
```

## Parte 4: conectar la página con el Worker

Regresa a la carpeta principal y abre `config.js`.

Cambia:

```js
workerUrl: 'https://REEMPLAZAR-POR-TU-WORKER.workers.dev'
```

por la URL real:

```js
workerUrl: 'https://transferencia-gratuita-api.nombre-elegido.workers.dev'
```

No agregues `/` al final.

## Parte 5: publicar en GitHub Pages

1. Sube el contenido de la carpeta principal a tu repositorio.
2. No subas `worker/node_modules`.
3. En GitHub entra en **Settings → Pages**.
4. En **Build and deployment**, selecciona **Deploy from a branch**.
5. Selecciona la rama `main` y la carpeta `/ (root)`.
6. Guarda y espera la publicación.
7. Abre la página en Edge y presiona `Ctrl + F5`.

La insignia superior debe mostrar:

```text
API gratuita conectada
```

## Parte 6: realizar una prueba

1. Abre la página publicada en un computador y selecciona un archivo pequeño.
2. Presiona **Generar enlace de envío**.
3. Copia el enlace.
4. Abre el enlace en otro navegador, otra ventana o un teléfono.
5. Mantén ambas páginas abiertas.
6. Observa la secuencia:

```text
PeerJS
  ↓ si falla después de reintentar
WebRTC nativo
  ↓ si falla después de reintentar
Relay WebSocket
```

## Restringir el acceso a tu GitHub Pages

Cuando todo funcione, abre `worker/wrangler.jsonc` y cambia:

```json
"ALLOWED_ORIGIN": "*"
```

por el origen de tu página:

```json
"ALLOWED_ORIGIN": "https://TU-USUARIO.github.io"
```

No incluyas la ruta del repositorio. Después vuelve a desplegar:

```powershell
npm.cmd run deploy
```

## Cambiar la duración del enlace

En `worker/wrangler.jsonc` encontrarás:

```json
"SESSION_TTL_HOURS": "4"
```

Puedes cambiarlo por otro número entre 1 y 168 y volver a desplegar. Esto solo conserva la sesión de coordinación; el archivo nunca queda guardado para descargarlo más tarde.

## Diagnóstico

### `API no configurada`

Revisa `workerUrl` en `config.js` y abre manualmente `/api/health`.

### PeerJS muestra pérdida de señalización

Espera: la página debe mostrar el error, reintentar y avanzar a WebRTC nativo.

### WebRTC nativo falla

Puede ocurrir en redes con NAT o firewall restrictivo. La página debe avanzar al Relay WebSocket.

### Relay WebSocket falla

Prueba:

- una ventana InPrivate;
- desactivar temporalmente VPN o extensiones de bloqueo;
- una red diferente o datos móviles;
- revisar registros con:

```powershell
npm.cmd run tail
```

### Error de cuota o código 1027

Se alcanzó un límite del plan Workers Free. Cloudflare puede rechazar nuevas solicitudes hasta que la cuota diaria se restablezca. El proyecto no cambia automáticamente a un plan pagado.

### Se ve una versión antigua

En Edge presiona:

```text
Ctrl + F5
```

O abre una ventana InPrivate con `Ctrl + Shift + N`.
