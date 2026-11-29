import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { repo, store, seedProject, seedRequirement } from './helpers.mjs'

function ensureUser(id = 'U-PM', name = '林产品') {
  if (!store.get('SELECT id FROM users WHERE id = ?', id)) {
    store.run('INSERT INTO users (id, name, title, role) VALUES (?,?,?,?)', id, name, '产品经理', 'pm')
  }
  return { id, name, role: 'pm' }
}
import * as outputs from '../src/server/services/outputs.mjs'
import * as projects from '../src/server/services/projects.mjs'

const PM = { id: 'U-PM', name: '林产品', role: 'pm' }

test('a project can be created inside a chosen workspace', () => {
  ensureUser()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pmdesk-ws-'))
  const { project } = projects.createProject({ name: '选目录项目', kind: 'master_platform', workspacePath: root }, PM)
  const row = store.get('SELECT workspace_path FROM projects WHERE id = ?', project.id)
  assert.equal(fs.realpathSync(row.workspace_path), fs.realpathSync(root))
  for (const dir of projects.WORKSPACE_DIRS) {
    assert.ok(fs.existsSync(path.join(root, dir)), dir)
  }
})

test('a relative workspace path is rejected', () => {
  ensureUser('U-PM2', '林产品2')
  assert.throws(
    () => projects.createProject({ name: '相对路径项目', workspacePath: 'relative/dir' }, { id: 'U-PM2', role: 'pm' }),
    /工作区必须是绝对路径/,
  )
})

test('artifacts pick up the bound session so they can be addressed', () => {
  ensureUser()
  const project = seedProject({ code: 'WSX' })
  const req = seedRequirement(project)
  const first = outputs.writeOutput({
    projectId: project.id,
    requirementId: req.id,
    kind: 'analysis',
    refId: 'v1',
    version: 1,
    label: '分析 v1',
    relPath: '04-analysis/x-需求分析-v1.md',
    content: '# 分析',
  })
  assert.equal(repo.sessionIdOf(req.id), null)
  assert.equal(store.get('SELECT session_id FROM output_files WHERE id = ?', first.id).session_id, null)

  repo.bindSession(req.id, 'pmdesk-' + req.id, 'U-PM')
  const backfilled = store.get('SELECT session_id FROM output_files WHERE id = ?', first.id).session_id
  assert.equal(backfilled, 'pmdesk-' + req.id)

  const second = outputs.listOutputs(req.id)
  assert.equal(second.length, 1)
  assert.equal(second[0].sessionId, 'pmdesk-' + req.id)
})

test('a new artifact written after binding carries the session directly', () => {
  ensureUser()
  const project = seedProject({ code: 'WSY' })
  const req = seedRequirement(project)
  repo.bindSession(req.id, 'pmdesk-' + req.id, 'U-PM')
  const written = outputs.writeOutput({
    projectId: project.id,
    requirementId: req.id,
    kind: 'spec',
    refId: 'v1',
    version: 1,
    label: '说明书 v1',
    relPath: '07-deliverables/x-说明书-v1.html',
    content: '<html></html>',
  })
  assert.equal(written.sessionId, 'pmdesk-' + req.id)
  const read = outputs.readOutput(written.id)
  assert.match(read.content, /html/)
})
