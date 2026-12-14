/**
 * Project memory documents: one confirmed markdown per kind, indexed here and
 * kept on disk in the workspace. Requirement analysis reads them by index;
 * regenerating only ever produces a proposal, so a skill never overwrites the
 * confirmed file without the user agreeing to it.
 */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { all, get, now, run, uid, logEvent } from '../db.mjs'
import { recordAudit, requireAction } from '../core.mjs'
import { listUploadedDocs, saveProjectDoc } from './project-docs.mjs'
import { canExtractText, writeBaseline } from './knowledge.mjs'
import { registerKnowledgeSource } from './knowledge-base.mjs'
import { projectWorkspaceRoot } from './workspace.mjs'
import { MEMORY_SKILLS } from './actions-list.mjs'

export const MEMORY_KINDS = {
  profile: { label: '项目画像', dir: '项目画像', file: '项目画像.md', skill: MEMORY_SKILLS.profile[0] },
  baseline: { label: '产品基线', dir: '产品基线', file: '产品基线.md', skill: MEMORY_SKILLS.baseline[0] },
  'design-spec': { label: '设计规范', dir: '设计规范', file: '设计规范.md', skill: MEMORY_SKILLS['design-spec'][0] },
}

export const APPLICATION_MEMORY_KINDS = ['baseline', 'design-spec']

const CONTENT_LIMIT = 60000
const UPLOAD_SECTIONS = { profile: ['functions', 'manual'], baseline: ['functions', 'manual'], 'design-spec': ['design'] }

function fail(status, message, code, details) {
  const error = new Error(message)
  error.statusCode = status
  error.code = code
  error.details = details || null
  throw error
}

function hashOf(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex')
}

function summaryOf(text) {
  const line = String(text || '')
    .split(/\r?\n/)
    .map((item) => item.replace(/^#+\s*/, '').trim())
    .find(Boolean)
  return (line || '').slice(0, 160)
}

function todayName() {
  const date = new Date()
  return `产品基线-${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}.md`
}

function applicationOf(projectId, applicationId) {
  if (!applicationId) return null
  const app = get('SELECT * FROM applications WHERE id = ? AND project_id = ?', applicationId, projectId)
  if (!app) fail(404, '应用不存在', 'APPLICATION_NOT_FOUND')
  return app
}

function memoryRow(projectId, kind, applicationId) {
  return get(
    `SELECT * FROM project_memory_docs
     WHERE project_id = ? AND kind = ? AND IFNULL(application_id, '') = ? AND status <> 'superseded'
     ORDER BY version DESC, created_at DESC LIMIT 1`,
    projectId, kind, applicationId || '',
  ) || null
}

function rowView(row) {
  if (!row) return null
  return {
    id: row.id,
    kind: row.kind,
    label: (MEMORY_KINDS[row.kind] || (row.kind === 'facts' ? { label: '事实文档' } : {}) || {}).label || row.kind,
    title: row.title,
    relPath: row.rel_path,
    status: row.status,
    version: row.version,
    summary: row.summary || '',
    applicationId: row.application_id || null,
    confirmedAt: row.confirmed_at,
    confirmedBy: row.confirmed_by,
    updatedAt: row.updated_at,
  }
}

function latestBasisTime(projectId, kind, excludeRelPath, applicationId) {
  const times = []
  const push = (value) => {
    if (value) times.push(String(value))
  }
  if (applicationId) {
    push(get('SELECT updated_at FROM applications WHERE id = ? AND project_id = ?', applicationId, projectId)?.updated_at)
  } else if (kind === 'profile') {
    push(get('SELECT updated_at FROM projects WHERE id = ?', projectId)?.updated_at)
    for (const app of all('SELECT updated_at FROM applications WHERE project_id = ?', projectId)) push(app.updated_at)
  } else {
    push(get(
      `SELECT MAX(rv.created_at) AS t FROM requirement_versions rv
         JOIN requirements r ON r.id = rv.requirement_id WHERE r.project_id = ?`,
      projectId,
    )?.t)
    push(get(
      `SELECT MAX(s.created_at) AS t FROM specs s
         JOIN requirements r ON r.id = s.requirement_id WHERE r.project_id = ?`,
      projectId,
    )?.t)
    push(get(
      `SELECT MAX(p.created_at) AS t FROM prototypes p
         JOIN requirements r ON r.id = p.requirement_id WHERE r.project_id = ?`,
      projectId,
    )?.t)
    for (const app of all('SELECT updated_at FROM applications WHERE project_id = ?', projectId)) push(app.updated_at)
  }
  const sections = UPLOAD_SECTIONS[kind] || []
  for (const doc of listUploadedDocs(projectId)) {
    if (!sections.includes(doc.section)) continue
    // A project-level document is judged by the whole project; an application's
    // document only by the files inside its own folder.
    if (applicationId && doc.applicationId !== applicationId) continue
    if (excludeRelPath && doc.relPath === excludeRelPath) continue
    push(doc.updatedAt)
  }
  return times.sort().pop() || null
}

/** Recompute stale flags against the documents each kind was derived from. */
export function refreshMemoryStatus(projectId, applicationId) {
  const changed = []
  const kinds = applicationId ? APPLICATION_MEMORY_KINDS : Object.keys(MEMORY_KINDS)
  for (const kind of kinds) {
    const row = memoryRow(projectId, kind, applicationId)
    if (!row) continue
    const basis = latestBasisTime(projectId, kind, row.rel_path, applicationId)
    const stale = Boolean(basis && basis > row.updated_at)
    const next = stale ? 'stale' : 'active'
    if (row.status !== next) {
      run('UPDATE project_memory_docs SET status = ? WHERE id = ?', next, row.id)
      row.status = next
      changed.push(kind)
    }
  }
  return changed
}

/** Project-level list, or one application's baseline / design spec. */
export function listMemory(projectId, { refresh = true, applicationId } = {}) {
  const app = applicationOf(projectId, applicationId)
  if (refresh) refreshMemoryStatus(projectId, app ? app.id : null)
  const kinds = app ? APPLICATION_MEMORY_KINDS : Object.keys(MEMORY_KINDS)
  return kinds.map((kind) => {
    const own = memoryRow(projectId, kind, app ? app.id : null)
    const fallback = app && !own ? memoryRow(projectId, kind, null) : null
    const row = own || fallback
    const meta = MEMORY_KINDS[kind]
    const history = Number(get(
      "SELECT COUNT(*) AS n FROM project_memory_docs WHERE project_id = ? AND kind = ? AND IFNULL(application_id, '') = ?",
      projectId, kind, app ? app.id : '',
    )?.n || 0)
    return {
      kind,
      label: meta.label,
      skill: meta.skill,
      scope: app ? 'application' : 'project',
      applicationId: app ? app.id : null,
      applicationName: app ? app.name : '',
      resolvedFrom: own ? 'application' : fallback ? 'project' : null,
      fallback: Boolean(fallback),
      status: row ? row.status : 'missing',
      version: row ? row.version : 0,
      title: row ? row.title : meta.file,
      relPath: row ? row.rel_path : '',
      summary: row ? row.summary || '' : '',
      confirmedAt: row ? row.confirmed_at : null,
      updatedAt: row ? row.updated_at : null,
      materials: materialsFor(projectId, kind, app ? app.id : null).length,
      history,
    }
  })
}

function readContent(root, relPath, limit) {
  const absolute = path.resolve(root, relPath)
  const relative = path.relative(root, absolute)
  if (relative.startsWith('..') || path.isAbsolute(relative)) return null
  if (!fs.existsSync(absolute)) return null
  return fs.readFileSync(absolute, 'utf8').slice(0, limit)
}

/**
 * Read one document. An application scope falls back to the project-level
 * document of the same kind and says so via `resolvedFrom` / `fallback`.
 */
export function readMemory(projectId, kind, { withContent = true, limit = CONTENT_LIMIT, applicationId } = {}) {
  if (!MEMORY_KINDS[kind] && kind !== 'facts') fail(400, `未知记忆类型：${kind}`, 'MEMORY_KIND_INVALID', { kinds: Object.keys(MEMORY_KINDS) })
  const app = applicationOf(projectId, applicationId)
  if (app && !APPLICATION_MEMORY_KINDS.includes(kind) && kind !== 'facts') {
    fail(400, `应用级记忆只支持产品基线与设计规范：${kind}`, 'MEMORY_KIND_NOT_APPLICATION', { kinds: APPLICATION_MEMORY_KINDS })
  }
  const own = memoryRow(projectId, kind, app ? app.id : null)
  const fallback = app && !own ? memoryRow(projectId, kind, null) : null
  const row = own || fallback
  const resolvedFrom = own ? 'application' : fallback ? 'project' : null
  if (!row) {
    return { kind, scope: app ? 'application' : 'project', applicationId: app ? app.id : null, resolvedFrom: null, fallback: false, status: 'missing', doc: null, content: null }
  }
  const root = projectWorkspaceRoot(projectId)
  const content = readContent(root, row.rel_path, limit)
  return {
    kind,
    scope: app ? 'application' : 'project',
    applicationId: app ? app.id : null,
    resolvedFrom,
    fallback: Boolean(fallback),
    status: content === null ? 'missing-file' : row.status,
    doc: rowView(row),
    content: withContent ? content : null,
  }
}

function snapshotDoc(hit) {
  return {
    kind: hit.kind,
    label: MEMORY_KINDS[hit.kind].label,
    scope: hit.scope,
    applicationId: hit.applicationId,
    resolvedFrom: hit.resolvedFrom,
    fallback: hit.fallback,
    status: hit.status,
    version: hit.doc ? hit.doc.version : 0,
    title: hit.doc ? hit.doc.title : MEMORY_KINDS[hit.kind].file,
    relPath: hit.doc ? hit.doc.relPath : '',
    confirmedAt: hit.doc ? hit.doc.confirmedAt : null,
    content: hit.content,
  }
}

/**
 * What the analysis skill reads: project docs, each application's own docs
 * (and the project fallback when it has none), plus the active bodies.
 */
export function memorySnapshot(projectId, { withContent = true, applicationId } = {}) {
  if (applicationId) {
    const app = applicationOf(projectId, applicationId)
    const docs = APPLICATION_MEMORY_KINDS.map((kind) => snapshotDoc(readMemory(projectId, kind, { withContent, applicationId: app.id })))
    return {
      projectId,
      scope: 'application',
      application: { id: app.id, code: app.code, name: app.name },
      docs,
      stale: docs.filter((doc) => doc.status === 'stale').map((doc) => doc.kind),
      applications: [],
    }
  }
  const docs = Object.keys(MEMORY_KINDS).map((kind) => snapshotDoc(readMemory(projectId, kind, { withContent })))
  const applications = all('SELECT id, code, name FROM applications WHERE project_id = ? ORDER BY created_at ASC', projectId)
    .map((app) => ({
      id: app.id,
      code: app.code,
      name: app.name,
      docs: APPLICATION_MEMORY_KINDS.map((kind) => snapshotDoc(readMemory(projectId, kind, { withContent: false, applicationId: app.id }))),
    }))
  return {
    projectId,
    scope: 'project',
    application: null,
    docs,
    stale: docs.filter((doc) => doc.status === 'stale').map((doc) => doc.kind),
    applications,
  }
}

function writeProfile(root, name, body) {
  const dir = path.join(root, MEMORY_KINDS.profile.dir)
  fs.mkdirSync(dir, { recursive: true })
  const target = path.join(dir, name)
  let backup = null
  if (fs.existsSync(target)) {
    const history = path.join(dir, '.history')
    fs.mkdirSync(history, { recursive: true })
    backup = path.join(history, `${new Date().toISOString().replace(/[:.]/g, '-')}-${name}`)
    fs.copyFileSync(target, backup)
  }
  fs.writeFileSync(target, body)
  return {
    relPath: path.relative(root, target).split(path.sep).join('/'),
    name,
    backup: backup ? path.relative(root, backup).split(path.sep).join('/') : null,
  }
}

/**
 * Confirm one memory document: write the file, archive the previous index row
 * and insert the new version. The same content is a no-op.
 */
export function writeMemoryDoc(projectId, payload = {}, actor) {
  requireAction(actor && actor.role, 'project.edit')
  const kind = String(payload.kind || '').trim()
  const meta = MEMORY_KINDS[kind]
  if (!meta) fail(400, `未知记忆类型：${kind || '(空)'}`, 'MEMORY_KIND_INVALID', { kinds: Object.keys(MEMORY_KINDS) })
  const app = applicationOf(projectId, payload.applicationId)
  if (app && !APPLICATION_MEMORY_KINDS.includes(kind)) {
    fail(400, `应用级记忆只支持产品基线与设计规范：${kind}`, 'MEMORY_KIND_NOT_APPLICATION', { kinds: APPLICATION_MEMORY_KINDS })
  }
  const text = String(payload.content || '').trim()
  if (!text) fail(400, '记忆文档正文不能为空', 'MEMORY_EMPTY')
  const hash = hashOf(text)
  const latest = memoryRow(projectId, kind, app ? app.id : null)
  const root = projectWorkspaceRoot(projectId)
  const existing = latest ? readContent(root, latest.rel_path, CONTENT_LIMIT * 10) : null
  if (latest && latest.content_hash === hash && existing !== null) {
    return { unchanged: true, kind, applicationId: app ? app.id : null, version: latest.version, relPath: latest.rel_path, title: latest.title }
  }

  let name = meta.file
  if (kind === 'baseline') {
    const requested = String(payload.name || '').split(/[\\/]/).pop().trim()
    name = requested || todayName()
    if (!/\.[a-z0-9]+$/i.test(name)) name += '.md'
  }
  const body = Buffer.from(text, 'utf8')
  let written
  if (kind === 'profile') {
    written = writeProfile(root, name, body)
  } else if (kind === 'baseline') {
    const published = writeBaseline(projectId, {
      name, content: text, basis: payload.basis, applicationId: app ? app.id : null,
    }, actor).doc
    written = { relPath: published.relPath, name: published.name, backup: published.backup || null }
    name = published.name
  } else {
    written = saveProjectDoc(projectId, {
      section: 'design',
      applicationId: app ? app.id : null,
      name,
      contentBase64: body.toString('base64'),
    })
  }

  const stamp = now()
  const version = (latest ? latest.version : 0) + 1
  run(
    `UPDATE project_memory_docs SET status = 'superseded'
     WHERE project_id = ? AND kind = ? AND IFNULL(application_id, '') = ? AND status <> 'superseded'`,
    projectId, kind, app ? app.id : '',
  )
  const id = uid('MEM-')
  const basis = Array.isArray(payload.basis) ? payload.basis.slice(0, 50) : []
  const source = {
    basis,
    skill: payload.skill || meta.skill,
    skillVersion: payload.skillVersion || '',
    sources: Array.isArray(payload.sources) ? payload.sources.slice(0, 50) : [],
  }
  run(
    `INSERT INTO project_memory_docs
      (id, project_id, application_id, kind, title, rel_path, status, version, summary, content_hash, source_json,
       confirmed_at, confirmed_by, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, projectId, app ? app.id : null, kind, name.replace(/\.[^.]+$/, ''), written.relPath, 'active', version,
    summaryOf(text), hash, JSON.stringify(source), stamp, actor && actor.id ? actor.id : null, stamp, stamp,
  )
  logEvent({
    projectId,
    requirementId: null,
    type: 'memory-doc-confirmed',
    message: `${app ? `${app.name} ` : ''}${meta.label}已更新：V${version}`,
    payload: { kind, applicationId: app ? app.id : null, relPath: written.relPath, version, bytes: body.length, basis },
    actorId: actor && actor.id ? actor.id : null,
  })
  try {
    registerKnowledgeSource(projectId, {
      origin: 'memory',
      applicationId: app ? app.id : null,
      relPath: written.relPath,
      title: name.replace(/\.[^.]+$/, ''),
      ext: path.extname(written.relPath).toLowerCase(),
      bytes: body.length,
      contentHash: hash,
    })
  } catch (error) {
    logEvent({ projectId, requirementId: null, type: 'knowledge-register-failed', message: `记忆文档登记失败：${error.message}` })
  }
  recordAudit({ projectId, user: actor }, 'memory.confirm', 'document', written.relPath, null,
    { kind, applicationId: app ? app.id : null, version, bytes: body.length })
  return {
    unchanged: false,
    kind,
    applicationId: app ? app.id : null,
    version,
    relPath: written.relPath,
    title: name,
    summary: summaryOf(text),
    backup: written.backup || null,
  }
}

function materialsFor(projectId, kind, applicationId) {
  const sections = UPLOAD_SECTIONS[kind] || []
  return listUploadedDocs(projectId)
    .filter((doc) => sections.includes(doc.section))
    .filter((doc) => (applicationId ? doc.applicationId === applicationId : true))
    .map((doc) => ({
      name: doc.name,
      relPath: doc.relPath,
      section: doc.section,
      sectionLabel: doc.sectionLabel,
      readable: canExtractText(doc.ext),
    }))
}

export function memoryRefreshPrompt(projectId, { applicationId } = {}) {
  const app = applicationOf(projectId, applicationId)
  const docs = listMemory(projectId, { applicationId: app ? app.id : null })
  const stale = docs.filter((doc) => doc.status === 'stale' || doc.status === 'missing')
  const kinds = stale.length ? stale : docs
  const kindLines = kinds.map((doc) => {
    const materials = materialsFor(projectId, doc.kind, app ? app.id : null)
    const materialText = materials.length
      ? materials.map((item) => `「${item.name}」（${item.sectionLabel}${item.readable ? '，可读正文' : '，截图或不可提取，仅能引用文件名作出处'}）`).join('、')
      : '无上传材料，按既有记忆与需求资料整理，无法核实的条目写「待核实」'
    return `- ${doc.label}（技能 ${doc.skill}）：可用材料 ${materialText}`
  }).join('\n')
  const scopeHint = app
    ? `范围是应用「${app.name}」（applicationId=${app.id}）；该应用没有自己的文档时，先用 pmdesk_query kind=memory 带 applicationId 读取项目级兜底稿再改写。`
    : '范围是项目级；应用级文档请带上 applicationId 单独整理。'
  return {
    applicationId: app ? app.id : null,
    stale: stale.map((doc) => doc.kind),
    prompt: `请整理项目记忆。${scopeHint}本次需要整理的类型：\n${kindLines}\n`
      + '步骤要求：\n'
      + '1. 先用 pmdesk_query kind=knowledge 读取知识库材料（上传文档已附提取正文，带 readable/extractError 标注）；\n'
      + '2. 某份文档正文被截断时，用 pmdesk_read_doc 按 relPath 逐份深读；\n'
      + '3. 再用 pmdesk_query kind=memory 读取现有记忆与 stale 状态（产品级传 applicationId）；\n'
      + '4. 按对应技能生成 markdown 正文，为本轮列出的每一类各提交一份 generate_memory_doc 提案'
      + (app ? '（kind=baseline|design-spec，applicationId，附 basis 依据清单）' : '（kind=profile|baseline|design-spec，附 basis 依据清单）')
      + '，全部类型提交完毕后才结束本轮，不要只做第一类；\n'
      + '5. 截图/PDF 无法读取正文时，以其文件名作出处（如「截图：登录页.png 左上角」），无法核实的条目写「待核实」；\n'
      + '提案由我在工作台确认后才写入文件，不要直接改工作区文件。',
  }
}
