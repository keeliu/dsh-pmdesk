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
import { legacyWorkspaceRoot, projectWorkspaceRoot } from './workspace.mjs'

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
  'pmdesk-baseline': ['analysis'],
  'prd-analysis': ['analysis'],
  'prd-visuals': ['analysis'],
  'archify': ['analysis', 'prototype'],
  'prd-design-spec': ['analysis', 'prototype'],
  'prd-prototype': ['prototype'],
  'prd-quality': ['review'],
  'prd-assemble': ['spec'],
  'page-annotator': ['prototype', 'review', 'spec'],
}
const SEED_DIR_NAME = 'seed'
const SEED_PACK_RE = /^qoder-prd-skill-pack-v(\d+(?:\.\d+)*)\.zip$/i
const SEED_PACK_DEFAULT_NAME = 'qoder-prd-skill-pack'

/** Numeric segment comparison: 1.4.0 > 1.3.1, 1.3.10 > 1.3.9. */
export function compareVersions(a, b) {
  const left = String(a || '').split('.').map((part) => Number.parseInt(part, 10) || 0)
  const right = String(b || '').split('.').map((part) => Number.parseInt(part, 10) || 0)
  const length = Math.max(left.length, right.length)
  for (let index = 0; index < length; index += 1) {
    const diff = (left[index] || 0) - (right[index] || 0)
    if (diff) return diff
  }
  return 0
}

function seedDirs() {
  const dirs = []
  let cursor = __dirname
  // Walk up so the path still resolves when the package is linked into a profile
  // (pnpm copies the package into node_modules).
  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = path.join(cursor, SEED_DIR_NAME)
    if (fs.existsSync(candidate)) dirs.push(candidate)
    const parent = path.dirname(cursor)
    if (parent === cursor) break
    cursor = parent
  }
  const fallback = path.resolve(__dirname, '../../../../../seed')
  if (fs.existsSync(fallback) && !dirs.includes(fallback)) dirs.push(fallback)
  return dirs
}

function versionFromName(name) {
  const match = SEED_PACK_RE.exec(String(name || ''))
  return match ? match[1] : null
}

function seedCandidates() {
  if (process.env.PMDESK_SEED_ZIP) {
    const file = process.env.PMDESK_SEED_ZIP
    return fs.existsSync(file) ? [{ path: file, version: versionFromName(path.basename(file)) }] : []
  }
  const found = new Map()
  for (const dir of seedDirs()) {
    for (const name of fs.readdirSync(dir)) {
      const match = SEED_PACK_RE.exec(name)
      if (!match) continue
      const file = path.join(dir, name)
      if (fs.existsSync(file)) found.set(file, match[1])
    }
  }
  return [...found.entries()]
    .map(([file, version]) => ({ path: file, version }))
    .sort((a, b) => compareVersions(b.version, a.version))
}

/** Highest-versioned seed pack, or the conventional path when none exists. */
export function seedZipPath() {
  const [best] = seedCandidates()
  return best ? best.path : path.resolve(__dirname, '../../../../../seed', `${SEED_PACK_DEFAULT_NAME}-v1.5.0.zip`)
}

let seedManifestCache = null

/** Pack name/version/skill list from the seed zip manifest (cached by file signature). */
export function readSeedManifest(file) {
  const stat = fs.statSync(file)
  const key = `${file}:${stat.size}:${Math.round(stat.mtimeMs)}`
  if (seedManifestCache && seedManifestCache.key === key) return seedManifestCache.value
  const files = readZip(fs.readFileSync(file)).filter((entry) => !entry.directory)
  const roots = new Set(files.map((entry) => String(entry.name).split('/')[0]))
  const rootPrefix = roots.size === 1 && files.every((entry) => String(entry.name).includes('/'))
    ? `${[...roots][0]}/`
    : ''
  const entry = files.find((item) => /^manifest\.json$/i.test(
    item.name.startsWith(rootPrefix) ? item.name.slice(rootPrefix.length) : item.name,
  ))
  let manifest = null
  if (entry) {
    try {
      manifest = JSON.parse(entry.data.toString('utf8'))
    } catch {
      manifest = null
    }
  }
  const value = {
    file,
    name: String(manifest?.name || SEED_PACK_DEFAULT_NAME),
    version: String(manifest?.version || versionFromName(path.basename(file)) || '0.0.0'),
    skillSlugs: Array.isArray(manifest?.skills)
      ? manifest.skills.map((item) => String(item.name || '').toLowerCase()).filter(Boolean)
      : [],
  }
  seedManifestCache = { key, value }
  return value
}

export function seedPackInfo() {
  const [best] = seedCandidates()
  if (!best) return null
  try {
    return readSeedManifest(best.path)
  } catch {
    return { file: best.path, name: SEED_PACK_DEFAULT_NAME, version: best.version, skillSlugs: [] }
  }
}

/** Pack versions for Settings: library max vs seed manifest. */
export function skillPackSummary() {
  const info = seedPackInfo()
  const name = info ? info.name : SEED_PACK_DEFAULT_NAME
  const rows = all('SELECT version FROM skills WHERE pack = ? AND is_builtin = 0', name)
  const current = rows.map((row) => row.version).sort(compareVersions).pop() || null
  const seedVersion = info ? info.version : null
  return {
    name,
    version: current,
    seedVersion,
    seedFile: info ? info.file : null,
    stale: Boolean(seedVersion && (!current || compareVersions(current, seedVersion) < 0)),
  }
}

function fail(status, message, code) {
  const error = new Error(message)
  error.statusCode = status
  error.code = code
  throw error
}

export function projectRoot(projectId) {
  if (!/^[A-Za-z0-9_-]+$/.test(String(projectId || ''))) throw fail(400, '项目编号不合法', 'PROJECT_ID_INVALID')
  return projectWorkspaceRoot(projectId)
}

/** Where sessions ran before the workspace switch; kept for migration only. */
export function legacyProjectRoot(projectId) {
  if (!/^[A-Za-z0-9_-]+$/.test(String(projectId || ''))) throw fail(400, '项目编号不合法', 'PROJECT_ID_INVALID')
  return legacyWorkspaceRoot(projectId)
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

/**
 * Import a skill pack. `mode: 'upgrade'` only overwrites seed-pack skills below
 * the incoming version; builtin rows, other packs and equal/newer versions are
 * left untouched so a seed upgrade can never downgrade manual imports.
 */
export function importSkillPack(buffer, { fileName = 'skills.zip', actor, mode = 'install' } = {}) {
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
  let rootReady = false
  const prepareRoot = () => {
    if (rootReady) return
    fs.rmSync(root, { recursive: true, force: true })
    fs.mkdirSync(root, { recursive: true })
    rootReady = true
  }

  const manifestSkills = new Map(
    Array.isArray(manifest?.skills)
      ? manifest.skills.map((item) => [String(item.name || '').toLowerCase(), item])
      : [],
  )
  const imported = []
  const skipped = []
  for (const [slug, skillFilesOfSlug] of skillFiles) {
    const existing = get('SELECT * FROM skills WHERE slug = ? ORDER BY created_at DESC LIMIT 1', slug)
    if (mode === 'upgrade' && existing) {
      const samePack = (existing.pack || '') === packName
      const notOlder = compareVersions(existing.version, packVersion) >= 0
      if (existing.is_builtin || !samePack || notOlder) {
        skipped.push(slug)
        continue
      }
    }
    const skillMarkdown = skillFilesOfSlug.find((file) => file.relative === 'SKILL.md')
    if (!skillMarkdown) {
      throw fail(400, `技能 ${slug} 缺少 SKILL.md`, 'SKILL_MARKDOWN_MISSING')
    }
    prepareRoot()
    const destination = path.join(root, 'skills', slug)
    for (const file of skillFilesOfSlug) {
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
        fileCount: skillFilesOfSlug.length,
        whenToUse: parsed.attributes.whenToUse || '',
      },
    })
    imported.push(skillView(row))
  }

  if (imported.length === 0) {
    return { pack: { name: packName, version: packVersion }, skills: [], skipped, mode, root: null }
  }

  run(
    'INSERT INTO skill_imports (id, pack_name, pack_version, file_name, file_size, skill_count, detail_json, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    uid('IMP-'), packName, packVersion, fileName, buffer.length || 0, imported.length,
    JSON.stringify({ mode, skills: imported.map((item) => item.slug), skipped }), actor?.id || '', now(),
  )
  if (actor) {
    audit({
      projectId: null,
      userId: actor.id,
      action: 'skill.import',
      objectType: 'skill_pack',
      objectId: `${packName}@${packVersion}`,
      before: null,
      after: { packName, packVersion, mode, skills: imported.map((item) => item.slug), skipped },
    })
  }
  return { pack: { name: packName, version: packVersion }, skills: imported, skipped, mode, root }
}

/** Re-copy every bound skill into its project so .dsh/skills matches the library. */
export function materializeBoundProjects() {
  const ids = all('SELECT DISTINCT project_id FROM project_skills').map((row) => row.project_id)
  const projects = []
  const failed = []
  for (const projectId of ids) {
    try {
      materializeProject(projectId)
      projects.push(projectId)
    } catch (error) {
      failed.push({ projectId, error: error && error.message ? error.message : String(error) })
    }
  }
  return { projects, failed }
}

/**
 * A seed upgrade may introduce new skills. Give every project that already has
 * bindings the new default-bound skills, without touching existing bindings.
 */
function bindNewSkillsToBoundProjects(importedSkills) {
  const projects = all('SELECT DISTINCT project_id FROM project_skills').map((row) => row.project_id)
  let bound = 0
  for (const skill of importedSkills) {
    const stages = DEFAULT_STAGE_BINDINGS[skill.slug] || (Array.isArray(skill.stages) ? skill.stages : [])
    if (!stages.length) continue
    for (const projectId of projects) {
      if (get('SELECT id FROM project_skills WHERE project_id = ? AND skill_id = ?', projectId, skill.id)) continue
      run(
        'INSERT INTO project_skills (id, project_id, skill_id, source_type, stages_json, enabled, created_by, created_at, updated_at) VALUES (?,?,?,?,?,1,?,?,?)',
        uid('PSK-'), projectId, skill.id, 'builtin', JSON.stringify(stages), 'U-SYSTEM', now(), now(),
      )
      bound += 1
    }
  }
  return bound
}

function cleanupOldPackDirs(packName, targetVersion) {
  const base = path.join(dataRoot, 'skill-packs')
  if (!fs.existsSync(base)) return []
  const safeName = String(packName || '').replace(/[^A-Za-z0-9._-]/g, '-').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(`^${safeName}@(.+)$`)
  const removed = []
  for (const name of fs.readdirSync(base)) {
    const match = pattern.exec(name)
    if (!match) continue
    if (compareVersions(match[1], targetVersion) >= 0) continue
    const dir = path.join(base, name)
    // A row still pointing here means the directory is in use; keep it.
    if (get('SELECT id FROM skills WHERE resource_dir LIKE ? LIMIT 1', `${dir}%`)) continue
    try {
      fs.rmSync(dir, { recursive: true, force: true })
      removed.push(name)
    } catch {
      /* best effort */
    }
  }
  return removed
}

/**
 * Skills the kernel owns directly (not shipped in the seed zip). They are
 * inserted once, so re-importing a pack or editing bindings never duplicates
 * them. Pack 1.4.0 added `pmdesk-baseline`; existing installs pick it up on the
 * next boot without a data migration.
 */
export const BUILTIN_SKILL_VERSION = '1.5.0'
const BUILTIN_PACK_NAME = 'qoder-prd-skill-pack'

export const BUILTIN_SKILLS = [
  {
    slug: 'pmdesk-baseline',
    name: '产品基线梳理',
    description: '从已登记的历史文档、功能清单、操作手册与源代码梳理应用已实现功能，逐条记录来源，草稿确认后才成为正式基线。',
    stages: ['analysis'],
    content: [
      '只记录已实现的功能；规划、待办与宣传口径不得写入正式基线。',
      '每条功能必须带来源：文件与章节、代码路径或截图区域；无来源只能列为「待核实」。',
      '产出永远是草稿，人工确认后才成为正式基线；未确认草稿不参与需求引用。',
      '重新梳理生成新版本，不覆盖历史版本；确认时仍为「待核实」的条目不得进入正式基线。',
    ].join('\n'),
  },
  {
    slug: 'pmdesk-wiki',
    name: 'Wiki 编译',
    description: '把源文档编译成带逐条引用的 Wiki 页面草稿：12 类页面类型、引用与来源哈希校验，草稿落盘后由人工发布，发布前不进入检索与问答。',
    stages: [],
    content: [
      '先读编译任务（pmdesk_kb op=jobs）与源文档（op=sources），只编译任务范围内的源。',
      '页面类型从封闭清单选（overview/module/feature/process/rule/integration/term/role/design-spec/faq/decision/unverified）。',
      '每条页面至少一条来源引用（citations[].source 为源文档 relPath 或 page:<页面id>），正文结论必须能在引用中找到。',
      '草稿用 publish_wiki_pages 提案落盘（jobId 关联编译任务），人工确认后才发布；不要声称已发布。',
      '引用源哈希与现状不一致的页面先标 stale，用 request_wiki_compile 发起增量重编译。',
    ].join('\n'),
  },
  {
    slug: 'pmdesk-memory',
    name: '记忆事实',
    description: '把会话中确认的事实整理为结构化候选记忆（范围、类型、陈述、来源与引用原话），以 propose_memory_facts 提案写入待确认事实，等待用户逐条确认。',
    stages: [],
    content: [
      '先用 pmdesk_query kind=facts 与 kind=memory 读取现有事实与记忆文档，避免重复与冲突。',
      '事实字段用封闭清单：scope（project/product/user）、kind、factType、statement、subject/predicate/object、confidence、source。',
      '会话来源必须带 sessionId 与 messageId 或 turnId，quote 必须是消息原文逐字连续子串；拿不到原文不编造。',
      '只能提交 proposed 状态候选事实，绝不直接确认；确认由用户在记忆确认台逐条决策。',
      '「已实现」需要需求/基线/代码/手册证据，规划与草稿内容只能写假设或待核实。',
    ].join('\n'),
  },
]

export function ensureBuiltinSkills() {
  let added = 0
  for (const skill of BUILTIN_SKILLS) {
    if (get('SELECT id FROM skills WHERE slug = ?', skill.slug)) continue
    run(
      `INSERT INTO skills (id, slug, name, version, description, stage, stages_json, content, pack, pack_version,
        resource_dir, metadata_json, source, enabled, is_builtin, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,1,1,?,?)`,
      uid('SKL-'), skill.slug, skill.name, BUILTIN_SKILL_VERSION, skill.description, skill.stages[0] || '',
      JSON.stringify(skill.stages), skill.content, BUILTIN_PACK_NAME, BUILTIN_SKILL_VERSION, '',
      JSON.stringify({ whenToUse: '' }), 'builtin', now(), now(),
    )
    added += 1
  }
  return added
}

/**
 * Seed the library and keep it at the shipped pack version. Only rows that came
 * from the same seed pack and are below its manifest version are upgraded; the
 * upgrade re-materializes every bound project and removes stale pack folders.
 */
export function ensureSeedSkills() {
  if (process.env.PMDESK_SKIP_SEED === '1') return { imported: false, count: 0, skipped: true }
  const builtinAdded = ensureBuiltinSkills()
  const info = seedPackInfo()
  if (!info) return { imported: false, count: 0, missing: seedCandidates().length ? null : seedZipPath(), builtinAdded }
  const rows = all('SELECT slug, version FROM skills WHERE pack = ? AND is_builtin = 0', info.name)
  const bySlug = new Map(rows.map((row) => [row.slug, row.version]))
  const outdated = info.skillSlugs.length
    ? info.skillSlugs.filter((slug) => !bySlug.has(slug) || compareVersions(bySlug.get(slug), info.version) < 0)
    : rows.filter((row) => compareVersions(row.version, info.version) < 0).map((row) => row.slug)
  if (!outdated.length && rows.length) {
    return { imported: false, stale: false, count: rows.length, builtinAdded }
  }
  let buffer
  try {
    buffer = fs.readFileSync(info.file)
  } catch (error) {
    return { imported: false, count: rows.length, error: error && error.message ? error.message : String(error), builtinAdded }
  }
  try {
    const result = importSkillPack(buffer, { fileName: path.basename(info.file), mode: 'upgrade' })
    const bound = result.skills.length ? bindNewSkillsToBoundProjects(result.skills) : 0
    const materialize = result.skills.length ? materializeBoundProjects() : { projects: [], failed: [] }
    const cleaned = result.skills.length ? cleanupOldPackDirs(info.name, info.version) : []
    return {
      imported: result.skills.length > 0,
      upgraded: result.skills.length > 0,
      count: result.skills.length,
      upgradedSlugs: result.skills.map((item) => item.slug),
      skipped: result.skipped,
      bound,
      materialize,
      cleaned,
      pack: { name: info.name, version: info.version },
      builtinAdded,
    }
  } catch (error) {
    return { imported: false, count: rows.length, error: error && error.message ? error.message : String(error), builtinAdded }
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
