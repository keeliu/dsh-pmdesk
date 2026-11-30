/**
 * Local development server for the kernel.
 *
 * The host bundle only adapts Node's `IncomingMessage` to `handleApi`, so this
 * script exposes the same transport while the DSH process is being restarted.
 * It writes to the same data directory the plugin uses.
 *
 *   node scripts/serve.mjs [--port 4311] [--data <dir>]
 */
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

const args = process.argv.slice(2)
function arg(name, fallback) {
  const index = args.indexOf(`--${name}`)
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback
}

const port = Number(arg('port', 4311))
const dataDir = arg('data', process.env.PMDESK_DATA_DIR || path.join(os.homedir(), '.dsh', 'pmdesk'))

process.env.PMDESK_DATA_DIR = dataDir
process.env.WORKBENCH_DB = path.join(dataDir, 'workbench.db')
if (!process.env.APP_SECRET) process.env.APP_SECRET = 'pmdesk-dev-secret'

const { handleApi } = await import('../packages/kernel/src/server/api.mjs')

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost')
  if (!url.pathname.startsWith('/pmdesk/api')) {
    res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: '接口不存在' }))
    return
  }
  let raw = ''
  for await (const chunk of req) {
    raw += chunk
    if (raw.length > 64 * 1024 * 1024) {
      res.writeHead(413, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: '请求体过大' }))
      return
    }
  }
  let body = null
  if (raw) {
    try {
      body = JSON.parse(raw)
    } catch {
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: '请求体不是合法 JSON' }))
      return
    }
  }
  const result = await handleApi({
    method: req.method,
    pathname: url.pathname.slice('/pmdesk/api'.length) || '/',
    query: Object.fromEntries(url.searchParams.entries()),
    body,
    role: req.headers['x-pmdesk-role'] || 'pm',
  })
  if (result.raw) {
    res.writeHead(result.status, {
      'content-type': result.raw,
      'cache-control': 'no-store',
      ...(result.headers || {}),
    })
    res.end(String(result.body ?? ''))
    return
  }
  res.writeHead(result.status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(result.body))
})

server.listen(port, '127.0.0.1', () => {
  console.log(`pmdesk kernel dev server: http://127.0.0.1:${port}/pmdesk/api`)
  console.log(`data dir: ${dataDir}`)
})
