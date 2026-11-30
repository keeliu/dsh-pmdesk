/**
 * Skill library, project binding and materialisation.
 *
 * A project binds library skills to workflow stages. Binding copies the whole
 * skill directory into `<project>/.dsh/skills/<slug>/` so DSH's filesystem
 * skill provider discovers it from the requirement session's working directory.
 * Nothing in the agent session points at the SQLite library directly.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { all, get, run, now, uid, audit, logEvent, dataRoot } from '../db.mjs'
import { requireAction } from '../core.mjs'
import { readZip, safeRelativePath } from './zip.mjs'
import { parseSkillMarkdown } from './frontmatter.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const STAGE_KEYS = ['clarify', 'analysis', 'prototype', 'review', 'spec']
export const STAGE_LABELS = {
  clarify: '需求澄清',
  analysis: '需求分析',
  prototype: '原型输出',
  review: '需求评审',
  spec: '需求调整',
}
export const DEFAULT_STAGE_BINDINGS = {
  'prd-pipeline': ['clarify', 'analysis', 'prototype', 'review', 'spec'],
  'prd-profile': ['clarify'],
  'prd-discovery': ['clarify'],
  'grill-me': ['clarify'],
  'grilling': ['clarify'],
  'prd-context': ['analysis'],
  'prd-analysis': ['analysis'],
  'prd-visuals': ['analysis'],
  'prd-design-spec': ['analysis', 'prototype'],
  'prd-prototype': ['prototype'],
  'prd-quality': ['review'],
  'prd-assemble': ['spec'],
}
export const SEED_PACK_FILE = 'qoder-prd-skill-pack-v1.3.1.zip'

export function seedZipPath() {
  if (process.env.PMDESK_SEED_ZIP) return process.env.PMDESK_SEED_ZIP
  // The seed pack ships next to the kernel checkout. Walk up until a `seed`
  // directory is found so the path still resolves when the package is linked
  // into a profile (pnpm copies the package into node_modules).
  let cursor = __dirname
  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = path.join(cursor, 'seed', SEED_PACK_FILE)
    if (fs.existsSync(candidate)) return candidate
    const parent = path.dirname(cursor)
    if (parent === cursor) break
    cursor = parent
  }
  return path.resolve(__dirname, '../../../../../seed', SEED_PACK_FILE)
}

function fail(status, message, code) {
  const error = new Error(message)
  error.statusCode = status
  error.code = code
  throw error
}

export function projectRoot(projectId) {
  if (!/^[A-Za-z0-9_-]+$/.test(String(projectId || ''))) throw fail(400, '项目编号不合法', 'PROJECT_ID_INVALID')
  return path.join(dataRoot, 'projects', projectId)
}

export function projectSkillDir(projectId, slug) {
  if (!/^[a-z0-9-]+$/.test(String(slug || ''))) throw fail(400, '技能标识不合法', 'SKILL_SLUG_INVALID')
  return path.join(projectRoot(projectId), '.dsh', 'skills', slug)
}

function packRoot(packName, packVersion) {
  const safeName = String(packName || '').replace(/[^A-Za-z0-9._-]/g, '-')
  const safeVersion = String(packVersion || '').replace(/[^A-Za-z0-9._-]/g, '-')
  if (!safeName || !safeVersion) throw fail(400, '技能包缺少名称或版本', 'SKILL_PACK_INVALID')
  return path.join(dataRoot, 'skill-packs', `${safeName}@${safeVersion}`)
}

function writeFile(target, data) {
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, data)
}

function skillStages(slug, manifestStage) {
  if (DEFAULT_STAGE_BINDINGS[slug]) return DEFAULT_STAGE_BINDINGS[slug]
  const text = String(manifestStage || '')
  const stages = []
  for (const [key, label] of Object.entries(STAGE_LABELS)) {
    if (text.includes(label) || text.includes(key)) stages.push(key)
  }
  return stages
}

function upsertSkill({ slug, name, version, description, content, stages, pack, packVersion, resourceDir, metadata }) {
  const existing = get('SELECT * FROM skills WHERE slug = ? ORDER BY created_at DESC LIMIT 1', slug)
  const stageText = (stages[0] || '')
  const stagesJson = JSON.stringify(stages)
  const metadataJson = JSON.stringify(metadata || {})
  const nowText = now()
  if (existing) {
    run(
      `UPDATE skills SET name = ?, version = ?, description = ?, content = ?, stages_json = ?, pack = ?,
       pack_version = ?, resource_dir = ?, metadata_json = ?, source = 'imported', updated_at = ?
       WHERE id = ?`,
      name, version, description || '', content || '', stagesJson, pack || '', packVersion || '',
      resourceDir || '', metadataJson, nowText, existing.id,
    )
    return get('SELECT * FROM skills WHERE id = ?', existing.id)
  }
  const id = uid('SKL-')
  run(
    `INSERT INTO skills (id, slug, name, version, description, stage, stages_json, content, pack, pack_version,
      resource_dir, metadata_json, source, enabled, is_builtin, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,1,0,?,?)`,
    id, slug, name, version, description || '', stageText, stagesJson, content || '', pack || '',
    packVersion || '', resourceDir || '', metadataJson, nowText, nowText,
  )
  return get('SELECT * FROM skills WHERE id = ?', id)
}

export function skillView(row, binding) {
  if (!row) return null
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    version: row.version,
    description: row.description,
    stage: row.stage,
    stages: JSON.parse(row.stages_json || '[]'),
    pack: row.pack,
    packVersion: row.pack_version,
    source: row.source,
    enabled: Boolean(row.enabled),
    builtin: Boolean(row.is_builtin),
    resourceDir: row.resource_dir || '',
    hasResources: Boolean(row.resource_dir && fs.existsSync(row.resource_dir)),
    updatedAt: row.updated_at || row.created_at,
    binding: binding
      ? {
          enabled: Boolean(binding.enabled),
          stages: JSON.parse(binding.stages_json || '[]'),
          materializedVersion: binding.materialized_version || null,
          materializedAt: binding.materialized_at || null,
        }
      : null,
  }
}

export function listSkills(projectId) {
  const skills = all('SELECT * FROM skills ORDER BY is_builtin DESC, slug ASC')
  const bindings = new Map(
    (projectId ? all('SELECT * FROM project_skills WHERE project_id = ?', projectId) : []).map((row) => [row.skill_id, row]),
  )
  return skills.map((row) => skillView(row, bindings.get(row.id)))
}

export function projectBindings(projectId) {
  return all('SELECT * FROM project_skills WHERE project_id = ?', projectId)
}

export function importSkillPack(buffer, { fileName = 'skills.zip', actor } = {}) {
  const entries = readZip(buffer)
  // Skill packs are often zipped with a single top-level folder. Strip it so a
  // pack works the same whether it was built by hand or by `zip -r`.
  const files = entries.filter((entry) => !entry.directory)
  const roots = new Set(files.map((entry) => String(entry.name).split('/')[0]))
  const rootPrefix = roots.size === 1 && files.every((entry) => String(entry.name).includes('/'))
    ? `${[...roots][0]}/`
    : ''
  const normalized = files.map((entry) => ({
    ...entry,
    name: entry.name.startsWith(rootPrefix) ? entry.name.slice(rootPrefix.length) : entry.name,
  }))
  const manifestEntry = normalized.find((entry) => /^manifest\.json$/i.test(entry.name))
  let manifest = null
  if (manifestEntry) {
    try {
      manifest = JSON.parse(manifestEntry.data.toString('utf8'))
    } catch {
      throw fail(400, 'manifest.json 不是合法 JSON', 'SKILL_PACK_MANIFEST_INVALID')
    }
  }
  const packName = String(manifest?.name || path.basename(fileName, path.extname(fileName))).trim()
  const packVersion = String(manifest?.version || '0.0.0').trim()

  const skillFiles = new Map()
  for (const entry of normalized) {
    const relative = safeRelativePath(entry.name)
    if (!relative) throw fail(400, `ZIP 中存在不安全的路径：${entry.name}`, 'ZIP_PATH_UNSAFE')
    const match = /^skills\/([a-z0-9][a-z0-9-]*)\/(.+)$/i.exec(relative)
    if (!match) continue
    const slug = match[1]
    const inner = match[2]
    if (!skillFiles.has(slug)) skillFiles.set(slug, [])
    skillFiles.get(slug).push({ ...entry, relative: inner })
  }
  if (skillFiles.size === 0) {
    throw fail(400, 'ZIP 中没有 skills/<slug>/SKILL.md', 'SKILL_PACK_EMPTY')
  }
  if (skillFiles.size > 200) throw fail(400, '单个技能包最多 200 个技能', 'SKILL_PACK_TOO_LARGE')

  const root = packRoot(packName, packVersion)
  fs.rmSync(root, { recursive: true, force: true })
  fs.mkdirSync(root, { recursive: true })

  const manifestSkills = new Map(
    Array.isArray(manifest?.skills)
      ? manifest.skills.map((item) => [String(item.name || '').toLowerCase(), item])
      : [],
  )
  const imported = []
  for (const [slug, files] of skillFiles) {
    const skillMarkdown = files.find((file) => file.relative === 'SKILL.md')
    if (!skillMarkdown) {
      throw fail(400, `技能 ${slug} 缺少 SKILL.md`, 'SKILL_MARKDOWN_MISSING')
    }
    const destination = path.join(root, 'skills', slug)
    for (const file of files) {
      const target = path.resolve(destination, file.relative)
      if (!target.startsWith(path.resolve(destination) + path.sep)) {
        throw fail(400, `技能路径越界：${file.name}`, 'ZIP_PATH_UNSAFE')
      }
      writeFile(target, file.data)
    }
    const parsed = parseSkillMarkdown(skillMarkdown.data.toString('utf8'))
    const manifestSkill = manifestSkills.get(slug.toLowerCase())
    const stages = skillStages(slug, manifestSkill?.stage)
    const row = upsertSkill({
      slug,
      name: String(parsed.attributes.name || slug),
      version: packVersion,
      description: String(parsed.attributes.description || ''),
      content: parsed.content,
      stages,
      pack: packName,
      packVersion,
      resourceDir: destination,
      metadata: {
        manifestStage: manifestSkill?.stage || '',
        fileCount: files.length,
        whenToUse: parsed.attributes.whenToUse || '',
      },
    })
    imported.push(skillView(row))
  }

  run(
    'INSERT INTO skill_imports (id, pack_name, pack_version, file_name, file_size, skill_count, detail_json, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    uid('IMP-'), packName, packVersion, fileName, buffer.length || 0, imported.length,
    JSON.stringify({ skills: imported.map((item) => item.slug) }), actor?.id || '', now(),
  )
  if (actor) {
    audit({
      projectId: null,
      userId: actor.id,
      action: 'skill.import',
      objectType: 'skill_pack',
      objectId: `${packName}@${packVersion}`,
      before: null,
      after: { packName, packVersion, skills: imported.map((item) => item.slug) },
    })
  }
  return { pack: { name: packName, version: packVersion }, skills: imported, root }
}

export function ensureSeedSkills() {
  if (process.env.PMDESK_SKIP_SEED === '1') return { imported: false, count: 0, skipped: true }
  const count = get('SELECT COUNT(*) AS c FROM skills')
  if (count && count.c > 0) return { imported: false, count: count.c }
  const zip = seedZipPath()
  if (!fs.existsSync(zip)) return { imported: false, count: 0, missing: zip }
  try {
    const result = importSkillPack(fs.readFileSync(zip), { fileName: path.basename(zip), actor: null })
    return { imported: true, count: result.skills.length }
  } catch (error) {
    return { imported: false, count: 0, error: error.message }
  }
}

export function ensureProjectSkills(projectId, actor) {
  const existing = get('SELECT COUNT(*) AS c FROM project_skills WHERE project_id = ?', projectId)
  if (existing && existing.c > 0) return projectBindings(projectId)
  ensureSeedSkills()
  for (const row of all('SELECT * FROM skills')) {
    const stages = DEFAULT_STAGE_BINDINGS[row.slug] || JSON.parse(row.stages_json || '[]')
    if (!stages.length) continue
    run(
      'INSERT OR IGNORE INTO project_skills (id, project_id, skill_id, source_type, stages_json, enabled, created_by, created_at, updated_at) VALUES (?,?,?,?,?,1,?,?,?)',
      uid('PSK-'), projectId, row.id, 'builtin', JSON.stringify(stages), actor?.id || 'U-LOCAL', now(), now(),
    )
  }
  const bindings = projectBindings(projectId)
  if (bindings.length) materializeProject(projectId)
  return bindings
}

export function saveProjectSkills(projectId, bindings, actor) {
  requireAction(actor?.role, 'skill.bind')
  if (!Array.isArray(bindings)) throw fail(400, 'bindings 必须是数组', 'BINDINGS_INVALID')
  const known = new Map(all('SELECT * FROM skills').map((row) => [row.slug, row]))
  const stageSet = new Set(STAGE_KEYS)
  const seen = new Set()
  for (const item of bindings) {
    const slug = String(item?.slug || '')
    if (!known.has(slug)) throw fail(400, `技能不存在：${slug}`, 'SKILL_NOT_FOUND')
    if (seen.has(slug)) throw fail(400, `技能重复：${slug}`, 'SKILL_DUPLICATE')
    seen.add(slug)
    const stages = Array.isArray(item.stages) ? item.stages : []
    for (const stage of stages) {
      if (!stageSet.has(stage)) throw fail(400, `未知环节：${stage}`, 'STAGE_INVALID')
    }
  }
  const before = projectBindings(projectId)
  const existing = new Map(before.map((row) => [row.skill_id, row]))
  for (const row of before) {
    if (!seen.has([...known.values()].find((skill) => skill.id === row.skill_id)?.slug)) {
      run('DELETE FROM project_skills WHERE id = ?', row.id)
    }
  }
  for (const item of bindings) {
    const skill = known.get(item.slug)
    const stages = Array.isArray(item.stages) ? item.stages : []
    run(
      `INSERT INTO project_skills (id, project_id, skill_id, source_type, stages_json, enabled, created_by, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?)
       ON CONFLICT (project_id, skill_id) DO UPDATE SET stages_json = excluded.stages_json, enabled = excluded.enabled, updated_at = excluded.updated_at`,
      uid('PSK-'), projectId, skill.id, skill.source || 'builtin', JSON.stringify(stages), stages.length ? 1 : 0,
      actor?.id || 'U-LOCAL', now(), now(),
    )
  }
  const result = materializeProject(projectId)
  audit({
    projectId,
    userId: actor?.id,
    action: 'skill.bind',
    objectType: 'project_skills',
    objectId: projectId,
    before: before.map((row) => ({ skillId: row.skill_id, stages: JSON.parse(row.stages_json || '[]') })),
    after: bindings,
  })
  return { bindings: projectBindings(projectId), materialize: result }
}

function copySkillIntoProject(projectId, skill) {
  const target = projectSkillDir(projectId, skill.slug)
  fs.rmSync(target, { recursive: true, force: true })
  if (skill.resource_dir && fs.existsSync(skill.resource_dir)) {
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.cpSync(skill.resource_dir, target, { recursive: true })
  } else {
    fs.mkdirSync(target, { recursive: true })
  }
  const markdown = path.join(target, 'SKILL.md')
  if (!fs.existsSync(markdown)) {
    const front = [
      '---',
      `name: ${skill.slug}`,
      `description: ${JSON.stringify(skill.description || skill.name || skill.slug)}`,
      '---',
      '',
      skill.content || skill.description || '',
    ].join('\n')
    writeFile(markdown, front)
  }
  return target
}

export function materializeProject(projectId) {
  const rows = all(
    'SELECT s.*, ps.stages_json AS binding_stages, ps.enabled AS binding_enabled FROM project_skills ps JOIN skills s ON s.id = ps.skill_id WHERE ps.project_id = ? AND ps.enabled = 1',
    projectId,
  )
  const skillsDir = path.join(projectRoot(projectId), '.dsh', 'skills')
  fs.mkdirSync(skillsDir, { recursive: true })
  const desired = new Set(rows.filter((row) => row.enabled).map((row) => row.slug))
  const removed = []
  for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    if (!desired.has(entry.name)) {
      fs.rmSync(path.join(skillsDir, entry.name), { recursive: true, force: true })
      removed.push(entry.name)
    }
  }
  const materialized = []
  const missing = []
  for (const row of rows) {
    if (!row.enabled) continue
    if (!row.resource_dir || !fs.existsSync(row.resource_dir)) missing.push(row.slug)
    copySkillIntoProject(projectId, row)
    run('UPDATE project_skills SET materialized_version = ?, materialized_at = ? WHERE project_id = ? AND skill_id = ?',
      row.version, now(), projectId, row.id)
    materialized.push(row.slug)
  }
  logEvent({
    projectId,
    requirementId: null,
    type: 'skills-materialized',
    message: `已物化 ${materialized.length} 个技能`,
    payload: { materialized, removed, missing },
    actorId: null,
  })
  return { projectId, materialized, removed, missing, skillsDir }
}

export function sessionSkillFiles(projectId) {
  const dir = path.join(projectRoot(projectId), '.dsh', 'skills')
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const markdown = path.join(dir, entry.name, 'SKILL.md')
      const parsed = fs.existsSync(markdown) ? parseSkillMarkdown(fs.readFileSync(markdown, 'utf8')) : null
      return {
        slug: entry.name,
        name: parsed?.attributes.name || entry.name,
        description: parsed?.attributes.description || '',
        path: markdown,
      }
    })
}

export function skillImportHistory(limit = 20) {
  return all('SELECT * FROM skill_imports ORDER BY created_at DESC LIMIT ?', limit).map((row) => ({
    id: row.id,
    packName: row.pack_name,
    packVersion: row.pack_version,
    fileName: row.file_name,
    fileSize: row.file_size,
    skillCount: row.skill_count,
    detail: row.detail_json ? JSON.parse(row.detail_json) : null,
    createdAt: row.created_at,
  }))
}

export function toggleSkill(id, patch, actor) {
  requireAction(actor?.role, 'skill.manage')
  const skill = get('SELECT * FROM skills WHERE id = ?', id)
  if (!skill) throw fail(404, '技能不存在', 'SKILL_NOT_FOUND')
  const enabled = patch.enabled === undefined ? Boolean(skill.enabled) : Boolean(patch.enabled)
  run('UPDATE skills SET enabled = ?, updated_at = ? WHERE id = ?', enabled ? 1 : 0, now(), id)
  if (actor) {
    audit({ projectId: null, userId: actor.id, action: 'skill.toggle', objectType: 'skill', objectId: id, before: { enabled: skill.enabled }, after: { enabled } })
  }
  return skillView(get('SELECT * FROM skills WHERE id = ?', id))
}
