import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'

// Serve only the worker UI in Vite development. No PHP execution or API proxy.
export function presensiPreview(): Plugin {
  const root = new URL('../deploy/rumahweb-presensi/', import.meta.url)
  const assets = new Map<string, [URL, string]>([
    ['/presensi/assets/presensi.css', [new URL('assets/presensi.css', root), 'text/css']],
    ['/presensi/assets/presensi.js', [new URL('assets/presensi.js', root), 'text/javascript']],
    ['/presensi/brand/hollawall-logo.png', [new URL('./src/assets/hollawall-logo.png', import.meta.url), 'image/png']],
    ['/presensi/brand/hojja-logo.png', [new URL('./src/assets/hojja-logo.png', import.meta.url), 'image/png']],
    ['/presensi/brand/texturin-logo.png', [new URL('./src/assets/texturin-logo.png', import.meta.url), 'image/png']],
  ])
  for (const weight of ['Regular', 'SemiBold', 'Bold']) {
    const path = 'fonts/Montserrat-' + weight + '.ttf'
    assets.set('/presensi/' + path, [new URL(path, root), 'font/ttf'])
  }
  return {
    name: 'presensi-local-preview',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const path = request.url?.split('?')[0] ?? ''
        if (!path.startsWith('/presensi/') && path !== '/presensi') return next()
        response.setHeader('Cache-Control', 'no-store')
        if (request.method !== 'GET') { response.writeHead(405).end(); return }
        const asset = assets.get(path)
        if (asset) {
          response.setHeader('Content-Type', asset[1])
          response.end(readFileSync(asset[0]))
          return
        }
        if (!/^\/presensi\/?$/.test(path)) { response.writeHead(404).end(); return }
        const page = readFileSync(fileURLToPath(new URL('presensi/index.php', root)), 'utf8')
        const html = page.slice(page.indexOf('<!doctype html>'))
          .replace('<script src="/presensi/assets/presensi.js" defer></script>', '<script type="module" src="/src/workerPreview.ts"></script>')
          .replace('<body>', '<body><div style="font:600 12px system-ui;text-align:center;padding:5px;background:#163746;color:white">Simulasi lokal · Tidak ada data dikirim</div>')
        response.setHeader('Content-Type', 'text/html; charset=utf-8')
        response.setHeader('Content-Security-Policy', "default-src 'self'; connect-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' blob:; media-src 'self' blob:; form-action 'none'")
        response.end(html)
      })
    },
  }
}
