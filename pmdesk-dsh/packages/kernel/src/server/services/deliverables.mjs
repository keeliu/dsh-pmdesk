/**
 * Deliverables are a read model over everything the workbench produces.
 *
 * There is no separate "deliverable" write path: analysis versions, prototypes,
 * specs, flowcharts, iteration specs and exported files stay owned by their
 * domains. This module only projects them into one list, one detail view and one
 * export/download pipeline.
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { all, get, run, now, uid, dataRoot, logEvent } from '../db.mjs'
import { requireAction, recordAudit, STATUS_INDEX } from '../core.mjs'
import { projectRoot } from './skills.mjs'

export const DELIVERABLE_KINDS = [
  { kind: 'clarification', label: '澄清纪要' },
  { kind: 'analysis', label: '需求分析' },
  { kind: 'prototype', label: '原型' },
  { kind: 'spec', label: '需求说明书' },
  { kind: 'flowchart', label: '流程图' },
  { kind: 'iteration-spec', label: '迭代说明书' },
  { kind: 'export', label: '导出文件' },
]

const KIND_LABELS = Object.fromEntries(DELIVERABLE_KINDS.map((item) => [item.kind, item.label]))

function fail(status, message, code, details) {
  const error = new Error(message)
  error.statusCode = status
  error.code = code
  error.details = details || null
  throw error
}

function requirementInfo(requirementId, cache) {
  if (!requirementId) return null
  if (cache.has(requirementId)) return cache.get(requirementId)
  const row = get('SELECT id, code, title, project_id, iteration_id FROM requirements WHERE id = ?', requirementId)
  cache.set(requirementId, row || null)
  return row || null
}

function iterationInfo(iterationId, cache) {
  if (!iterationId) return null
  if (cache.has(iterationId)) return cache.get(iterationId)
  const row = get('SELECT id, code, name FROM iterations WHERE id = ?', iterationId)
  cache.set(iterationId, row || null)
  return row || null
}

function baseItem(kind, row, cache) {
  const requirement = requirementInfo(row.requirement_id, cache)
  const iteration = iterationInfo(row.iteration_id || requirement?.iteration_id, cache)
  return {
    id: row.id,
    kind,
    kindLabel: KIND_LABELS[kind] || kind,
    title: row.title || requirement?.title || row.file_name || '',
    requirementId: row.requirement_id || requirement?.id || null,
    requirementCode: requirement?.code || null,
    requirementTitle: requirement?.title || null,
    projectId: row.project_id,
    iterationId: row.iteration_id || requirement?.iteration_id || null,
    iterationCode: iteration?.code || null,
    iterationName: iteration?.name || null,
    version: row.version ?? null,
    status: row.status || null,
    stale: row.stale ? Boolean(row.stale) : false,
    staleReason: row.stale_reason || null,
    format: row.format || (kind === 'analysis' ? 'json' : 'html'),
    size: row.size ?? null,
    sha256: row.sha256 || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at || row.created_at,
  }
}

export function listDeliverables(projectId, { kind, keyword = '', requirementId, iterationId, limit = 20, offset = 0 } = {}) {
  const cache = new Map()
  const items = []
  const requirementClause = requirementId ? ' AND requirement_id = ?' : ''
  const requirementArgs = requirementId ? [requirementId] : []

  if (!kind || kind === 'clarification') {
    const rows = all(
      `SELECT * FROM requirements WHERE project_id = ? AND clarification_json IS NOT NULL AND clarification_json <> '{}' ${requirementId ? ' AND id = ?' : ''} ORDER BY updated_at DESC LIMIT 200`,
      projectId, ...requirementArgs,
    )
    for (const row of rows) {
      items.push(baseItem('clarification', {
        id: row.id, requirement_id: row.id, title: row.title, project_id: row.project_id,
        version: null, status: row.status, created_at: row.created_at, updated_at: row.updated_at,
      }, cache))
    }
  }
  if (!kind || kind === 'analysis') {
    const rows = all(
      `SELECT rv.*, r.project_id, r.title FROM requirement_versions rv JOIN requirements r ON r.id = rv.requirement_id
       WHERE r.project_id = ?${requirementClause} ORDER BY rv.created_at DESC LIMIT 200`, projectId, ...requirementArgs,
    )
    for (const row of rows) items.push(baseItem('analysis', { ...row, title: `${row.title} · 分析 v${row.version}` }, cache))
  }
  if (!kind || kind === 'prototype') {
    const rows = all(
      `SELECT p.*, r.project_id, r.title FROM prototypes p JOIN requirements r ON r.id = p.requirement_id
       WHERE r.project_id = ?${requirementClause} ORDER BY p.created_at DESC LIMIT 200`, projectId, ...requirementArgs,
    )
    for (const row of rows) items.push(baseItem('prototype', { ...row, title: `${row.title} · 原型 v${row.version}`, format: 'json' }, cache))
  }
  if (!kind || kind === 'spec') {
    const rows = all(
      `SELECT s.*, r.project_id, r.title FROM specs s JOIN requirements r ON r.id = s.requirement_id
       WHERE r.project_id = ?${requirementClause} ORDER BY s.created_at DESC LIMIT 200`, projectId, ...requirementArgs,
    )
    for (const row of rows) items.push(baseItem('spec', { ...row, title: `${row.title} · 说明书 v${row.version}` }, cache))
  }
  if (!kind || kind === 'flowchart') {
    const rows = all(
      `SELECT f.*, r.project_id, r.title FROM flowcharts f JOIN requirements r ON r.id = f.requirement_id
       WHERE r.project_id = ?${requirementClause} ORDER BY f.created_at DESC LIMIT 200`, projectId, ...requirementArgs,
    )
    for (const row of rows) items.push(baseItem('flowchart', { ...row, title: `${row.title} · 流程图`, format: 'html' }, cache))
  }
  if (!kind || kind === 'iteration-spec') {
    const iterationClause = iterationId ? ' AND iteration_id = ?' : ''
    const iterationArgs = iterationId ? [iterationId] : []
    const rows = all(`SELECT * FROM iteration_specs WHERE project_id = ?${iterationClause} ORDER BY created_at DESC LIMIT 200`, projectId, ...iterationArgs)
    for (const row of rows) {
      const iteration = iterationInfo(row.iteration_id, cache)
      items.push(baseItem('iteration-spec', {
        ...row, title: `${iteration?.name || '迭代'} · 迭代说明书 v${row.version}`, requirement_id: null,
      }, cache))
    }
  }
  if (!kind || kind === 'export') {
    const rows = all(`SELECT * FROM exports WHERE project_id = ? ORDER BY created_at DESC LIMIT 200`, projectId)
    for (const row of rows) {
      items.push(baseItem('export', {
        ...row, title: row.title || row.file_name || '导出文件', requirement_id: row.requirement_id,
        iteration_id: row.iteration_id, version: null,
      }, cache))
    }
  }

  let filtered = items
  if (keyword) {
    const needle = String(keyword).toLowerCase()
    filtered = filtered.filter((item) => [item.title, item.requirementCode, item.requirementTitle, item.iterationName, item.kindLabel]
      .filter(Boolean).some((value) => String(value).toLowerCase().includes(needle)))
  }
  filtered.sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)))
  const total = filtered.length
  const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 100)
  const safeOffset = Math.max(Number(offset) || 0, 0)
  return { total, limit: safeLimit, offset: safeOffset, items: filtered.slice(safeOffset, safeOffset + safeLimit), kinds: DELIVERABLE_KINDS }
}

export function deliverablesSummary(projectId) {
  const counts = {}
  for (const { kind } of DELIVERABLE_KINDS) {
    counts[kind] = listDeliverables(projectId, { kind, limit: 1 }).total
  }
  const lastExport = get("SELECT * FROM exports WHERE project_id = ? AND status = 'ready' ORDER BY created_at DESC LIMIT 1", projectId)
  return {
    total: Object.values(counts).reduce((sum, value) => sum + value, 0),
    counts,
    kinds: DELIVERABLE_KINDS,
    lastExport: lastExport ? { id: lastExport.id, title: lastExport.title, format: lastExport.format, createdAt: lastExport.created_at } : null,
  }
}

export function deliverableDetail(projectId, kind, id) {
  const cache = new Map()
  if (kind === 'clarification') {
    const row = get('SELECT * FROM requirements WHERE id = ? AND project_id = ?', id, projectId)
    if (!row) throw fail(404, '交付物不存在', 'DELIVERABLE_NOT_FOUND')
    const item = baseItem('clarification', {
      id: row.id, requirement_id: row.id, title: row.title, project_id: row.project_id, status: row.status,
      created_at: row.created_at, updated_at: row.updated_at,
    }, cache)
    return {
      item,
      preview: {
        type: 'json',
        data: {
          clarification: row.clarification_json ? JSON.parse(row.clarification_json) : {},
          source: row.source_json ? JSON.parse(row.source_json) : {},
          requester: row.requester_json ? JSON.parse(row.requester_json) : null,
        },
      },
    }
  }
  if (kind === 'analysis') {
    const row = get(
      'SELECT rv.*, r.project_id, r.title, r.code FROM requirement_versions rv JOIN requirements r ON r.id = rv.requirement_id WHERE rv.id = ? AND r.project_id = ?',
      id, projectId,
    )
    if (!row) throw fail(404, '交付物不存在', 'DELIVERABLE_NOT_FOUND')
    return {
      item: baseItem('analysis', { ...row, requirement_id: row.requirement_id, title: `${row.title} · 分析 v${row.version}` }, cache),
      preview: { type: 'json', data: row.analysis_json ? JSON.parse(row.analysis_json) : {} },
    }
  }
  if (kind === 'prototype') {
    const row = get(
      'SELECT p.*, r.project_id, r.title FROM prototypes p JOIN requirements r ON r.id = p.requirement_id WHERE p.id = ? AND r.project_id = ?',
      id, projectId,
    )
    if (!row) throw fail(404, '交付物不存在', 'DELIVERABLE_NOT_FOUND')
    const pages = row.pages_json ? JSON.parse(row.pages_json) : []
    return {
      item: baseItem('prototype', { ...row, requirement_id: row.requirement_id, title: `${row.title} · 原型 v${row.version}`, format: 'json' }, cache),
      preview: {
        type: 'pages',
        pages: pages.map((page) => ({ name: page.name || page.id || '页面', components: (page.components || []).length })),
        summary: { pageCount: pages.length, analysisVersion: row.analysis_version },
      },
    }
  }
  if (kind === 'spec') {
    const row = get(
      'SELECT s.*, r.project_id, r.title FROM specs s JOIN requirements r ON r.id = s.requirement_id WHERE s.id = ? AND r.project_id = ?',
      id, projectId,
    )
    if (!row) throw fail(404, '交付物不存在', 'DELIVERABLE_NOT_FOUND')
    return {
      item: baseItem('spec', { ...row, requirement_id: row.requirement_id, title: `${row.title} · 说明书 v${row.version}` }, cache),
      preview: { type: 'markdown', content: row.markdown || '', htmlUrl: `/specs/${row.id}/html` },
    }
  }
  if (kind === 'flowchart') {
    const row = get(
      'SELECT f.*, r.project_id, r.title FROM flowcharts f JOIN requirements r ON r.id = f.requirement_id WHERE f.id = ? AND r.project_id = ?',
      id, projectId,
    )
    if (!row) throw fail(404, '交付物不存在', 'DELIVERABLE_NOT_FOUND')
    return {
      item: baseItem('flowchart', { ...row, requirement_id: row.requirement_id, title: `${row.title} · 流程图`, format: 'html' }, cache),
      preview: { type: 'html', url: `/flowcharts/${row.id}/html`, renderer: row.renderer },
    }
  }
  if (kind === 'iteration-spec') {
    const row = get('SELECT * FROM iteration_specs WHERE id = ? AND project_id = ?', id, projectId)
    if (!row) throw fail(404, '交付物不存在', 'DELIVERABLE_NOT_FOUND')
    return {
      item: baseItem('iteration-spec', { ...row, title: `迭代说明书 v${row.version}`, requirement_id: null }, cache),
      preview: { type: 'markdown', content: row.markdown || '', htmlUrl: `/iteration-specs/${row.id}/html` },
    }
  }
  if (kind === 'export') {
    const row = get('SELECT * FROM exports WHERE id = ? AND project_id = ?', id, projectId)
    if (!row) throw fail(404, '交付物不存在', 'DELIVERABLE_NOT_FOUND')
    return {
      item: baseItem('export', { ...row, title: row.title || row.file_name, version: null }, cache),
      preview: { type: 'file', contentType: row.format, size: row.size, sha256: row.sha256, downloadUrl: `/exports/${row.id}/download` },
    }
  }
  throw fail(400, `未知交付物类型：${kind}`, 'DELIVERABLE_KIND_UNKNOWN')
}

function safeName(value) {
  return String(value || 'deliverable')
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 80)
    .replace(/^-|-$/g, '') || 'deliverable'
}

function exportContent(projectId, kind, id) {
  const detail = deliverableDetail(projectId, kind, id)
  const code = detail.item.requirementCode || detail.item.iterationCode || id
  if (kind === 'spec' || kind === 'iteration-spec') {
    return { base: `${code}-${kind}-v${detail.item.version}`, markdown: detail.preview.content, html: null }
  }
  if (kind === 'flowchart') {
    const row = get('SELECT * FROM flowcharts WHERE id = ?', id)
    return { base: `${code}-flowchart`, html: row.html }
  }
  if (kind === 'analysis') {
    return { base: `${code}-analysis-v${detail.item.version}`, json: detail.preview.data }
  }
  if (kind === 'prototype') {
    const row = get('SELECT * FROM prototypes WHERE id = ?', id)
    return { base: `${code}-prototype-v${detail.item.version}`, json: { version: row.version, pages: row.pages_json ? JSON.parse(row.pages_json) : [] } }
  }
  if (kind === 'clarification') {
    return { base: `${code}-clarification`, json: detail.preview.data }
  }
  throw fail(400, `该交付物类型不支持导出：${kind}`, 'DELIVERABLE_EXPORT_UNSUPPORTED')
}

export function exportDeliverable(projectId, kind, id, { format = 'markdown' } = {}, actor) {
  requireAction(actor?.role, 'deliverable.export')
  const detail = deliverableDetail(projectId, kind, id)
  const payload = exportContent(projectId, kind, id)
  let extension
  let content
  if (format === 'html') {
    if (payload.html) {
      extension = 'html'
      content = payload.html
    } else if (payload.markdown !== undefined) {
      extension = 'html'
      content = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${detail.item.title}</title></head><body><pre style="white-space:pre-wrap;font-family:inherit">${String(payload.markdown).replace(/&/g, '&amp;').replace(/</g, '&lt;')}</pre></body></html>`
    } else {
      throw fail(400, '该交付物不能导出为 HTML', 'DELIVERABLE_FORMAT_UNSUPPORTED')
    }
  } else if (format === 'json') {
    extension = 'json'
    content = JSON.stringify(payload.json ?? { markdown: payload.markdown, html: payload.html }, null, 2)
  } else {
    if (payload.markdown === undefined) throw fail(400, '该交付物不能导出为 Markdown', 'DELIVERABLE_FORMAT_UNSUPPORTED')
    extension = 'md'
    content = payload.markdown
  }
  const exportsDir = path.join(projectRoot(projectId), 'exports')
  fs.mkdirSync(exportsDir, { recursive: true })
  const fileName = `${safeName(payload.base)}-${Date.now().toString(36)}.${extension}`
  const filePath = path.join(exportsDir, fileName)
  fs.writeFileSync(filePath, content, 'utf8')
  const sha256 = crypto.createHash('sha256').update(content).digest('hex')
  const idValue = uid('EXP-')
  run(
    `INSERT INTO exports (id, project_id, user_id, type, format, scope_json, created_at, title, kind,
      requirement_id, iteration_id, file_path, size, sha256, status, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'ready',?)`,
    idValue, projectId, actor?.id || null, kind, extension, JSON.stringify({ kind, id, format }),
    now(), detail.item.title, kind, detail.item.requirementId || null, detail.item.iterationId || null,
    filePath, Buffer.byteLength(content), sha256, now(),
  )
  logEvent({
    projectId, requirementId: detail.item.requirementId || null, type: 'deliverable-exported',
    message: `已导出${detail.item.kindLabel}：${fileName}`, payload: { kind, id, format: extension, sha256 },
    actorId: actor?.id || null,
  })
  recordAudit({ user: actor, projectId }, 'deliverable.export', 'export', idValue, null,
    { kind, id, format: extension, sha256 })
  return {
    export: {
      id: idValue,
      kind,
      format: extension,
      title: detail.item.title,
      filePath,
      fileName,
      size: Buffer.byteLength(content),
      sha256,
      downloadUrl: `/exports/${idValue}/download`,
    },
  }
}

export function downloadExport(exportId, projectId) {
  const row = get('SELECT * FROM exports WHERE id = ?', exportId)
  if (!row) throw fail(404, '导出文件不存在', 'EXPORT_NOT_FOUND')
  if (projectId && row.project_id !== projectId) throw fail(404, '导出文件不存在', 'EXPORT_NOT_FOUND')
  if (row.status !== 'ready') throw fail(409, '导出文件尚未就绪', 'EXPORT_NOT_READY')
  if (!row.file_path || !fs.existsSync(row.file_path)) throw fail(404, '导出文件已丢失', 'EXPORT_FILE_MISSING')
  const content = fs.readFileSync(row.file_path)
  const sha256 = crypto.createHash('sha256').update(content).digest('hex')
  if (row.sha256 && sha256 !== row.sha256) throw fail(409, '导出文件校验失败', 'EXPORT_SHA_MISMATCH')
  const fileName = path.basename(row.file_path)
  return {
    fileName,
    size: content.length,
    sha256,
    headers: {
      'content-type': row.format === 'json' ? 'application/json; charset=utf-8' : (row.format === 'html' ? 'text/html; charset=utf-8' : 'text/markdown; charset=utf-8'),
      'content-disposition': `attachment; filename="${encodeURIComponent(fileName)}"`,
      'x-checksum-sha256': sha256,
    },
    body: content,
  }
}

export function deliverableHtmlUrl(kind, id) {
  return kind === 'spec' ? `/specs/${id}/html` : `/iteration-specs/${id}/html`
}

export function flowchartContent(flowchartId) {
  const row = get('SELECT * FROM flowcharts WHERE id = ?', flowchartId)
  if (!row) throw fail(404, '流程图不存在', 'FLOWCHART_NOT_FOUND')
  return row
}

export function deliverableStatusLabel(status) {
  const index = STATUS_INDEX[status]
  return index === undefined ? status : status
}
