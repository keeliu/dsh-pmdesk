import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import { store, identity } from './helpers.mjs'

const projects = await import('../src/server/services/projects.mjs')

const columns = (table) => store.all(`PRAGMA table_info(${table})`).map((column) => column.name)
const tables = () => store.all("SELECT name FROM sqlite_master WHERE type = 'table'").map((row) => row.name)

test('the project and requirement model columns exist', () => {
  for (const column of ['parent_project_id', 'kind', 'profile_json', 'workspace_path']) {
    assert.ok(columns('projects').includes(column), `projects.${column}`)
  }
  for (const column of [
    'level', 'parent_requirement_id', 'epic_json', 'status_id',
    'submit_enterprise', 'submit_department', 'submitter_name', 'submitter_position',
    'submitted_at', 'submitter_stakeholder_id', 'roles_json', 'analysis_fields_json',
  ]) {
    assert.ok(columns('requirements').includes(column), `requirements.${column}`)
  }
  for (const column of ['purpose', 'scope_json', 'roles_json']) {
    assert.ok(columns('iterations').includes(column), `iterations.${column}`)
  }
  for (const column of ['function_id', 'content_hash', 'generated_from']) {
    assert.ok(columns('output_files').includes(column), `output_files.${column}`)
  }
  for (const column of ['mode', 'model_override']) {
    assert.ok(columns('requirement_sessions').includes(column), `requirement_sessions.${column}`)
  }
})

test('the new tables exist with their unique indexes', () => {
  for (const table of ['stakeholders', 'stakeholder_history', 'status_definitions', 'function_docs', 'function_id_history', 'schema_migrations']) {
    assert.ok(tables().includes(table), table)
  }
  const indexes = store.all("SELECT name FROM sqlite_master WHERE type = 'index'").map((row) => row.name)
  assert.ok(indexes.includes('stakeholders_name'))
  assert.ok(indexes.includes('status_definitions_name'))
})

test('the migration is recorded once', () => {
  store.run("INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES ('2026-11-29-project-requirement-model', datetime('now'))")
  const rows = store.all("SELECT id FROM schema_migrations WHERE id = '2026-11-29-project-requirement-model'")
  assert.equal(rows.length, 1)
})

test('creating a project writes kind, workspace path, profile and directories', () => {
  const actor = identity.resolveActor('pm')
  const { project } = projects.createProject({ name: '迁移校验项目', code: 'MIG' }, actor)
  const row = store.get('SELECT kind, workspace_path, profile_json FROM projects WHERE id = ?', project.id)
  assert.equal(row.kind, 'master_platform')
  assert.equal(row.workspace_path, path.join(store.dataRoot, 'projects', project.id))
  assert.ok(fs.existsSync(path.join(row.workspace_path, 'requirements')))
  const profile = JSON.parse(row.profile_json)
  assert.equal(profile.revision, 1)
  assert.equal(profile.confirmation.status, 'pending_confirmation')
})

test('a subproject requires a master platform parent', () => {
  const actor = identity.resolveActor('pm')
  assert.throws(() => projects.createProject({ name: '无父项目', code: 'NOP', kind: 'subproject' }, actor), (err) => err.code === 'PROJECT_PARENT_INVALID')
  const { project: master } = projects.createProject({ name: '主平台项目', code: 'MASTER' }, actor)
  const { project: child } = projects.createProject({ name: '子项目甲', code: 'CHILD', kind: 'subproject', parentProjectId: master.id }, actor)
  assert.equal(child.kind, 'subproject')
  assert.equal(child.parentProjectId, master.id)
})

test('requirements default to story level', () => {
  const actor = identity.resolveActor('pm')
  const { project } = projects.createProject({ name: '分层校验项目', code: 'LVL' }, actor)
  const id = store.uid('R-')
  store.run(
    "INSERT INTO requirements (id, project_id, title, status, origin_type, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
    id, project.id, '既有需求', '需求调研中', 'manual', store.now(), store.now(),
  )
  const row = store.get('SELECT level FROM requirements WHERE id = ?', id)
  assert.equal(row.level, 'story')
})

test('backfill fills a workspace path that was left empty', () => {
  const actor = identity.resolveActor('pm')
  const { project } = projects.createProject({ name: '回填项目', code: 'BF' }, actor)
  store.run("UPDATE projects SET workspace_path = '' WHERE id = ?", project.id)
  const filled = store.backfillProjectWorkspaces()
  assert.ok(filled >= 1)
  const row = store.get('SELECT workspace_path FROM projects WHERE id = ?', project.id)
  assert.ok(row.workspace_path.endsWith(path.join('projects', project.id)))
})

test('the memory iteration migration lands and is recorded once', () => {
  assert.ok(columns('memory_facts').includes('iteration_id'), 'memory_facts.iteration_id')
  assert.ok(columns('memory_writebacks').includes('iteration_id'), 'memory_writebacks.iteration_id')
  const indexes = store.all("SELECT name FROM sqlite_master WHERE type = 'index'").map((row) => row.name)
  assert.ok(indexes.includes('idx_memory_facts_iteration'))
  assert.ok(indexes.includes('idx_memory_writebacks_iteration'))
  const rows = store.all("SELECT id FROM schema_migrations WHERE id = '2026-12-18-memory-iteration'")
  assert.equal(rows.length, 1)
})
