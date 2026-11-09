/**
 * W0 spikes for the pmdesk refactor.
 *
 * S1 - Host runtime facts:
 *   1. Which Node version runs the Host process?
 *   2. Is `node:sqlite` (DatabaseSync) available and usable there?
 *   3. Which storage backends are mounted, and can a KV unit be opened?
 *
 * S2 - Service reachability from a plugin bundle (which seams a plugin may use).
 *   Recorded finding: `actionCards` and `workflowEngine` are NOT reachable in
 *   this profile, so the pmdesk proposal gate cannot ride on native cards.
 *
 * S4 - Can a plugin create an agent on a caller-chosen session id?
 *   Uses `agentLoop.createAgent(ctx, { sessionId, meta })`, reports the live
 *   session store before/after, then disposes the handle again.
 *
 * Results are served as JSON on GET /pmdesk-spike/env, /pmdesk-spike/cards and
 * GET /pmdesk-spike/session.
 */

const ROUTE = '/pmdesk-spike/env'
const CARDS_ROUTE = '/pmdesk-spike/cards'
const SESSION_ROUTE = '/pmdesk-spike/session'
const TOOL_ROUTE = '/pmdesk-spike/tool'

export const inject = ['webServer', 'agentLoop', 'sessions', 'tools']

function messageOf(error) {
  if (error instanceof Error) return `${error.name}: ${error.message}`
  return String(error)
}

function pickEnv() {
  const env = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith('DSH_') || typeof value !== 'string') continue
    env[key] = value.length > 240 ? `${value.slice(0, 240)} ...` : value
  }
  return env
}

async function probeSqlite() {
  const started = Date.now()
  try {
    const sqlite = await import('node:sqlite')
    const DatabaseSync = sqlite.DatabaseSync
    if (typeof DatabaseSync !== 'function') {
      return { ok: false, error: 'node:sqlite loaded but DatabaseSync is not a constructor', exports: Object.keys(sqlite) }
    }
    const db = new DatabaseSync(':memory:')
    db.exec('CREATE TABLE probe (id TEXT PRIMARY KEY, value TEXT NOT NULL)')
    db.prepare('INSERT INTO probe (id, value) VALUES (?, ?)').run('a', 'hello')
    const row = db.prepare('SELECT value FROM probe WHERE id = ?').get('a')
    db.exec('PRAGMA journal_mode = WAL')
    db.close()
    return { ok: true, exports: Object.keys(sqlite), roundTrip: row?.value ?? null, ms: Date.now() - started }
  } catch (error) {
    return { ok: false, error: messageOf(error), ms: Date.now() - started }
  }
}

async function probeStorage(ctx) {
  const started = Date.now()
  try {
    const hub = ctx.get('storage')
    if (hub === undefined) return { ok: false, error: 'storage service is not mounted' }
    const names = hub.backend.names()
    const backends = names.map((name) => {
      try {
        const backend = hub.backend.get(name)
        return { name, hasKv: Boolean(backend?.kv) }
      } catch (error) {
        return { name, error: messageOf(error) }
      }
    })
    const withKv = backends.find((entry) => entry.hasKv)
    let kv = null
    if (withKv !== undefined) {
      const unit = await hub.backend.get(withKv.name).kv.open({
        name: 'pmdesk_spike',
        version: 1,
        tables: ['probe'],
        hasGlobal: true,
      })
      await unit.setGlobal({ ranAt: new Date().toISOString(), answer: 42 })
      const loaded = await unit.loadAll()
      await unit.close()
      kv = { ok: true, backend: withKv.name, loaded }
    }
    return { ok: true, backends, kv, ms: Date.now() - started }
  } catch (error) {
    return { ok: false, error: messageOf(error), ms: Date.now() - started }
  }
}

const PROBE_SERVICES = [
  'actionCards',
  'sessions',
  'agentLoop',
  'agents',
  'skills',
  'tools',
  'systemPrompt',
  'storage',
  'sessionQuery',
  'tokenMeter',
  'subagents',
  'commands',
  'clientModules',
  'settings',
  'credentials',
  'userQuestions',
  'approval',
  'spillStore',
  'workflowEngine',
  'agentPresets',
]

const PROBE_ACTIONS = ['update_clarification', 'confirm_requirement', 'generate_analysis', 'advance_status']

function defineProbeTool() {
  return {
    name: 'pmdesk_probe_action',
    description:
      'W0 spike only. Record one pmdesk proposal verb against the bound requirement. Not a real pmdesk capability.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: PROBE_ACTIONS, description: 'pmdesk closed action verb.' },
        rationale: { type: 'string', description: 'Why this proposal is raised.' },
      },
      required: ['action'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          proposalId: { type: 'string' },
          action: { type: 'string' },
          status: { type: 'string' },
          diff: { type: 'string' },
        },
        required: ['proposalId', 'action', 'status'],
      },
      render(_args, value) {
        const result = value ?? {}
        return [{ type: 'text', text: `proposal ${result.proposalId} (${result.action}) status=${result.status}` }]
      },
    },
    execute(args) {
      const action = String(args?.action ?? '')
      const proposalId = `PROP-SPIKE-${Date.now().toString(36)}-${action.slice(0, 4)}`
      return { proposalId, action, status: 'pending', diff: `spike diff for ${action}` }
    },
  }
}

export function apply(ctx) {
  ctx.effect(() => ctx.tools.register(defineProbeTool()))
  let cached
  const services = {}

  for (const name of PROBE_SERVICES) {
    services[name] = false
    try {
      ctx.inject([name], () => {
        services[name] = true
      })
    } catch {
      services[name] = 'threw'
    }
  }

  async function collect() {
    if (cached !== undefined) return cached
    const sqlite = await probeSqlite()
    const storage = await probeStorage(ctx)
    cached = {
      probe: 'pmdesk-w0-s1',
      at: new Date().toISOString(),
      runtime: {
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        cwd: process.cwd(),
        execPath: process.execPath,
        env: pickEnv(),
      },
      nodeSqlite: sqlite,
      storage,
      services,
    }
    return cached
  }

  function respond(res, status, body) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(body, null, 2))
  }

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: ROUTE,
      handler: async (req, res) => {
        try {
          respond(res, 200, await collect())
        } catch (error) {
          respond(res, 500, { probe: 'pmdesk-w0-s1', error: messageOf(error) })
        }
      },
    }),
  )

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: CARDS_ROUTE,
      handler: async (req, res) => {
        respond(res, 200, { probe: 'pmdesk-w0-s2', services, at: new Date().toISOString() })
      },
    }),
  )

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: SESSION_ROUTE,
      handler: async (req, res) => {
        const report = { probe: 'pmdesk-w0-s4', at: new Date().toISOString() }
        try {
          report.available = {
            agentLoop: typeof ctx.get('agentLoop')?.createAgent === 'function',
            sessions: typeof ctx.get('sessions')?.list === 'function',
          }
          const before = typeof ctx.get('sessions')?.list === 'function' ? ctx.sessions.list().map((s) => s.id) : []
          report.liveBefore = before
          const sessionId = `pmdesk-spike-${Date.now()}`
          const handle = await ctx.agentLoop.createAgent(ctx, {
            sessionId,
            meta: { cwd: process.cwd() },
          })
          report.created = { sessionId, agentId: handle.agent.id, sameId: handle.agent.id === sessionId }
          report.liveDuring = ctx.sessions.list().map((s) => s.id)
          await handle.dispose()
          report.disposed = true
          report.liveAfter = ctx.sessions.list().map((s) => s.id)
        } catch (error) {
          report.error = messageOf(error)
          report.stack = error instanceof Error ? (error.stack ?? '').split('\n').slice(0, 6) : undefined
        }
        respond(res, 200, report)
      },
    }),
  )

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: TOOL_ROUTE,
      handler: async (req, res) => {
        const report = { probe: 'pmdesk-w0-s2-tool', at: new Date().toISOString() }
        try {
          const schemas = ctx.tools.schemas()
          report.totalVisibleTools = schemas.length
          report.visiblePmdeskTools = schemas
            .filter((schema) => schema.name.startsWith('pmdesk'))
            .map((schema) => ({ name: schema.name, required: schema.parameters?.required ?? [] }))
          const batch = await ctx.tools.execute({
            calls: [
              {
                type: 'tool-call',
                id: `call_${Date.now()}_spike`,
                name: 'pmdesk_probe_action',
                arguments: JSON.stringify({ action: 'confirm_requirement', rationale: 'w0 spike' }),
              },
            ],
            signal: new AbortController().signal,
          })
          report.batch = batch
        } catch (error) {
          report.error = messageOf(error)
        }
        respond(res, 200, report)
      },
    }),
  )
}
