/**
 * Iteration specification generator.
 *
 * A deterministic template renders the snapshot; the skill selection chain can
 * replace it later (the renderer is a skill, the template is the fallback). The
 * HTML is self-contained and served with a no-script CSP. Every generated
 * version freezes its formats on disk and registers one output row per format,
 * so "输出物" can list and preview them without regenerating.
 */
import crypto from 'node:crypto'
import { all, get, run, now, uid, logEvent } from '../db.mjs'
import { STATUS_INDEX, requireAction, recordAudit } from '../core.mjs'
import { requirementQualitySummary } from '../repo.mjs'
import { groupByModule, textOf, nameOf, chapterTitle } from './spec-contract.mjs'

const TEMPLATE_VERSION = '1.0.0'
const SKILL_SLUG = 'builtin-iteration-template'
const SPEC_FORMATS = ['html', 'md', 'docx', 'pdf']

const SPEC_SKILL_CANDIDATES = ['prd-assemble', 'pmdesk-iteration-spec']

function sha256(value) {
  return crypto.createHash('sha256').update(Buffer.isBuffer(value) ? value : String(value)).digest('hex')
}

/**
 * The document skill for this project, when one is bound. The kernel can only
 * execute a skill's declared structure; model-authored text still comes from
 * the agent. Selection is recorded either way so the result is auditable.
 */
export function selectSpecSkill(projectId) {
  for (const slug of SPEC_SKILL_CANDIDATES) {
    const row = get(
      `SELECT s.slug, s.version, s.prompt_template
         FROM project_skills ps
         JOIN skills s ON s.id = ps.skill_id
        WHERE ps.project_id = ? AND s.slug = ? AND s.enabled = 1
        ORDER BY s.version DESC LIMIT 1`,
      projectId, slug,
    )
    if (row) {
      return { slug: row.slug, version: row.version, hash: sha256(row.prompt_template || `${row.slug}@${row.version}`) }
    }
  }
  return null
}

async function freezeFormats(specId, { projectId, requirementId, version, name }, options = {}) {
  const { exportIterationSpec } = await import('./spec-export.mjs')
  const { materializeIterationSpecFile } = await import('./outputs.mjs')
  const formats = {}
  for (const format of SPEC_FORMATS) {
    if (format === 'pdf' && options.pdf === false) continue
    try {
      const file = await exportIterationSpec(specId, format)
      const written = materializeIterationSpecFile({
        projectId, requirementId, specId, version, name, format, buffer: file.body,
      })
      formats[format] = {
        ok: true,
        fileName: file.fileName,
        relPath: written.relPath,
        outputId: written.id,
        bytes: Buffer.byteLength(file.body),
        sha256: sha256(file.body),
      }
    } catch (error) {
      formats[format] = { ok: false, code: error.code || 'FORMAT_FAILED', reason: error.message }
    }
  }
  return formats
}

function fail(status, message, code, details) {
  const error = new Error(message)
  error.statusCode = status
  error.code = code
  error.details = details || null
  throw error
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function estimateDays(requirement) {
  try {
    return Number(JSON.parse(requirement.priority_json || '{}').estimateDays) || 0
  } catch {
    return 0
  }
}

export function collectIterationSnapshot(iterationId) {
  const iteration = get('SELECT * FROM iterations WHERE id = ?', iterationId)
  if (!iteration) throw fail(404, '迭代不存在', 'ITERATION_NOT_FOUND')
  const requirements = all('SELECT * FROM requirements WHERE iteration_id = ? ORDER BY created_at ASC', iterationId)
  const plannedDays = requirements.reduce((sum, item) => sum + estimateDays(item), 0)
  const missing = []
  if (!iteration.goal) missing.push({ scope: 'iteration', field: 'goal', label: '迭代目标为空' })
  if (!iteration.start_date || !iteration.end_date) missing.push({ scope: 'iteration', field: 'date', label: '迭代起止日期不完整' })
  if (!Number(iteration.capacity_days)) missing.push({ scope: 'iteration', field: 'capacityDays', label: '迭代容量未设置' })
  if (!requirements.length) missing.push({ scope: 'iteration', field: 'requirements', label: '迭代还没有需求' })
  const rows = requirements.map((item) => {
    const gaps = []
    if (!estimateDays(item)) gaps.push('未估算人日')
    if (!item.owner_id) gaps.push('未指定负责人')
    if (!item.code) gaps.push('未分配编号')
    for (const gap of gaps) {
      missing.push({ scope: 'requirement', requirementId: item.id, code: item.code, title: item.title, label: gap })
    }
    const version = get(
      'SELECT version, analysis_json FROM requirement_versions WHERE requirement_id = ? ORDER BY version DESC LIMIT 1',
      item.id,
    )
    let analysis = {}
    try {
      analysis = JSON.parse(version?.analysis_json || '{}')
    } catch {
      analysis = {}
    }
    const owner = item.owner_id ? get('SELECT name FROM users WHERE id = ?', item.owner_id) : null
    return {
      id: item.id,
      code: item.code,
      title: item.title,
      status: item.status,
      statusIndex: STATUS_INDEX[item.status] ?? null,
      ownerId: item.owner_id,
      ownerName: owner ? owner.name : null,
      estimateDays: estimateDays(item),
      analysisVersion: version?.version || null,
      analysis,
      quality: requirementQualitySummary(item.id),
    }
  })
  return {
    iteration: {
      id: iteration.id,
      projectId: iteration.project_id,
      code: iteration.code,
      name: iteration.name,
      goal: iteration.goal,
      startDate: iteration.start_date,
      endDate: iteration.end_date,
      capacityDays: Number(iteration.capacity_days) || 0,
      status: iteration.status,
    },
    requirements: rows,
    plannedDays,
    missing,
  }
}

function renderMarkdown(snapshot, meta) {
  const { iteration, requirements, plannedDays, missing } = snapshot
  const lines = [
    `# 迭代说明书：${iteration.name}`,
    '',
    `- 迭代编号：${iteration.code || '-'}`,
    `- 迭代状态：${iteration.status}`,
    `- 时间范围：${iteration.startDate || '-'} ~ ${iteration.endDate || '-'}`,
    `- 容量：${iteration.capacityDays} 人日（已规划 ${plannedDays} 人日）`,
    '',
    '## 1. 迭代总览',
    '',
    iteration.goal || '（未填写）',
    '',
    '## 2. 需求范围',
    '',
    '| 编号 | 需求 | 状态 | 负责人 | 人日 |',
    '| --- | --- | --- | --- | --- |',
    ...requirements.map((item) => `| ${item.code || '-'} | ${item.title} | ${item.status} | ${item.ownerName || '-'} | ${item.estimateDays} |`),
    '',
    '## 3. 需求说明',
    '',
  ]
  requirements.forEach((item, index) => {
    lines.push(`### 3.${index + 1} ${item.code ? item.code + ' ' : ''}${item.title}`)
    lines.push('')
    lines.push(`- 状态：${item.status}`)
    lines.push(`- 负责人：${item.ownerName || '（未指定）'}`)
    lines.push(`- 计划人日：${item.estimateDays}`)
    lines.push(`- 分析版本：${item.analysisVersion ? 'v' + item.analysisVersion : '（尚未分析）'}`)
    lines.push('')
    lines.push(...analysisMarkdownSections(item))
    lines.push('')
  })
  if (!requirements.length) {
    lines.push('（暂无需求）')
    lines.push('')
  }
  lines.push('## 4. 容量与里程碑')
  lines.push('')
  lines.push(`- 规划人日：${plannedDays}`)
  lines.push(`- 容量：${iteration.capacityDays} 人日`)
  lines.push(`- 剩余：${Math.max(0, iteration.capacityDays - plannedDays)} 人日`)
  lines.push('')
  lines.push('### 缺失项与风险')
  lines.push('')
  lines.push(...(missing.length ? missing.map((item) => `- ${item.code ? item.code + ' ' : ''}${item.label}`) : ['- 无']))
  lines.push('')
  lines.push('## 5. 质量与一致性')
  lines.push('')
  if (requirements.length) {
    lines.push('| 需求 | 说明书版本 | 质检结论 | 缺失项 |')
    lines.push('| --- | --- | --- | --- |')
    for (const item of requirements) {
      const quality = item.quality || { status: 'unpublished' }
      lines.push(`| ${item.code || '-'} ${item.title} | ${quality.specVersion ? 'V' + quality.specVersion : '-'} | ${qualityLabel(quality)} | ${qualityGap(quality)} |`)
    }
  } else {
    lines.push('（暂无需求）')
  }
  lines.push('')
  lines.push(`> 由 ${meta.slug}@${meta.version} 生成，生成时间 ${now()}。`)
  lines.push('')
  return lines.join('\n')
}

function qualityLabel(quality) {
  if (!quality || quality.status === 'pass') return '通过'
  if (quality.status === 'blocked') return `需修改（${quality.blockers || 0} 项阻断）`
  if (quality.status === 'unchecked') return '未质检'
  return '未发布说明书'
}

function qualityGap(quality) {
  if (!quality || quality.status === 'pass') return '-'
  if (quality.status === 'blocked') return '修复阻断项后重新质检'
  if (quality.status === 'unchecked') return '先质检再发布'
  return '尚未发布说明书'
}

function analysisMarkdownSections(item) {
  const analysis = item.analysis || {}
  const lines = []
  if (analysis.description) lines.push('#### 业务描述', '', analysis.description, '')
  const flows = Array.isArray(analysis.flows) ? analysis.flows.filter(Boolean) : []
  if (flows.length) {
    lines.push('#### 业务流程', '')
    for (const flow of flows) lines.push(`- ${typeof flow === 'string' ? flow : flow.name || flow.title || ''}`)
    lines.push('')
  }
  const designs = Array.isArray(analysis.applicationDesigns) ? analysis.applicationDesigns : []
  if (designs.length) {
    lines.push('#### 应用功能设计', '')
    for (const design of designs) {
      lines.push(`##### ${design.name || '未命名应用'}`, '')
      if (design.summary) lines.push(design.summary, '')
      for (const group of groupByModule(design)) {
        lines.push(`**模块：${group.label}**`, '')
        if (group.functions.length) {
          lines.push('功能说明：', '')
          for (const fn of group.functions) {
            const detail = typeof fn === 'string' ? '' : textOf(fn.description || fn.detail)
            const acceptance = typeof fn === 'string' ? '' : textOf(fn.acceptance)
            lines.push(`- ${nameOf(fn)}${detail ? '：' + detail : ''}${acceptance ? '（验收：' + acceptance + '）' : ''}`)
          }
          lines.push('')
        }
        if (group.rules.length) {
          lines.push('业务规则说明：', '')
          for (const rule of group.rules) lines.push(`- ${nameOf(rule)}`)
          lines.push('')
        }
        if (group.support.length) {
          lines.push(`支撑功能说明：${group.support.map(nameOf).join('、')}`, '')
        }
      }
    }
  } else {
    const functions = Array.isArray(analysis.functions) ? analysis.functions : []
    if (functions.length) {
      lines.push('#### 功能说明', '')
      for (const fn of functions) {
        const name = typeof fn === 'string' ? fn : fn.name || fn.title || ''
        const acceptance = typeof fn === 'string' ? '' : fn.acceptance ? `（验收：${fn.acceptance}）` : ''
        lines.push(`- ${name}${acceptance}`)
      }
      lines.push('')
    }
    const rules = Array.isArray(analysis.rules) ? analysis.rules.filter(Boolean) : []
    if (rules.length) {
      lines.push('#### 业务规则说明', '')
      for (const rule of rules) lines.push(`- ${nameOf(rule)}`)
      lines.push('')
    }
  }
  const systems = Array.isArray(analysis.integrationSystems) ? analysis.integrationSystems : []
  if (systems.length) {
    lines.push('#### 集成与验收', '')
    for (const system of systems) {
      lines.push(`##### ${system.system || '未命名系统'}`, '')
      if (system.direction) lines.push(`方向：${system.direction}`, '')
      if (system.description) lines.push(system.description, '')
      for (const point of system.items || []) {
        const name = typeof point === 'string' ? point : point.name || ''
        const detail = typeof point === 'string' ? '' : point.detail || ''
        lines.push(`- ${name}${detail ? '：' + detail : ''}`)
      }
      lines.push('')
    }
  } else if (analysis.integration) {
    lines.push('#### 集成与验收', '', String(analysis.integration), '')
  }
  if (analysis.acceptance) lines.push('#### 验收口径', '', String(analysis.acceptance), '')
  if (!lines.length) lines.push('（该需求还没有分析版本，内容待补充。）', '')
  return lines
}

function functionTable(functions) {
  const rows = functions.map((fn) => `<tr><td>${escapeHtml(nameOf(fn))}</td><td>${escapeHtml(typeof fn === 'string' ? '' : textOf(fn.description || fn.detail))}</td><td>${escapeHtml(typeof fn === 'string' ? '' : textOf(fn.acceptance))}</td></tr>`).join('')
  return `<table><thead><tr><th>功能</th><th>说明</th><th>验收口径</th></tr></thead><tbody>${rows}</tbody></table>`
}

function analysisSections(item) {
  const analysis = item.analysis || {}
  const lines = []
  if (analysis.description) lines.push(`<p>${escapeHtml(analysis.description)}</p>`)
  const flows = Array.isArray(analysis.flows) ? analysis.flows.filter(Boolean) : []
  if (flows.length) {
    lines.push('<h4>业务流程</h4><ol>' + flows.map((flow) => `<li>${escapeHtml(typeof flow === 'string' ? flow : flow.name || flow.title || '')}</li>`).join('') + '</ol>')
  }
  const designs = Array.isArray(analysis.applicationDesigns) ? analysis.applicationDesigns : []
  if (designs.length) {
    lines.push('<h4>应用功能设计</h4>' + designs.map((design) => {
      const groups = groupByModule(design).map((group) => {
        const parts = [
          group.functions.length ? `<h6>功能说明</h6>${functionTable(group.functions)}` : '',
          group.rules.length ? `<h6>业务规则说明</h6><ul>${group.rules.map((rule) => `<li>${escapeHtml(nameOf(rule))}</li>`).join('')}</ul>` : '',
          group.support.length ? `<h6>支撑功能说明</h6><p>${escapeHtml(group.support.map(nameOf).join('、'))}</p>` : '',
        ].filter(Boolean).join('')
        return `<div class="module"><h5>${escapeHtml(group.label)}</h5>${parts}</div>`
      }).join('')
      return `<h5>${escapeHtml(design.name || '未命名应用')}</h5>`
        + (design.summary ? `<p>${escapeHtml(design.summary)}</p>` : '')
        + groups
    }).join(''))
  } else {
    const functions = Array.isArray(analysis.functions) ? analysis.functions : []
    if (functions.length) lines.push(`<h4>功能说明</h4>${functionTable(functions)}`)
    const rules = Array.isArray(analysis.rules) ? analysis.rules.filter(Boolean) : []
    if (rules.length) lines.push('<h4>业务规则说明</h4><ul>' + rules.map((rule) => `<li>${escapeHtml(nameOf(rule))}</li>`).join('') + '</ul>')
  }
  const systems = Array.isArray(analysis.integrationSystems) ? analysis.integrationSystems : []
  if (systems.length) {
    lines.push('<h4>集成与验收</h4>' + systems.map((system) => {
      const rows = (system.items || []).map((point) => `<tr><td>${escapeHtml(typeof point === 'string' ? point : point.name || '')}</td><td>${escapeHtml(typeof point === 'string' ? '' : point.detail || '')}</td></tr>`).join('')
      return `<h5>${escapeHtml(system.system || '未命名系统')}</h5>`
        + (system.direction || system.description
          ? `<p>${escapeHtml([system.direction ? `方向：${system.direction}` : '', system.description].filter(Boolean).join('；'))}</p>`
          : '')
        + (rows ? `<table><thead><tr><th>集成功能点</th><th>说明</th></tr></thead><tbody>${rows}</tbody></table>` : '')
    }).join(''))
  } else if (analysis.integration) {
    lines.push(`<h4>集成与验收</h4><p>${escapeHtml(analysis.integration)}</p>`)
  }
  if (analysis.acceptance) lines.push(`<h4>验收口径</h4><p>${escapeHtml(analysis.acceptance)}</p>`)
  if (!lines.length) lines.push('<p class="meta">该需求还没有分析版本，内容待补充。</p>')
  return lines.join('')
}

function renderHtml(snapshot, meta) {
  const { iteration, requirements, plannedDays, missing } = snapshot
  const rows = requirements.map((item) => (
    `<tr><td>${escapeHtml(item.code || '-')}</td><td>${escapeHtml(item.title)}</td><td>${escapeHtml(item.status)}</td><td>${escapeHtml(item.ownerName || '-')}</td><td class="num">${item.estimateDays}</td></tr>`
  )).join('')
  const missingItems = missing.length
    ? missing.map((item) => `<li>${escapeHtml(item.code ? item.code + ' ' : '')}${escapeHtml(item.label)}</li>`).join('')
    : '<li>无</li>'
  const qualityRows = requirements.map((item) => {
    const quality = item.quality || { status: 'unpublished' }
    return `<tr><td>${escapeHtml(item.code || '-')} ${escapeHtml(item.title)}</td><td>${quality.specVersion ? `V${quality.specVersion}` : '-'}</td><td>${escapeHtml(qualityLabel(quality))}</td><td>${escapeHtml(qualityGap(quality))}</td></tr>`
  }).join('')
  const chapter = (id, body) => `<section class="req-chapter" id="${id}"><h2>${chapterTitle(id, 'iteration')}</h2>${body}</section>`
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>迭代说明书：${escapeHtml(iteration.name)}</title>
<style>
:root{color-scheme:light dark}body{font-family:-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;max-width:900px;margin:40px auto;padding:0 24px;line-height:1.7}
h1{font-size:26px;margin:0 0 8px}h2{font-size:18px;margin-top:32px;border-bottom:1px solid #8884;padding-bottom:6px}
h5{font-size:14px;margin:10px 0 4px}h6{font-size:13px;margin:8px 0 4px;color:#666}
table{width:100%;border-collapse:collapse;margin-top:12px}th,td{border:1px solid #8884;padding:8px 10px;text-align:left;font-size:14px}
th{background:#8881}.num{text-align:right}.meta{color:#888;font-size:13px}ul{padding-left:20px}
.module{border-left:2px solid #8883;padding-left:10px;margin:8px 0}
</style></head><body>
<h1>迭代说明书：${escapeHtml(iteration.name)}</h1>
<p class="meta">${escapeHtml(iteration.code || '-')} · ${escapeHtml(iteration.startDate || '-')} ~ ${escapeHtml(iteration.endDate || '-')} · 容量 ${iteration.capacityDays} 人日</p>
${chapter('overview', `<p>${escapeHtml(iteration.goal || '（未填写）')}</p>`)}
${chapter('scope', `<table><thead><tr><th>编号</th><th>需求</th><th>状态</th><th>负责人</th><th>人日</th></tr></thead><tbody>${rows || '<tr><td colspan="5">暂无需求</td></tr>'}</tbody></table>`)}
${chapter('requirements', requirements.map((item) => `<section><h3>${escapeHtml(item.code || '未编号')} ${escapeHtml(item.title)}</h3>${analysisSections(item)}</section>`).join('') || '<p class="meta">暂无需求</p>')}
${chapter('capacity', `<ul><li>规划人日：${plannedDays}</li><li>容量：${iteration.capacityDays} 人日</li><li>剩余：${Math.max(0, iteration.capacityDays - plannedDays)} 人日</li></ul><h3>缺失项与风险</h3><ul>${missingItems}</ul>`)}
${chapter('quality', requirements.length
    ? `<table><thead><tr><th>需求</th><th>说明书版本</th><th>质检结论</th><th>缺失项</th></tr></thead><tbody>${qualityRows}</tbody></table>`
    : '<p class="meta">暂无需求</p>')}
<hr><p class="meta">由 ${escapeHtml(meta.slug)}@${escapeHtml(meta.version)} 生成 · ${escapeHtml(now())}</p>
</body></html>`
}

/**
 * Generate one iteration spec version: snapshot → Markdown/HTML → freeze
 * Markdown, Word, HTML and (best-effort) PDF on disk, one output row each.
 * PDF depends on a headless browser and never blocks the others.
 */
export async function generateIterationSpec(iterationId, actor, options = {}) {
  requireAction(actor?.role, 'iteration.spec.generate')
  const snapshot = collectIterationSnapshot(iterationId)
  const { iteration } = snapshot
  const skill = selectSpecSkill(iteration.projectId)
  const meta = skill
    ? { slug: skill.slug, version: String(skill.version) }
    : { slug: SKILL_SLUG, version: TEMPLATE_VERSION }
  const maxVersion = Number(get('SELECT MAX(version) AS v FROM iteration_specs WHERE iteration_id = ?', iterationId)?.v || 0)
  const version = maxVersion + 1
  const html = renderHtml(snapshot, meta)
  const markdown = renderMarkdown(snapshot, meta)
  const id = uid('ISP-')
  const source = { ...snapshot, skillSelection: skill ? { slug: skill.slug, version: skill.version, hash: skill.hash } : null }
  run(
    `INSERT INTO iteration_specs (id, project_id, iteration_id, version, mode, status, html, markdown, source_json,
      requirement_count, missing_json, stale, stale_reason, created_by, created_at, updated_at,
      skill_slug, skill_version, template_hash)
     VALUES (?,?,?,?,?, 'draft', ?,?,?,?,?,0,NULL,?,?,?,?,?,?)`,
    id, iteration.projectId, iterationId, version, skill ? 'skill' : 'template', html, markdown, JSON.stringify(source),
    snapshot.requirements.length, JSON.stringify(snapshot.missing), actor?.id || null, now(), now(),
    meta.slug, meta.version, skill ? skill.hash : TEMPLATE_VERSION,
  )
  if (options.freezeFormats !== false) {
    const lead = snapshot.requirements.find((item) => item.id) || null
    const formats = await freezeFormats(id, {
      projectId: iteration.projectId,
      requirementId: lead ? lead.id : null,
      version,
      name: iteration.name,
    }, { pdf: options.pdf !== false })
    run('UPDATE iteration_specs SET formats_json = ?, updated_at = ? WHERE id = ?', JSON.stringify(formats), now(), id)
  }
  logEvent({
    projectId: iteration.projectId, requirementId: null, type: 'iteration-spec-generated',
    message: `迭代说明书 v${version} 已生成`, payload: { iterationId, version, missing: snapshot.missing.length, skill: meta.slug },
    actorId: actor?.id || null,
  })
  recordAudit({ user: actor, projectId: iteration.projectId }, 'iteration.spec.generate', 'iteration_spec', id, null,
    { iterationId, version, missing: snapshot.missing.length, skill: meta.slug })
  return specView(get('SELECT * FROM iteration_specs WHERE id = ?', id))
}

export function specView(row) {
  if (!row) return null
  let formats = {}
  try {
    formats = row.formats_json ? JSON.parse(row.formats_json) : {}
  } catch {
    formats = {}
  }
  return {
    id: row.id,
    projectId: row.project_id,
    iterationId: row.iteration_id,
    version: row.version,
    mode: row.mode,
    status: row.status,
    requirementCount: row.requirement_count,
    missing: row.missing_json ? JSON.parse(row.missing_json) : [],
    formats,
    stale: Boolean(row.stale),
    staleReason: row.stale_reason,
    skillSlug: row.skill_slug,
    skillVersion: row.skill_version,
    publishedAt: row.published_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at || row.created_at,
  }
}

export function publishIterationSpec(specId, actor) {
  requireAction(actor?.role, 'iteration.spec.publish')
  const row = get('SELECT * FROM iteration_specs WHERE id = ?', specId)
  if (!row) throw fail(404, '迭代说明书不存在', 'ITERATION_SPEC_NOT_FOUND')
  if (row.status === 'published') throw fail(409, '迭代说明书已发布', 'ITERATION_SPEC_PUBLISHED')
  const missing = row.missing_json ? JSON.parse(row.missing_json) : []
  let formats = {}
  try {
    formats = row.formats_json ? JSON.parse(row.formats_json) : {}
  } catch {
    formats = {}
  }
  if (Object.keys(formats).length) {
    for (const format of ['html', 'md']) {
      if (!formats[format] || !formats[format].ok) {
        missing.push({ scope: 'format', field: format, label: `缺少 ${format.toUpperCase()} 版说明书` })
      }
    }
  }
  for (const item of all('SELECT id, code, title FROM requirements WHERE iteration_id = ? ORDER BY created_at ASC', row.iteration_id)) {
    const quality = requirementQualitySummary(item.id)
    if (quality.status === 'pass') continue
    const label = quality.status === 'unchecked'
      ? '说明书尚未质检'
      : quality.status === 'blocked'
        ? `说明书质检未通过（${quality.blockers || 0} 项阻断）`
        : '尚未发布说明书'
    missing.push({ scope: 'quality', requirementId: item.id, code: item.code, title: item.title, label })
  }
  if (missing.length) {
    throw fail(409, '迭代说明书存在缺失项，补齐后才能发布', 'ITERATION_SPEC_INCOMPLETE', { missing })
  }
  run("UPDATE iteration_specs SET status = 'published', published_at = ?, updated_at = ? WHERE id = ?",
    now(), now(), specId)
  logEvent({
    projectId: row.project_id, type: 'iteration-spec-published',
    message: `迭代说明书 v${row.version} 已发布`, payload: { iterationId: row.iteration_id, specId },
    actorId: actor?.id || null,
  })
  recordAudit({ user: actor, projectId: row.project_id }, 'iteration.spec.publish', 'iteration_spec', specId,
    { status: row.status }, { status: 'published' })
  return specView(get('SELECT * FROM iteration_specs WHERE id = ?', specId))
}

export function iterationSpecContent(specId) {
  const row = get('SELECT * FROM iteration_specs WHERE id = ?', specId)
  if (!row) throw fail(404, '迭代说明书不存在', 'ITERATION_SPEC_NOT_FOUND')
  return row
}

export function latestPublishedSpec(iterationId) {
  return get("SELECT * FROM iteration_specs WHERE iteration_id = ? AND status = 'published' ORDER BY version DESC LIMIT 1", iterationId)
}

export function markIterationSpecsStale(iterationId, reason) {
  run(
    "UPDATE iteration_specs SET stale = 1, stale_reason = ?, updated_at = ? WHERE iteration_id = ? AND status = 'published'",
    reason, now(), iterationId,
  )
}
