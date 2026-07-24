$ErrorActionPreference = "Stop"
Write-Host "Instalando dependencias del Worker gratuito..."
npm.cmd install
Write-Host "Autorizando Cloudflare..."
npx.cmd wrangler login
Write-Host "Desplegando Worker y Durable Object sin R2..."
npm.cmd run deploy
Write-Host "Listo. Copia la URL workers.dev y pegala en ../config.js"
