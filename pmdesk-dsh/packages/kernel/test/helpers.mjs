/**
 * Shared test harness.
 *
 * Every test file runs in its own process (`node --test`), so each one gets a
 * private SQLite file under the OS temp directory. The environment is set
 * BEFORE the kernel modules are imported, because `db.mjs` opens the database at
 * import time.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmdesk-kernel-'))
process.env.PMDESK_DATA_DIR = dir
process.env.WORKBENCH_DB = path.join(dir, 'kernel-test.db')
process.env.APP_SECRET = 'kernel-test-secret'

export const store = await import('../src/server/db.mjs')
export const core = await import('../src/server/core.mjs')
export const statusService = await import('../src/server/services/status.mjs')
export const milestones = await import('../src/server/services/milestones.mjs')
export const priority = await import('../src/server/services/priority.mjs')
export const confirmCore = await import('../src/server/services/confirm-core.mjs')
export const specTemplate = await import('../src/server/services/spec-template.mjs')
export const repo = await import('../src/server/repo.mjs')
export const proposals = await import('../src/server/services/proposals.mjs')

const { run, now, uid } = store

export function seedUser({ id = 'U-PM', name = '林产品', role = 'pm', title = '产品经理' } = {}) {
  run('INSERT INTO users (id, name, title, role) VALUES (?,?,?,?)', id, name, title, role)
  return { id, name, role }
}

let projectSeq = 0

export function seedProject({ id, code, name = '演示项目', scope = null } = {}) {
  projectSeq += 1
  id = id || `P-DEMO-${projectSeq}`
  code = code || `DEMO${projectSeq}`
  const stamp = now()
  run(
    'INSERT INTO projects (id, code, name, system_scope_json, created_at, updated_at) VALUES (?,?,?,?,?,?)',
    id,
    code,
    name,
    scope ? JSON.stringify(scope) : null,
    stamp,
    stamp,
  )
  return { id, code, name }
}

export function addMember(projectId, userId, role = 'pm') {
  run('INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?,?,?,?)', projectId, userId, role, now())
}

export function seedRequirement(project, overrides = {}) {
  const id = overrides.id || uid('R-')
  const stamp = now()
  run(
    `INSERT INTO requirements
      (id, project_id, title, status, created_at, updated_at, stall_since,
       milestones_json, leads_json, source_json, clarification_json, requester_json, involved_apps_json)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id,
    project.id,
    overrides.title || '批量导入客户资料',
    overrides.status || '需求调研中',
    stamp,
    stamp,
    overrides.stall_since ?? stamp,
    overrides.milestones_json ?? null,
    overrides.leads_json ?? null,
    overrides.source_json ?? JSON.stringify({ excerpt: '客户资料需要批量导入' }),
    overrides.clarification_json ?? null,
    overrides.requester_json ?? null,
    overrides.involved_apps_json ?? null,
  )
  return store.get('SELECT * FROM requirements WHERE id = ?', id)
}

export function eventsOf(requirementId) {
  return store.all('SELECT * FROM events WHERE requirement_id = ? ORDER BY rowid', requirementId)
}
export const identity = await import('../src/server/identity.mjs')
export const views = await import('../src/server/views.mjs')
export const api = await import('../src/server/api.mjs')
export const docs = await import('../src/server/services/project-docs.mjs')
export const deliverables = await import('../src/server/services/deliverables.mjs')
export const workspace = await import('../src/server/services/workspace.mjs')
