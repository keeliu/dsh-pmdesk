/**
 * Routes added by the project / requirement model change. Kept in one module so
 * `api.mjs` only needs a single fall-through call before its 404.
 */
import { get, all } from '../db.mjs'
import { recordAudit } from '../core.mjs'
import { readProfile, saveProfile } from './profile.mjs'
import { listStakeholders, registerStakeholder, confirmStakeholder } from './stakeholders.mjs'
import { listStatusDefinitions, createStatusDefinition, toggleStatusDefinition } from './status-definitions.mjs'
import { getSettings, setSettings, SETTINGS_SECTIONS } from './settings.mjs'
import {
  setLevel, saveEpicFields, saveSubmitInfo, saveRoles, decomposeEpic,
  listFunctions, addFunction, linkFunctionDoc, listFunctionDocs, requirementV2View,
} from './requirements-v2.mjs'
import { saveIterationMeta, iterationDetailV2, analyzeIteration, assertReleasable } from './iterations-v2.mjs'
import { generateIterationSpec, publishIterationSpec, markIterationSpecsStale, iterationSpecContent } from './iteration-spec.mjs'
import { exportIterationSpec, materializeSpec, EXPORT_FORMATS } from './spec-export.mjs'
import { downloadOutput } from './outputs.mjs'
import { bindSession, sessionIdOf } from '../repo.mjs'
import { logEvent } from '../db.mjs'

function ok(status, body) {
  return { status, body }
}

function fail(status, message, code, details) {
  return { status, body: { error: message, code, details: details || undefined } }
}

function requirementOf(id) {
  return get('SELECT * FROM requirements WHERE id = ?', id)
}

export async function handleV2({ method = 'GET', parts = [], query = {}, body = {}, actor, role }) {
  if (!parts.length) return null

  // --- project profile -------------------------------------------------
  if (parts[0] === 'projects' && parts[2] === 'profile-doc' && parts.length === 3) {
    const project = get('SELECT id FROM projects WHERE id = ?', parts[1])
    if (!project) return fail(404, '项目不存在', 'PROJECT_NOT_FOUND')
    if (method === 'GET') return ok(200, { profile: readProfile(parts[1]) })
    if (method === 'PUT' || method === 'POST') {
      if (role !== 'admin' && role !== 'pm') return fail(403, '无权修改项目画像', 'FORBIDDEN')
      return ok(200, { profile: saveProfile(parts[1], body, actor) })
    }
    return null
  }

  // --- stakeholders ----------------------------------------------------
  if (parts[0] === 'projects' && parts[2] === 'stakeholders') {
    const project = get('SELECT id FROM projects WHERE id = ?', parts[1])
    if (!project) return fail(404, '项目不存在', 'PROJECT_NOT_FOUND')
    if (parts.length === 3 && method === 'GET') return ok(200, { stakeholders: listStakeholders(parts[1]) })
    if (parts.length === 3 && method === 'POST') {
      const result = registerStakeholder(parts[1], body, { actorId: actor?.id, source: body.source || 'manual' })
      return ok(result.created ? 201 : 200, result)
    }
    if (parts.length === 5 && parts[4] === 'confirm' && method === 'POST') {
      return ok(200, { stakeholder: confirmStakeholder(parts[1], parts[3], { actorId: actor?.id }) })
    }
    return null
  }

  // --- status definitions ---------------------------------------------
  if (parts[0] === 'projects' && parts[2] === 'status-definitions') {
    if (parts.length === 3 && method === 'GET') return ok(200, { statuses: listStatusDefinitions(parts[1]) })
    if (parts.length === 3 && method === 'POST') {
      if (role !== 'admin' && role !== 'pm') return fail(403, '无权维护状态字典', 'FORBIDDEN')
      return ok(201, { status: createStatusDefinition(parts[1], body, actor) })
    }
    if (parts.length === 5 && ['enable', 'disable', 'delete'].includes(parts[4]) && method === 'POST') {
      if (role !== 'admin' && role !== 'pm') return fail(403, '无权维护状态字典', 'FORBIDDEN')
      return ok(200, { status: toggleStatusDefinition(parts[1], parts[3], parts[4], actor) })
    }
    return null
  }

  // --- requirement v2 ---------------------------------------------------
  if (parts[0] === 'requirements' && parts.length >= 3) {
    const req = requirementOf(parts[1])
    if (!req) return fail(404, '需求不存在', 'REQUIREMENT_NOT_FOUND')
    const action = parts[2]
    if (method === 'POST' && action === 'level') {
      return ok(200, { requirement: requirementV2View(setLevel(req, body.level)) })
    }
    if (method === 'POST' && action === 'epic') {
      return ok(200, { epic: saveEpicFields(req, body) })
    }
    if (method === 'POST' && action === 'decompose') {
      const created = decomposeEpic(req, body.items || body.titles || [], actor)
      return ok(201, { created })
    }
    if (method === 'POST' && action === 'submit-info') {
      return ok(200, { submit: saveSubmitInfo(req, body, actor) })
    }
    if (method === 'POST' && action === 'roles') {
      return ok(200, { roles: saveRoles(req, body.roles || body, actor) })
    }
    if (action === 'functions') {
      if (method === 'GET') return ok(200, { functions: listFunctions(req.id) })
      if (method === 'POST') return ok(201, { function: addFunction(req, body, actor) })
    }
    if (action === 'function-docs') {
      if (method === 'GET') return ok(200, { docs: listFunctionDocs(req.id) })
      if (method === 'POST') return ok(201, { doc: linkFunctionDoc(req, body) })
    }
    if (method === 'GET' && action === 'session') {
      const row = get('SELECT session_id, mode, model_override FROM requirement_sessions WHERE requirement_id = ?', req.id)
      if (!row) return ok(200, { sessionId: null, mode: null, modelOverride: null })
      let modelOverride = null
      try { modelOverride = row.model_override ? JSON.parse(row.model_override) : null } catch { modelOverride = null }
      return ok(200, { sessionId: row.session_id, mode: row.mode, modelOverride })
    }
    if (method === 'POST' && action === 'session') {
      const mode = body.mode === 'existing' ? 'existing' : 'new'
      const sessionId = mode === 'existing' ? String(body.sessionId || '').trim() : `pmdesk-${req.id}`
      if (!sessionId) return fail(400, '复用会话时必须提供 sessionId', 'SESSION_ID_REQUIRED')
      if (mode === 'existing') {
        const occupied = get('SELECT requirement_id FROM requirement_sessions WHERE session_id = ?', sessionId)
        if (occupied && occupied.requirement_id !== req.id) {
          return fail(409, '该会话已绑定其它需求', 'SESSION_ALREADY_BOUND', { requirementId: occupied.requirement_id })
        }
      }
      const current = sessionIdOf(req.id)
      if (current && current !== sessionId) {
        return fail(409, '该需求已绑定其它会话，需先解绑', 'SESSION_BINDING_LOCKED', { sessionId: current })
      }
      const bound = bindSession(req.id, sessionId, actor?.id || null)
      const model = body.model || null
      if (model) {
        const json = typeof model === 'string' ? { provider: model } : model
        const { run } = await import('../db.mjs')
        run('UPDATE requirement_sessions SET mode = ?, model_override = ? WHERE requirement_id = ?',
          mode, JSON.stringify(json), req.id)
      } else {
        const { run } = await import('../db.mjs')
        run('UPDATE requirement_sessions SET mode = ? WHERE requirement_id = ?', mode, req.id)
      }
      logEvent({
        projectId: req.project_id, requirementId: req.id, type: 'session-bind',
        message: `绑定会话 ${sessionId}（${mode}）`, payload: { sessionId, mode, model }, actorId: actor?.id || null,
      })
      if (actor) recordAudit({ projectId: req.project_id, user: actor }, 'requirement.session.bind', 'requirement', req.id, null, { sessionId, mode })
      return ok(200, { sessionId: bound.session_id, mode, model: model || null })
    }
    return null
  }

  // --- iteration v2 -----------------------------------------------------
  if (parts[0] === 'iterations' && parts.length >= 2) {
    const iterationId = parts[1]
    if (parts[2] === 'meta' && method === 'POST') return ok(200, { iteration: saveIterationMeta(iterationId, body, actor) })
    if (parts[2] === 'analysis' && method === 'GET') return ok(200, { analysis: analyzeIteration(iterationId) })
    if (parts[2] === 'analyze' && method === 'POST') {
      return ok(200, {
        analysis: analyzeIteration(iterationId),
        modelNarrative: null,
        note: '模型研判由 agent 通过 pmdesk_propose_action 生成提案，内核只做确定性统计',
      })
    }
    if (parts[2] === 'detail-v2' && method === 'GET') return ok(200, { iteration: iterationDetailV2(iterationId) })
    if (parts[2] === 'specs' && parts.length === 3 && method === 'GET') {
      return ok(200, { specs: iterationDetailV2(iterationId).specs || [] })
    }
    if (parts[2] === 'specs' && parts.length === 3 && method === 'POST') {
      try {
        return ok(201, { spec: generateIterationSpec(iterationId, actor) })
      } catch (error) {
        return fail(error.statusCode || 400, error.message, error.code, error.details)
      }
    }
    if (parts[2] === 'specs' && parts[3] && parts[4] === 'publish' && method === 'POST') {
      try {
        return ok(200, { spec: publishIterationSpec(parts[3], actor) })
      } catch (error) {
        return fail(error.statusCode || 400, error.message, error.code, error.details)
      }
    }
    if (parts[2] === 'specs' && parts[3] && parts[4] === 'content' && method === 'GET') {
      try {
        return ok(200, { spec: iterationSpecContent(parts[3]) })
      } catch (error) {
        return fail(error.statusCode || 404, error.message, error.code)
      }
    }
    if (parts[2] === 'specs' && parts[3] && parts[4] === 'stale' && method === 'POST') {
      return ok(200, { specs: markIterationSpecsStale(iterationId, body && body.reason) })
    }
    if (parts[2] === 'specs' && parts[3] && parts[4] === 'materialize' && method === 'POST') {
      const written = await materializeSpec(parts[3], (body && body.format) || 'html')
      return ok(201, { file: written })
    }
    if (parts[2] === 'specs' && parts[3] && parts[4] === 'export' && method === 'GET') {
      try {
        const file = await exportIterationSpec(parts[3], (query && query.format) || 'html')
        const name = encodeURIComponent(file.fileName)
        return ok(200, {
          raw: file.contentType,
          headers: {
            'content-disposition': `attachment; filename*=UTF-8''${name}`,
            'cache-control': 'no-store',
          },
          body: file.body,
        })
      } catch (error) {
        return fail(error.statusCode || 500, error.message, error.code)
      }
    }
    if (parts[2] === 'release-check' && method === 'GET') {
      try {
        return ok(200, { releasable: true, ...assertReleasable(iterationId) })
      } catch (error) {
        return fail(error.statusCode || 409, error.message, error.code, error.details)
      }
    }
    return null
  }

  // --- artifacts --------------------------------------------------------
  if (parts[0] === 'outputs' && parts[2] === 'download' && method === 'GET' && parts.length === 3) {
    const file = downloadOutput(parts[1])
    if (!file) return fail(404, '产物文件不存在', 'OUTPUT_MISSING')
    const name = encodeURIComponent(file.row.label || file.row.rel_path.split('/').pop() || 'artifact')
    return ok(200, {
      raw: file.row.rel_path.endsWith('.json') ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
      headers: {
        'content-disposition': `attachment; filename*=UTF-8''${name}`,
        'cache-control': 'no-store',
      },
      body: file.body,
    })
  }

  // --- settings ---------------------------------------------------------
  if (parts[0] === 'settings') {
    const scope = parts[1] && parts[1] !== 'global' ? `project:${parts[1]}` : 'global'
    if (method === 'GET' && parts[2] === 'sections' && parts[3]) {
      const section = SETTINGS_SECTIONS.find((item) => item.id === parts[3])
      if (!section) return fail(400, `未知的设置分区：${parts[3]}`, 'SETTINGS_SECTION_UNKNOWN')
      const settings = getSettings(scope)
      const values = {}
      for (const [key, value] of Object.entries(settings.values || {})) {
        if (key.startsWith(`${section.id}.`)) values[key] = value
      }
      return ok(200, { section, values })
    }
    if (method === 'GET') return ok(200, { settings: { ...getSettings(scope), sections: SETTINGS_SECTIONS } })
    if ((method === 'PUT' || method === 'POST') && parts.length === 2) {
      const result = setSettings(scope, body.values || body, actor, role, { confirm: body.confirm })
      return ok(200, { settings: result })
    }
    return null
  }

  return null
}
