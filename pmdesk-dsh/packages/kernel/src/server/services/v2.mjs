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
  listApplications, createApplication, applicationDetail, getApplication, patchApplication,
  deleteApplication, registerSource, confirmSource, createBaselineDraft, confirmBaseline, APPLICATION_TYPES,
} from './applications.mjs'
import { listProjectDocs } from './project-docs.mjs'
import {
  setLevel, saveEpicFields, saveSubmitInfo, saveRoles, decomposeEpic, patchRequirement,
  listFunctions, addFunction, linkFunctionDoc, listFunctionDocs, requirementV2View,
} from './requirements-v2.mjs'
import { saveIterationMeta, iterationDetailV2, analyzeIteration, assertReleasable } from './iterations-v2.mjs'
import { generateIterationSpec, publishIterationSpec, markIterationSpecsStale, iterationSpecContent } from './iteration-spec.mjs'
import { exportIterationSpec, materializeSpec, EXPORT_FORMATS } from './spec-export.mjs'
import { downloadOutput } from './outputs.mjs'
import { materializePreview, readPreviewFile } from './preview.mjs'
import { bindSession, rebindSession, sessionIdOf } from '../repo.mjs'
import { sessionIdForRequirement, projectWorkspaceRoot } from './workspace.mjs'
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

function canManageApplications(role) {
  return role === 'admin' || role === 'pm'
}

function failFrom(error) {
  return fail(error.statusCode || 400, error.message, error.code || 'APPLICATION_ERROR', error.details)
}

function applicationProject(id) {
  return getApplication(id).project_id
}

function docsSummary(projectId, applicationId) {
  const listed = listProjectDocs(projectId, { applicationId })
  const summary = {}
  for (const [key, section] of Object.entries(listed.sections)) {
    summary[key] = {
      folder: section.folder,
      exists: section.exists,
      count: section.items.length,
      lastUpdated: section.items[0]?.updatedAt || null,
    }
  }
  return summary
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

  // --- applications -----------------------------------------------------
  if (parts[0] === 'projects' && parts[2] === 'applications') {
    const project = get('SELECT id FROM projects WHERE id = ?', parts[1])
    if (!project) return fail(404, '项目不存在', 'PROJECT_NOT_FOUND')
    if (parts.length === 3 && method === 'GET') {
      const applications = listApplications(parts[1]).map((app) => ({ ...app, docs: docsSummary(parts[1], app.id) }))
      return ok(200, {
        applications,
        global: { id: null, name: '全局', docs: docsSummary(parts[1], null) },
        types: APPLICATION_TYPES,
      })
    }
    if (parts.length === 3 && method === 'POST') {
      if (!canManageApplications(role)) return fail(403, '只有产品经理或管理员可以创建应用', 'FORBIDDEN')
      try { return ok(201, createApplication(parts[1], body, actor)) } catch (error) { return failFrom(error) }
    }
    return null
  }

  if (parts[0] === 'applications' && parts.length >= 2) {
    const id = parts[1]
    if (parts.length === 2 && method === 'GET') {
      try { return ok(200, { ...applicationDetail(id), docs: docsSummary(applicationProject(id), id) }) } catch (error) { return failFrom(error) }
    }
    if (parts.length === 2 && (method === 'PATCH' || method === 'PUT')) {
      if (!canManageApplications(role)) return fail(403, '只有产品经理或管理员可以修改应用', 'FORBIDDEN')
      try { return ok(200, patchApplication(id, body, actor)) } catch (error) { return failFrom(error) }
    }
    if (parts.length === 2 && method === 'DELETE') {
      if (!canManageApplications(role)) return fail(403, '只有产品经理或管理员可以删除应用', 'FORBIDDEN')
      try { return ok(200, deleteApplication(id, actor)) } catch (error) { return failFrom(error) }
    }
    if (parts.length === 3 && parts[2] === 'sources' && method === 'POST') {
      if (!canManageApplications(role)) return fail(403, '只有产品经理或管理员可以登记来源', 'FORBIDDEN')
      try { return ok(201, { source: registerSource(id, body, actor) }) } catch (error) { return failFrom(error) }
    }
    if (parts.length === 5 && parts[2] === 'sources' && parts[4] === 'confirm' && method === 'POST') {
      if (!canManageApplications(role)) return fail(403, '只有产品经理或管理员可以确认来源', 'FORBIDDEN')
      try { return ok(200, { source: confirmSource(id, parts[3], actor) }) } catch (error) { return failFrom(error) }
    }
    if (parts.length === 3 && parts[2] === 'baselines' && method === 'POST') {
      if (!canManageApplications(role)) return fail(403, '只有产品经理或管理员可以生成基线草稿', 'FORBIDDEN')
      try { return ok(201, createBaselineDraft(id, body, actor)) } catch (error) { return failFrom(error) }
    }
    if (parts.length === 5 && parts[2] === 'baselines' && parts[4] === 'confirm' && method === 'POST') {
      if (!canManageApplications(role)) return fail(403, '只有产品经理或管理员可以确认基线', 'FORBIDDEN')
      try { return ok(200, confirmBaseline(id, parts[3], actor)) } catch (error) { return failFrom(error) }
    }
    return null
  }

  // --- requirement v2 ---------------------------------------------------
  if (parts[0] === 'requirements' && parts.length === 2 && method === 'PATCH') {
    const req = requirementOf(parts[1])
    if (!req) return fail(404, '需求不存在', 'REQUIREMENT_NOT_FOUND')
    try {
      return ok(200, { requirement: requirementV2View(patchRequirement(req, body, actor)) })
    } catch (error) {
      return fail(error.statusCode || 400, error.message, error.code, error.details)
    }
  }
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
      try {
        return ok(200, { submit: saveSubmitInfo(req, body, actor) })
      } catch (error) {
        return fail(error.statusCode || 400, error.message, error.code, error.details)
      }
    }
    if (method === 'POST' && action === 'roles') {
      try {
        const payload = Object.assign({}, body.roles || body, { baseUpdatedAt: body.baseUpdatedAt })
        return ok(200, { roles: saveRoles(req, payload, actor) })
      } catch (error) {
        return fail(error.statusCode || 400, error.message, error.code, error.details)
      }
    }
    if (action === 'functions') {
      if (method === 'GET') return ok(200, { functions: listFunctions(req.id) })
      if (method === 'POST') return ok(201, { function: addFunction(req, body, actor) })
    }
    if (action === 'function-docs') {
      if (method === 'GET') return ok(200, { docs: listFunctionDocs(req.id) })
      if (method === 'POST') return ok(201, { doc: linkFunctionDoc(req, body) })
    }
    if (method === 'GET' && action === 'session' && parts.length === 3) {
      const row = get('SELECT session_id, mode, model_override, cwd FROM requirement_sessions WHERE requirement_id = ?', req.id)
      if (!row) return ok(200, { sessionId: null, mode: null, modelOverride: null, cwd: null })
      let modelOverride = null
      try { modelOverride = row.model_override ? JSON.parse(row.model_override) : null } catch { modelOverride = null }
      return ok(200, { sessionId: row.session_id, mode: row.mode, modelOverride, cwd: row.cwd || null })
    }
    if (method === 'POST' && action === 'session' && parts.length === 4 && parts[3] === 'model') {
      const provider = String(body.provider || '').trim()
      const model = String(body.model || '').trim()
      if (!provider || !model) return fail(400, 'provider 与 model 都不能为空', 'MODEL_SELECTION_INVALID')
      const bound = get('SELECT session_id FROM requirement_sessions WHERE requirement_id = ?', req.id)
      if (!bound) return fail(409, '需求尚未绑定会话，先打开工作台', 'SESSION_NOT_BOUND')
      const override = { provider, model }
      if (body.reasoningEffort) override.reasoningEffort = String(body.reasoningEffort)
      const { run } = await import('../db.mjs')
      run('UPDATE requirement_sessions SET model_override = ? WHERE requirement_id = ?', JSON.stringify(override), req.id)
      logEvent({
        projectId: req.project_id, requirementId: req.id, type: 'session-model',
        message: `会话模型切换为 ${provider}/${model}`, payload: { provider, model }, actorId: actor?.id || null,
      })
      if (actor) recordAudit({ projectId: req.project_id, user: actor }, 'requirement.session.model', 'requirement', req.id, null, override)
      return ok(200, { sessionId: bound.session_id, modelOverride: override })
    }
    if (method === 'POST' && action === 'session' && parts.length === 3) {
      const mode = body.mode === 'existing' ? 'existing' : 'new'
      const requested = mode === 'existing'
        ? String(body.sessionId || '').trim()
        : sessionIdForRequirement(req.project_id, req.id)
      if (!requested) return fail(400, '复用会话时必须提供 sessionId', 'SESSION_ID_REQUIRED')
      const current = sessionIdOf(req.id)
      const occupied = get('SELECT requirement_id FROM requirement_sessions WHERE session_id = ?', requested)
      if (occupied && occupied.requirement_id !== req.id) {
        return fail(409, '该会话已绑定其它需求，只能换绑到未绑定任何需求的会话', 'SESSION_ALREADY_BOUND', { requirementId: occupied.requirement_id })
      }
      let rebound = false
      if (!current) {
        bindSession(req.id, requested, actor?.id || null, projectWorkspaceRoot(req.project_id))
      } else if (current === requested) {
        /* already bound to the resolved id: idempotent */
      } else if (mode === 'new') {
        return fail(409, '该需求已绑定其它会话，如需更换请使用「换绑」', 'SESSION_BINDING_LOCKED', { sessionId: current })
      } else {
        rebindSession(req.id, requested, actor?.id || null, projectWorkspaceRoot(req.project_id))
        rebound = true
      }
      const { run } = await import('../db.mjs')
      if (body.model) {
        const json = typeof body.model === 'string' ? { provider: body.model } : body.model
        run('UPDATE requirement_sessions SET mode = ?, model_override = ? WHERE requirement_id = ?',
          mode, JSON.stringify(json), req.id)
      } else {
        run('UPDATE requirement_sessions SET mode = ? WHERE requirement_id = ?', mode, req.id)
      }
      logEvent({
        projectId: req.project_id, requirementId: req.id,
        type: rebound ? 'session-rebind' : 'session-bind',
        message: rebound ? `换绑会话 ${current} → ${requested}` : `绑定会话 ${requested}（${mode}）`,
        payload: { sessionId: requested, previousSessionId: rebound ? current : null, mode, model: body.model || null },
        actorId: actor?.id || null,
      })
      if (actor) {
        recordAudit(
          { projectId: req.project_id, user: actor },
          rebound ? 'requirement.session.rebind' : 'requirement.session.bind',
          'requirement', req.id, rebound ? { sessionId: current } : null, { sessionId: requested, mode },
        )
      }
      const bound = get('SELECT session_id FROM requirement_sessions WHERE requirement_id = ?', req.id)
      return ok(200, { sessionId: bound.session_id, mode, rebound, model: body.model || null })
    }
    if (action === 'preview' && method === 'POST') {
      try {
        return ok(200, { preview: await materializePreview(req, body) })
      } catch (error) {
        return fail(error.statusCode || 400, error.message, error.code, error.details)
      }
    }
    if (action === 'preview' && method === 'GET') {
      try {
        const file = readPreviewFile(req, query && query.relPath)
        return { status: 200, raw: file.mime, headers: { 'cache-control': 'no-store' }, body: file.body }
      } catch (error) {
        return fail(error.statusCode || 400, error.message, error.code, error.details)
      }
    }
    return null
  }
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
        return ok(201, { spec: await generateIterationSpec(iterationId, actor) })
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
        return {
          status: 200,
          raw: file.contentType,
          headers: {
            'content-disposition': `attachment; filename*=UTF-8''${name}`,
            'cache-control': 'no-store',
          },
          body: file.body,
        }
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
