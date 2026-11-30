/**
 * Iteration specification generator.
 *
 * A deterministic template (D5): the same iteration snapshot always renders the
 * same document, so publishing is an auditable act rather than a model output.
 * The HTML is self-contained and served with a no-script CSP.
 */
import { all, get, run, now, uid, logEvent } from '../db.mjs'
import { STATUS_INDEX, requireAction, recordAudit } from '../core.mjs'

const TEMPLATE_VERSION = '1.0.0'
const SKILL_SLUG = 'builtin-iteration-template'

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
    return {
      id: item.id,
      code: item.code,
      title: item.title,
      status: item.status,
      statusIndex: STATUS_INDEX[item.status] ?? null,
      ownerId: item.owner_id,
      estimateDays: estimateDays(item),
      analysisVersion: version?.version || null,
      analysis,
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

function renderMarkdown(snapshot) {
  const { iteration, requirements, plannedDays, missing } = snapshot
  const lines = [
    `# 迭代说明书：${iteration.name}`,
    '',
    `- 迭代编号：${iteration.code || '-'}`,
    `- 迭代状态：${iteration.status}`,
    `- 时间范围：${iteration.startDate || '-'} ~ ${iteration.endDate || '-'}`,
    `- 容量：${iteration.capacityDays} 人日（已规划 ${plannedDays} 人日）`,
    '',
    '## 1. 迭代目标',
    '',
    iteration.goal || '（未填写）',
    '',
    '## 2. 需求范围',
    '',
    '| 编号 | 需求 | 状态 | 负责人 | 人日 |',
    '| --- | --- | --- | --- | --- |',
    ...requirements.map((item) => `| ${item.code || '-'} | ${item.title} | ${item.status} | ${item.ownerId || '-'} | ${item.estimateDays} |`),
    '',
    '## 3. 容量与里程碑',
    '',
    `- 规划人日：${plannedDays}`,
    `- 容量：${iteration.capacityDays} 人日`,
    `- 剩余：${Math.max(0, iteration.capacityDays - plannedDays)} 人日`,
    '',
    '## 4. 缺失项与风险',
    '',
    ...(missing.length ? missing.map((item) => `- ${item.code ? item.code + ' ' : ''}${item.label}`) : ['- 无']),
    '',
    `> 由内置模板 ${SKILL_SLUG}@${TEMPLATE_VERSION} 生成，生成时间 ${now()}。`,
    '',
  ]
  return lines.join('\n')
}


function analysisSections(item) {
  const analysis = item.analysis || {}
  const lines = []
  if (analysis.description) lines.push(`<p>${escapeHtml(analysis.description)}</p>`)
  const flows = Array.isArray(analysis.flows) ? analysis.flows.filter(Boolean) : []
  if (flows.length) {
    lines.push('<h4>业务流程</h4><ol>' + flows.map((flow) => `<li>${escapeHtml(flow)}</li>`).join('') + '</ol>')
  }
  const functions = Array.isArray(analysis.functions) ? analysis.functions : []
  if (functions.length) {
    lines.push('<h4>功能清单</h4><table><thead><tr><th>功能</th><th>验收口径</th></tr></thead><tbody>'
      + functions.map((fn) => `<tr><td>${escapeHtml(typeof fn === 'string' ? fn : fn.name || '')}</td><td>${escapeHtml(typeof fn === 'string' ? '' : fn.acceptance || '')}</td></tr>`).join('')
      + '</tbody></table>')
  }
  const rules = Array.isArray(analysis.rules) ? analysis.rules.filter(Boolean) : []
  if (rules.length) {
    lines.push('<h4>业务规则</h4><ul>' + rules.map((rule) => `<li>${escapeHtml(typeof rule === 'string' ? rule : rule.text || rule.name || '')}</li>`).join('') + '</ul>')
  }
  if (analysis.integration) lines.push('<h4>集成说明</h4><p>' + escapeHtml(analysis.integration) + '</p>')
  if (!lines.length) lines.push('<p class="meta">该需求还没有分析版本，内容待补充。</p>')
  return lines.join('')
}

function renderHtml(snapshot) {
  const { iteration, requirements, plannedDays, missing } = snapshot
  const rows = requirements.map((item) => (
    `<tr><td>${escapeHtml(item.code || '-')}</td><td>${escapeHtml(item.title)}</td><td>${escapeHtml(item.status)}</td><td>${escapeHtml(item.ownerId || '-')}</td><td class="num">${item.estimateDays}</td></tr>`
  )).join('')
  const missingItems = missing.length
    ? missing.map((item) => `<li>${escapeHtml(item.code ? item.code + ' ' : '')}${escapeHtml(item.label)}</li>`).join('')
    : '<li>无</li>'
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>迭代说明书：${escapeHtml(iteration.name)}</title>
<style>
:root{color-scheme:light dark}body{font-family:-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;max-width:900px;margin:40px auto;padding:0 24px;line-height:1.7}
h1{font-size:26px;margin:0 0 8px}h2{font-size:18px;margin-top:32px;border-bottom:1px solid #8884;padding-bottom:6px}
table{width:100%;border-collapse:collapse;margin-top:12px}th,td{border:1px solid #8884;padding:8px 10px;text-align:left;font-size:14px}
th{background:#8881}.num{text-align:right}.meta{color:#888;font-size:13px}ul{padding-left:20px}
</style></head><body>
<h1>迭代说明书：${escapeHtml(iteration.name)}</h1>
<p class="meta">${escapeHtml(iteration.code || '-')} · ${escapeHtml(iteration.startDate || '-')} ~ ${escapeHtml(iteration.endDate || '-')} · 容量 ${iteration.capacityDays} 人日</p>
<h2>1. 迭代目标</h2><p>${escapeHtml(iteration.goal || '（未填写）')}</p>
<h2>2. 需求范围</h2>
<table><thead><tr><th>编号</th><th>需求</th><th>状态</th><th>负责人</th><th>人日</th></tr></thead><tbody>${rows || '<tr><td colspan="5">暂无需求</td></tr>'}</tbody></table>
<h2>3. 需求说明</h2>
${requirements.map((item) => `<section><h3>${escapeHtml(item.code || '未编号')} ${escapeHtml(item.title)}</h3>${analysisSections(item)}</section>`).join('') || '<p class="meta">暂无需求</p>'}
<h2>4. 容量与里程碑</h2>
<ul><li>规划人日：${plannedDays}</li><li>容量：${iteration.capacityDays} 人日</li><li>剩余：${Math.max(0, iteration.capacityDays - plannedDays)} 人日</li></ul>
<h2>5. 缺失项与风险</h2><ul>${missingItems}</ul>
<hr><p class="meta">由内置模板 ${escapeHtml(SKILL_SLUG)}@${TEMPLATE_VERSION} 生成 · ${escapeHtml(now())}</p>
</body></html>`
}

export function generateIterationSpec(iterationId, actor) {
  requireAction(actor?.role, 'iteration.spec.generate')
  const snapshot = collectIterationSnapshot(iterationId)
  const { iteration } = snapshot
  const maxVersion = Number(get('SELECT MAX(version) AS v FROM iteration_specs WHERE iteration_id = ?', iterationId)?.v || 0)
  const version = maxVersion + 1
  const html = renderHtml(snapshot)
  const markdown = renderMarkdown(snapshot)
  const id = uid('ISP-')
  run(
    `INSERT INTO iteration_specs (id, project_id, iteration_id, version, mode, status, html, markdown, source_json,
      requirement_count, missing_json, stale, stale_reason, created_by, created_at, updated_at,
      skill_slug, skill_version, template_hash)
     VALUES (?,?,?,?, 'template', 'draft', ?,?,?,?,?,0,NULL,?,?,?,?,?,?)`,
    id, iteration.projectId, iterationId, version, html, markdown, JSON.stringify(snapshot),
    snapshot.requirements.length, JSON.stringify(snapshot.missing), actor?.id || null, now(), now(),
    SKILL_SLUG, TEMPLATE_VERSION, TEMPLATE_VERSION,
  )
  logEvent({
    projectId: iteration.projectId, requirementId: null, type: 'iteration-spec-generated',
    message: `迭代说明书 v${version} 已生成`, payload: { iterationId, version, missing: snapshot.missing.length },
    actorId: actor?.id || null,
  })
  recordAudit({ user: actor, projectId: iteration.projectId }, 'iteration.spec.generate', 'iteration_spec', id, null,
    { iterationId, version, missing: snapshot.missing.length })
  return specView(get('SELECT * FROM iteration_specs WHERE id = ?', id))
}

export function specView(row) {
  if (!row) return null
  return {
    id: row.id,
    projectId: row.project_id,
    iterationId: row.iteration_id,
    version: row.version,
    mode: row.mode,
    status: row.status,
    requirementCount: row.requirement_count,
    missing: row.missing_json ? JSON.parse(row.missing_json) : [],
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
  if (missing.length) {
    throw fail(409, '迭代说明书存在缺失项，补齐后才能发布', 'ITERATION_SPEC_INCOMPLETE', { missing })
  }
  run("UPDATE iteration_specs SET status = 'published', mode = 'published', published_at = ?, updated_at = ? WHERE id = ?",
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
