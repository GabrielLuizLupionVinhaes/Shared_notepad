// Deixa o APK disponível no Wi-Fi de casa para instalar nos celulares.
//
//   npm run compartilhar-apk
//
// Mostra no computador uma página com o QR code; o celular, no mesmo Wi-Fi,
// aponta a câmera, abre a página e toca em "Baixar". Ctrl + C encerra.
// Só serve a página e o APK mais novo (nada mais desta pasta).
import { createReadStream, readdirSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { exec } from 'node:child_process'
import QRCode from 'qrcode'

const PORT = Number(process.env.APK_PORT || 8765)
const root = fileURLToPath(new URL('..', import.meta.url))
const outputs = process.env.APK_DIR || join(root, 'src-tauri', 'gen', 'android', 'app', 'build', 'outputs', 'apk')

function newestApk(dir) {
  let best = null
  const walk = (d) => {
    for (const name of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, name.name)
      if (name.isDirectory()) walk(p)
      else if (name.name.endsWith('.apk') && !name.name.includes('unsigned')) {
        const st = statSync(p)
        if (!best || st.mtimeMs > best.mtimeMs) best = { path: p, size: st.size, mtimeMs: st.mtimeMs }
      }
    }
  }
  try {
    walk(dir)
  } catch {
    return null
  }
  return best
}

function lanAddress() {
  const all = Object.values(networkInterfaces())
    .flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.'))
  const home = all.find((a) => /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address))
  return (home ?? all[0])?.address ?? null
}

const apk = newestApk(outputs)
if (!apk) {
  console.error(`Não achei nenhum APK assinado em ${outputs}. Gere antes: npm run tauri android build -- --apk --target aarch64`)
  process.exit(1)
}
const ip = lanAddress()
if (!ip) {
  console.error('Este computador não parece estar numa rede (Wi-Fi ou cabo).')
  process.exit(1)
}
const pageUrl = `http://${ip}:${PORT}/`
const mb = (apk.size / 1048576).toFixed(0)
const qrSvg = await QRCode.toString(pageUrl, { type: 'svg', margin: 1, width: 300 })

const style = `
  body { font-family: system-ui, sans-serif; margin: 0; background: #f6f4ef; color: #1f1c17; }
  main { max-width: 460px; margin: 0 auto; padding: 32px 22px 48px; }
  h1 { font-size: 26px; margin: 0 0 6px; }
  p, li { font-size: 17px; line-height: 1.5; }
  .btn { display: block; text-align: center; background: #c4572b; color: #fff; text-decoration: none;
         font-size: 19px; font-weight: 600; padding: 16px; border-radius: 12px; margin: 22px 0; }
  ol { padding-left: 22px; }
  .qr { background: #fff; padding: 14px; border-radius: 14px; width: 300px; margin: 18px auto; }
  code { font-size: 18px; word-break: break-all; }
  .muted { color: #6b645a; font-size: 15px; }
`

const phonePage = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Instalar o Nosso Bloco</title><style>${style}</style></head>
<body><main>
  <h1>Instalar o Nosso Bloco</h1>
  <p class="muted">Para celular Android.</p>
  <a class="btn" href="/nosso-bloco.apk">Baixar o app (${mb} MB)</a>
  <ol>
    <li>Toque em <strong>Baixar o app</strong> e espere terminar.</li>
    <li>Abra o arquivo <strong>nosso-bloco.apk</strong> (pela notificação ou em Downloads).</li>
    <li>Se o Android pedir, permita <strong>instalar apps desconhecidos</strong> para o navegador e volte.</li>
    <li>Se o Play Protect avisar que não conhece o app, toque em <strong>Instalar mesmo assim</strong>
        (às vezes fica em <em>Mais detalhes</em>).</li>
    <li>Abra o Nosso Bloco e toque em <strong>Ler QR code</strong> quando o computador mostrar o convite.</li>
  </ol>
</main></body></html>`

const pcPage = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><title>Nosso Bloco: instalar no celular</title><style>${style}</style></head>
<body><main style="text-align:center">
  <h1>Instalar no celular</h1>
  <p>No celular, conectado a este mesmo Wi-Fi, aponte a câmera para o código:</p>
  <div class="qr">${qrSvg}</div>
  <p>ou digite no navegador do celular:</p>
  <p><code>${pageUrl}</code></p>
  <p class="muted">Deixe esta janela aberta até os celulares terminarem de baixar.</p>
</main></body></html>`

const server = createServer((req, res) => {
  const path = (req.url || '/').split('?')[0]
  const who = `${req.socket.remoteAddress} ${req.headers['user-agent'] ?? ''}`.slice(0, 160)
  if (path === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(phonePage)
  } else if (path === '/qr') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(pcPage)
  } else if (path === '/nosso-bloco.apk') {
    console.log(`baixando: ${who}`)
    res.writeHead(200, {
      'Content-Type': 'application/vnd.android.package-archive',
      'Content-Disposition': 'attachment; filename="nosso-bloco.apk"',
      'Content-Length': apk.size,
      'Cache-Control': 'no-store',
    })
    const stream = createReadStream(apk.path)
    stream.pipe(res)
    res.on('finish', () => console.log(`baixou inteiro: ${who}`))
  } else {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Não encontrado.')
  }
})

server.listen(PORT, '0.0.0.0', () => {
  console.log(`APK: ${apk.path} (${mb} MB)`)
  console.log(`Link para o celular: ${pageUrl}`)
  console.log(`QR code no computador: http://localhost:${PORT}/qr`)
  if (process.env.APK_NO_OPEN !== '1') exec(`start "" "http://localhost:${PORT}/qr"`)
})
