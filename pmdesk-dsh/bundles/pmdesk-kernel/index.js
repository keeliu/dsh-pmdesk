/**
 * pmdesk kernel host bundle.
 *
 * Owns the deterministic half of the workbench: the SQLite database, the
 * proposal lifecycle and the `/pmdesk/api/*` surface that both the page and the
 * agent tools talk to. No model calls happen here.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const inject = ['webServer']

export const name = 'pmdesk-kernel'

/** Data lives next to the DSH profile so it survives bundle reinstalls. */
function resolveDataDir() {
  return process.env.PMDESK_DATA_DIR || path.join(os.homedir(), '.dsh', 'pmdesk')
}

// 50 MB uploads arrive base64-encoded inside JSON (~4/3 expansion), so the
// host must accept bodies larger than the document limit itself.
function readBody(req, limit = 96 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(Object.assign(new Error('请求体过大'), { statusCode: 413 }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function send(res, status, payload) {
  const text = JSON.stringify(payload)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(text)
}

export function apply(ctx) {
  const dataDir = resolveDataDir()
  fs.mkdirSync(path.join(dataDir, 'files'), { recursive: true })
  process.env.PMDESK_DATA_DIR = dataDir
  if (!process.env.WORKBENCH_DB) process.env.WORKBENCH_DB = path.join(dataDir, 'workbench.db')

  const ready = import('@pmdesk/kernel').then((kernel) => {
    kernel.identity.ensureBootstrap()
    try {
      const seeded = kernel.skills.ensureSeedSkills()
      if (seeded.imported) {
        const pack = seeded.pack ? `${seeded.pack.name}@${seeded.pack.version}` : 'seed'
        const refreshed = seeded.materialize ? seeded.materialize.projects.length : 0
        ctx.logger?.info?.(`pmdesk seed skills synced: ${pack}, ${seeded.count} skills, ${refreshed} projects refreshed`)
      } else if (seeded.error) {
        ctx.logger?.warn?.(`pmdesk seed skills failed: ${seeded.error}`)
      }
    } catch (error) {
      ctx.logger?.warn?.(`pmdesk seed skills failed: ${error.message}`)
    }
    ctx.logger?.info?.(`pmdesk kernel ready at ${dataDir}`)
    return kernel
  })

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'prefix',
      path: '/pmdesk/api',
      // Preview pages, document views and exports open in browser windows that
      // carry no session credentials; the host would otherwise reject them as
      // "unauthorized". The kernel keeps enforcing its own role checks on writes.
      auth: 'anonymous',
      handler: async (req, res) => {
        try {
          const kernel = await ready
          const url = new URL(req.url || '/', 'http://localhost')
          const pathname = url.pathname.replace(/^\/pmdesk\/api/, '') || '/'
          const role = req.headers['x-pmdesk-role'] || 'pm'
          let body = {}
          if (req.method && req.method !== 'GET' && req.method !== 'HEAD') {
            const raw = await readBody(req)
            body = raw ? JSON.parse(raw) : {}
          }
          const result = await kernel.api.handleApi({
            method: req.method || 'GET',
            pathname,
            query: Object.fromEntries(url.searchParams.entries()),
            body,
            role,
          })
          if (result.raw) {
            res.statusCode = result.status
            res.setHeader('content-type', result.raw)
            res.setHeader('cache-control', 'no-store')
            for (const [key, value] of Object.entries(result.headers || {})) res.setHeader(key, value)
            res.end(String(result.body ?? ''))
            return
          }
          send(res, result.status, result.body)
        } catch (error) {
          send(res, error.statusCode || 500, { error: error.message || '内部错误' })
        }
      },
    }),
  )
}
