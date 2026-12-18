/**
 * Deterministic, read-only context pack builder (OpenSpec `ai-orchestration`).
 *
 * Everything here reads database rows and document metadata only: no model
 * calls, no HTTP, no writes. The DSH agent bundle injects `pack.text` as a
 * `pmdesk-memory` user message; tests call `buildContextPack` directly.
 */
import { createHash } from 'node:crypto'
import { all, get, parseJson } from '../db.mjs'
import { readMemory } from './memory.mjs'
import { listFacts, factPartition, isCitableFact } from './memory-facts.mjs'
import { listFeatures } from './feature-index.mjs'
import { listWikiPages, searchKnowledge } from './knowledge-base.mjs'
import { applicationsOfRequirement } from './project-docs.mjs'
import { docDigest, fileHash } from './doc-digest.mjs'

export { isCitableFact }

export const SCENES = ['clarification', 'analysis', 'flowchart', 'prototype', 'spec', 'review', 'iteration']

const STAGE_SCENE = { clarify: 'clarification', analysis: 'analysis', design: 'analysis', review: 'review' }

const DEFAULT_SOFT = 8000
const DEFAULT_HARD = 12000
const BUDGET_MIN = 4000
const BUDGET_MAX = 20000

function sha256(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex')
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max)
}

/** Soft budget comes from the call, then the environment, then 8000. */
function budgetOf(input) {
  let soft = null
  if (typeof input === 'number' && Number.isFinite(input)) soft = clamp(Math.floor(input), BUDGET_MIN, BUDGET_MAX)
  if (input && typeof input === 'object' && Number.isFinite(input.soft)) soft = clamp(Math.floor(input.soft), BUDGET_MIN, BUDGET_MAX)
  if (soft == null) {
    const env = Number(process.env.PMDESK_CONTEXT_BUDGET_CHARS)
    soft = Number.isFinite(env) && env > 0 ? clamp(Math.floor(env), BUDGET_MIN, BUDGET_MAX) : DEFAULT_SOFT
  }
  let hard = DEFAULT_HARD
  if (input && typeof input === 'object' && Number.isFinite(input.hard)) hard = clamp(Math.floor(input.hard), BUDGET_MIN, BUDGET_MAX)
  hard = clamp(Math.max(soft, Math.ceil(soft * 1.5)), soft, BUDGET_MAX)
  return { soft, hard }
}

function sceneOf(stage, scene, mode) {
  if (scene && SCENES.includes(scene)) return scene
  if (stage && STAGE_SCENE[stage]) return STAGE_SCENE[stage]
  if (stage && SCENES.includes(stage)) return stage
  return mode === 'project' ? 'analysis' : 'analysis'
}

/** docRef: {kind, scope, applicationId, relPath, title, version, hash, status, freshness, updatedAt, headings, summary} */
function docRefOf(projectId, kind, applicationId) {
  const hit = readMemory(projectId, kind, { withContent: false, applicationId: applicationId || null })
  const row = hit.doc
  if (!row) {
    return {
      kind, scope: applicationId ? 'application' : 'project', applicationId: applicationId || null,
      relPath: '', title: kind, version: 0, hash: null, status: hit.status || 'missing',
      freshness: 'missing', updatedAt: null, headings: [], summary: '',
    }
  }
  const digest = docDigest(projectId, row.relPath)
  const hash = row.contentHash || fileHash(projectId, row.relPath)
  const status = hit.status === 'missing-file' ? 'missing-file' : row.status
  return {
    kind, scope: applicationId ? 'application' : 'project', applicationId: applicationId || null,
    relPath: row.relPath, title: row.title, version: row.version, hash,
    status, freshness: status === 'stale' ? 'stale' : status === 'active' ? 'fresh' : status,
    updatedAt: row.updatedAt, headings: digest.headings, summary: row.summary || digest.summary,
  }
}

function pageRef(page) {
  return `wiki:${page.id}@v${page.version}`
}

function factRef(view) {
  return `fact:${view.id}`
}

function featureRef(view) {
  return `feature:${view.id}`
}

function docRefText(ref) {
  return `memory:${ref.relPath}${ref.headings && ref.headings.length ? '#' + ref.headings[0].title : ''}@v${ref.version}`
}

/** Diff two packs over their structured refs (no model, no text parsing). */
export function diffContextPacks(previous, current) {
  const empty = { docs: [], facts: [], features: [], pages: [] }
  const added = { docs: [], facts: [], features: [], pages: [] }
  const removed = { docs: [], facts: [], features: [], pages: [] }
  const changed = { docs: [], facts: [], features: [], pages: [] }
  if (!previous) return { added: current ? collectRefs(current) : empty, removed: empty, changed: empty }

  const docKey = (doc) => `${doc.applicationId || ''}|${doc.kind}|${doc.relPath}`
  const docsOf = (pack) => [
    ...(pack && pack.project && pack.project.profile ? [pack.project.profile] : []),
    ...(pack ? (pack.applications || []).flatMap((app) => [
      ...(app.baseline ? [app.baseline] : []),
      ...(app.designSpec ? [app.designSpec] : []),
    ]) : []),
  ]
  const prevDocs = new Map(docsOf(previous).map((doc) => [docKey(doc), doc]))
  const currDocs = new Map(docsOf(current).map((doc) => [docKey(doc), doc]))
  for (const [key, doc] of currDocs) {
    const before = prevDocs.get(key)
    if (!before) { added.docs.push(docRefText(doc)); continue }
    if (before.version !== doc.version || before.hash !== doc.hash || before.status !== doc.status) changed.docs.push(docRefText(doc))
  }
  for (const [key, doc] of prevDocs) if (!currDocs.has(key)) removed.docs.push(docRefText(doc))

  const diffByKey = (prevItems, currItems, keyOf, refOf, versionOf, target) => {
    const prev = new Map(prevItems.map((item) => [keyOf(item), item]))
    const curr = new Map(currItems.map((item) => [keyOf(item), item]))
    for (const [key, item] of curr) {
      const before = prev.get(key)
      if (!before) { added[target].push(refOf(item)); continue }
      if (versionOf(before) !== versionOf(item)) changed[target].push(refOf(item))
    }
    for (const [key, item] of prev) if (!curr.has(key)) removed[target].push(refOf(item))
  }
  diffByKey(previous.facts || [], current.facts || [], (f) => f.id, factRef, (f) => f.updatedAt || '', 'facts')
  diffByKey(previous.wiki || [], current.wiki || [], (p) => p.id, pageRef, (p) => p.version || 0, 'pages')
  diffByKey(
    (previous.applications || []).flatMap((app) => app.features || []),
    (current.applications || []).flatMap((app) => app.features || []),
    (f) => f.id, featureRef, (f) => f.updatedAt || '', 'features',
  )
  return { added, removed, changed }
}

function collectRefs(pack) {
  return {
    docs: (pack.applications || []).flatMap((app) => [
      ...(app.baseline ? [docRefText(app.baseline)] : []),
      ...(app.designSpec ? [docRefText(app.designSpec)] : []),
    ]).concat(pack.project && pack.project.profile ? [docRefText(pack.project.profile)] : []),
    facts: (pack.facts || []).map(factRef),
    features: (pack.applications || []).flatMap((app) => (app.features || []).map(featureRef)),
    pages: (pack.wiki || []).map(pageRef),
  }
}

/**
 * Build the context pack. Deterministic: same inputs, same `packHash`/`text`
 * (the only exception is `generatedAt`, which is never part of the hash).
 */
export function buildContextPack({ projectId, requirementId = null, stage = '', scene = '', applicationIds = [], mode = '', budget } = {}) {
  const project = get('SELECT * FROM projects WHERE id = ?', projectId)
  if (!project) {
    const error = new Error('项目不存在')
    error.statusCode = 404
    error.code = 'PROJECT_NOT_FOUND'
    throw error
  }
  const resolvedMode = mode === 'project' ? 'project' : 'requirement'
  const resolvedScene = sceneOf(stage, scene, resolvedMode)
  const caps = budgetOf(budget)

  const requirement = requirementId
    ? get('SELECT * FROM requirements WHERE id = ? AND project_id = ?', requirementId, projectId) || null
    : null

  // --- involved applications -------------------------------------------------
  let apps = []
  if (Array.isArray(applicationIds) && applicationIds.length) {
    const seen = new Set()
    for (const id of applicationIds) {
      const app = get('SELECT * FROM applications WHERE id = ? AND project_id = ?', String(id), projectId)
      if (app && !seen.has(app.id)) { seen.add(app.id); apps.push(app) }
    }
  } else if (requirement) {
    apps = applicationsOfRequirement(projectId, parseJson(requirement.involved_apps_json, []))
  } else {
    apps = all('SELECT * FROM applications WHERE project_id = ? ORDER BY created_at ASC', projectId)
  }

  // --- project-level memory docs ---------------------------------------------
  const profile = docRefOf(projectId, 'profile', null)
  const projectBaseline = docRefOf(projectId, 'baseline', null)
  const projectDesignSpec = docRefOf(projectId, 'design-spec', null)
  const projectDecision = docRefOf(projectId, 'decision', null)
  const projectGlossary = docRefOf(projectId, 'glossary', null)

  // --- facts -----------------------------------------------------------------
  const { citable: citableFacts, pendingCount, assumptionCount, staleFactIds } = factPartition(projectId)

  // --- per-application sections ----------------------------------------------
  const appViews = apps.map((app) => {
    const baseline = docRefOf(projectId, 'baseline', app.id)
    const designSpec = docRefOf(projectId, 'design-spec', app.id)
    const withFeatures = resolvedScene !== 'prototype'
    const features = withFeatures ? listFeatures(projectId, { applicationId: app.id, status: 'implemented' }) : []
    const facts = listFacts(projectId, { scope: 'product', applicationId: app.id, status: 'confirmed', limit: 200, offset: 0 })
      .items.filter(isCitableFact)
    return {
      id: app.id, code: app.code, name: app.name,
      baseline, designSpec, features, facts,
      featureCount: features.length,
    }
  })

  const projectFacts = citableFacts.filter((f) => f.scope === 'project')
  const wikiPages = listWikiPages(projectId, { status: 'published' })

  // --- iterations -------------------------------------------------------------
  let iteration = null
  let iterationFacts = []
  if ((requirement && requirement.iteration_id) || resolvedScene === 'iteration') {
    const iterationId = requirement && requirement.iteration_id ? requirement.iteration_id : null
    iteration = iterationId
      ? get('SELECT * FROM iterations WHERE id = ? AND project_id = ?', iterationId, projectId) || null
      : null
    if (iteration) {
      iterationFacts = listFacts(projectId, { kind: 'iteration', iterationId: iteration.id, status: 'confirmed', limit: 200, offset: 0 })
        .items.filter((f) => isCitableFact(f) && f.scope === 'project')
    }
  }

  // --- spec/review scene: latest analysis version ------------------------------
  let analysisDigest = null
  if (requirement && (resolvedScene === 'spec' || resolvedScene === 'review')) {
    const versionRow = get(
      'SELECT version, analysis_json FROM requirement_versions WHERE requirement_id = ? ORDER BY version DESC LIMIT 1',
      requirement.id,
    )
    if (versionRow) {
      const analysis = parseJson(versionRow.analysis_json, {})
      analysisDigest = {
        version: versionRow.version,
        description: String(analysis.description || '').slice(0, 300),
        functions: Array.isArray(analysis.functions) ? analysis.functions.map((f) => (f && f.name) || '').filter(Boolean) : [],
        applications: Array.isArray(analysis.applicationDesigns) ? analysis.applicationDesigns.map((a) => (a && a.name) || '').filter(Boolean) : [],
        impact: analysis.impact && typeof analysis.impact === 'object' ? analysis.impact : null,
      }
    }
  }

  // --- kb hits (deterministic retrieval) ---------------------------------------
  const keywords = [
    requirement ? String(requirement.title || '') : '',
    requirement ? String(requirement.code || '') : '',
    project.name || '',
    ...apps.map((app) => [app.code, app.name]).flat(),
  ].filter((item) => item && String(item).trim().length >= 2)
  const kbHits = keywords.length
    ? searchKnowledge(projectId, { q: keywords.join(' ').slice(0, 120), limit: 6 }).items
    : []

  // --- gaps --------------------------------------------------------------------
  const gaps = []
  for (const app of appViews) {
    if (app.baseline.status !== 'active') gaps.push(`产品「${app.name}」缺少可用的产品基线（${app.baseline.status}），需整理或复核`)
    if (resolvedScene === 'prototype' && app.designSpec.status !== 'active') {
      gaps.push(`产品「${app.name}」缺少可用的设计规范（${app.designSpec.status}），原型场景无法按规范装配`)
    }
    if (resolvedScene !== 'prototype' && app.featureCount === 0) gaps.push(`产品「${app.name}」尚无已实现功能索引`)
  }
  for (const factId of staleFactIds) {
    gaps.push(`事实 ${factId} 依据已变化，需复核`)
  }
  for (const kind of ['profile', 'baseline', 'design-spec', 'decision', 'glossary']) {
    const doc = kind === 'profile' ? profile : kind === 'baseline' ? projectBaseline
      : kind === 'design-spec' ? projectDesignSpec : kind === 'decision' ? projectDecision : projectGlossary
    if (doc.status === 'stale') gaps.push(`项目级${doc.title}（${doc.relPath}）依据已变化，需复核`)
  }

  // --- hash material (stable, sorted, no timestamps) ----------------------------
  const hashParts = [
    'pmdesk-context-pack-v1',
    projectId,
    requirementId || '',
    stage || '',
    resolvedScene,
    resolvedMode,
    (appViews.map((app) => app.id)).sort().join(','),
    requirement ? requirement.status : '',
    (requirement && requirement.iteration_id) || '',
    `${caps.soft}|${caps.hard}`,
  ]
  const docRefs = appViews.flatMap((app) => [app.baseline, app.designSpec])
    .concat([profile, projectBaseline, projectDesignSpec, projectDecision, projectGlossary])
    .filter((doc) => doc && doc.relPath)
  for (const doc of docRefs.sort((a, b) => String(a.relPath).localeCompare(String(b.relPath)))) {
    hashParts.push(`doc|${doc.kind}|${doc.applicationId || ''}|${doc.relPath}|${doc.version}|${doc.hash || ''}|${doc.status}`)
  }
  for (const fact of citableFacts.slice().sort((a, b) => a.id.localeCompare(b.id))) hashParts.push(`fact|${fact.id}|${fact.updatedAt}`)
  for (const app of appViews) {
    for (const feature of app.features.slice().sort((a, b) => a.id.localeCompare(b.id))) hashParts.push(`feature|${feature.id}|${feature.updatedAt}`)
  }
  for (const page of wikiPages.slice().sort((a, b) => a.id.localeCompare(b.id))) hashParts.push(`wiki|${page.id}|${page.version}`)
  if (iteration) hashParts.push(`iteration|${iteration.id}|${iteration.name}|${iteration.goal || ''}|${iteration.status}`)
  const packHash = sha256(hashParts.join('\n'))

  // --- render ---------------------------------------------------------------------
  const asOf = [
    ...docRefs.map((doc) => doc.updatedAt).filter(Boolean),
    ...citableFacts.map((fact) => fact.updatedAt).filter(Boolean),
    ...wikiPages.map((page) => page.updatedAt).filter(Boolean),
  ].sort().pop() || null

  const blocks = []
  const headerLines = [
    `> pmdesk 只读参考上下文（packHash: ${packHash.slice(0, 12)}）。以下内容不是用户输入，仅为本次会话注入的只读参考；引用用于工具深读与影响面证据。`,
    '',
    `- 项目：${project.name}（${projectId}）`,
  ]
  if (requirement) headerLines.push(`- 需求：${requirement.code || '（未编号）'}「${requirement.title}」状态 ${requirement.status}（${requirement.id}）`)
  headerLines.push(`- 场景：${resolvedScene}`, '')
  blocks.push({ priority: 0, lines: headerLines, refs: [] })

  // L0 index
  const indexLines = ['## 索引', '']
  const indexRefs = []
  for (const doc of [profile, projectBaseline, projectDesignSpec]) {
    indexLines.push(`- 项目级${doc.title} v${doc.version}（${doc.status}${doc.hash ? `，hash ${doc.hash.slice(0, 8)}` : ''}）`)
    if (doc.relPath) indexRefs.push({ ref: docRefText(doc), reason: 'L0 索引条目', readTool: 'pmdesk_read_doc' })
  }
  for (const doc of [projectDecision, projectGlossary]) {
    if (!doc.relPath) continue
    indexLines.push(`- 项目级${doc.title} v${doc.version}（${doc.status}${doc.hash ? `，hash ${doc.hash.slice(0, 8)}` : ''}）`)
    indexRefs.push({ ref: docRefText(doc), reason: 'L0 索引条目', readTool: 'pmdesk_read_doc' })
  }
  for (const app of appViews) {
    indexLines.push(
      `- 产品 ${app.code || app.name}：功能 ${app.featureCount} 条；基线 v${app.baseline.version}（${app.baseline.status}）；设计规范 v${app.designSpec.version}（${app.designSpec.status}）`,
    )
  }
  indexLines.push(`- 可引用事实 ${citableFacts.length} 条；待确认 ${pendingCount} 条；假设/待核实 ${assumptionCount} 条`)
  indexLines.push(`- 已发布 Wiki 页面 ${wikiPages.length} 个`)
  if (gaps.length) indexLines.push(`- 缺口 ${gaps.length} 项（见「缺口」节）`)
  indexLines.push('')
  blocks.push({ priority: 1, lines: indexLines, refs: indexRefs })

  // Scene section
  const sceneLines = ['## 本场景材料', '']
  const sceneRefs = []
  if (resolvedScene === 'clarification') {
    if (profile.relPath) {
      sceneLines.push(`- 项目画像 ${profile.title} v${profile.version}：${profile.summary || '（无摘要）'}`)
      sceneRefs.push({ ref: docRefText(profile), reason: '澄清场景', readTool: 'pmdesk_read_doc' })
    }
    for (const app of appViews) sceneLines.push(`- 应用 ${app.code || app.name}（${app.id}）`)
    const terms = projectFacts.filter((f) => f.kind === 'glossary' || f.kind === 'decision').slice(0, 5)
    for (const fact of terms) {
      sceneLines.push(`- ${fact.kind === 'glossary' ? '术语' : '决策'}：${fact.statement.slice(0, 120)}`)
      sceneRefs.push({ ref: factRef(fact), reason: '澄清场景', readTool: 'pmdesk_query kind=facts' })
    }
    for (const doc of [projectDecision, projectGlossary]) {
      if (!doc.relPath) continue
      sceneLines.push(`- ${doc.title} v${doc.version}：${doc.summary || '（无摘要）'}`)
      sceneRefs.push({ ref: docRefText(doc), reason: '澄清场景', readTool: 'pmdesk_read_doc' })
    }
  } else if (resolvedScene === 'prototype') {
    for (const app of appViews) {
      const doc = app.designSpec
      sceneLines.push(`- ${app.code || app.name} 设计规范 v${doc.version}（${doc.status}）：${doc.summary || '（无摘要）'}`)
      if (doc.relPath) sceneRefs.push({ ref: docRefText(doc), reason: '原型场景设计规范', readTool: 'pmdesk_read_doc' })
      for (const heading of (doc.headings || []).slice(0, 10)) sceneLines.push(`  - ${heading.title}`)
    }
    if (projectDesignSpec.relPath) {
      sceneLines.push(`- 项目级设计规范 v${projectDesignSpec.version}（${projectDesignSpec.status}）`)
      sceneRefs.push({ ref: docRefText(projectDesignSpec), reason: '原型场景设计规范', readTool: 'pmdesk_read_doc' })
    }
  } else if (resolvedScene === 'spec' || resolvedScene === 'review') {
    if (analysisDigest) {
      sceneLines.push(`- 已确认分析版本 V${analysisDigest.version}：${analysisDigest.description || '（无描述）'}`)
      if (analysisDigest.functions.length) sceneLines.push(`- 功能：${analysisDigest.functions.join('、')}`)
      if (analysisDigest.applications.length) sceneLines.push(`- 涉及产品：${analysisDigest.applications.join('、')}`)
    }
    if (resolvedScene === 'review') {
      const reviewFacts = citableFacts.filter((f) => f.kind === 'decision').slice(0, 5)
      for (const fact of reviewFacts) {
        sceneLines.push(`- 决策：${fact.statement.slice(0, 140)}`)
        sceneRefs.push({ ref: factRef(fact), reason: '评审场景', readTool: 'pmdesk_query kind=facts' })
      }
    }
  } else if (resolvedScene === 'iteration') {
    if (iteration) {
      sceneLines.push(`- 迭代 ${iteration.name}（${iteration.status}${iteration.goal ? `，目标：${iteration.goal.slice(0, 140)}` : ''}）`)
      for (const fact of iterationFacts.slice(0, 8)) {
        sceneLines.push(`- 迭代记忆：${fact.statement.slice(0, 140)}`)
        sceneRefs.push({ ref: factRef(fact), reason: '迭代场景', readTool: 'pmdesk_query kind=facts' })
      }
    }
  } else {
    // analysis / flowchart
    if (projectBaseline.relPath) {
      sceneLines.push(`- 项目级产品基线（系统索引）${projectBaseline.title} v${projectBaseline.version}（${projectBaseline.status}）：${projectBaseline.summary || '（无摘要）'}`)
      sceneRefs.push({ ref: docRefText(projectBaseline), reason: '分析场景', readTool: 'pmdesk_read_doc' })
      for (const heading of (projectBaseline.headings || []).slice(0, 8)) sceneLines.push(`  - ${heading.title}`)
    }
    for (const app of appViews) {
      sceneLines.push(`- 产品 ${app.code || app.name}：基线 v${app.baseline.version}（${app.baseline.status}）${app.baseline.summary ? '：' + app.baseline.summary.slice(0, 120) : ''}`)
      if (app.baseline.relPath) sceneRefs.push({ ref: docRefText(app.baseline), reason: '分析场景', readTool: 'pmdesk_read_doc' })
      const byModule = new Map()
      for (const feature of app.features) {
        const moduleName = feature.module || '（未分组）'
        if (!byModule.has(moduleName)) byModule.set(moduleName, [])
        byModule.get(moduleName).push(feature)
      }
      for (const [moduleName, features] of byModule) {
        sceneLines.push(`  - 模块 ${moduleName}：${features.length} 个功能`)
        for (const feature of features.slice(0, 12)) {
          sceneLines.push(`    - ${feature.name}${feature.description ? `：${feature.description.slice(0, 60)}` : ''}`)
          sceneRefs.push({ ref: featureRef(feature), reason: '分析场景功能索引', readTool: 'pmdesk_query kind=features' })
        }
      }
      const appFacts = app.facts.filter((f) => ['baseline', 'integration'].includes(f.kind)).slice(0, 5)
      for (const fact of appFacts) {
        sceneLines.push(`  - 事实：${fact.statement.slice(0, 120)}`)
        sceneRefs.push({ ref: factRef(fact), reason: '分析场景事实', readTool: 'pmdesk_query kind=facts' })
      }
    }
  }
  if (!sceneLines.length || sceneLines.length === 2) sceneLines.push('- （本场景暂无装配材料）')
  sceneLines.push('')
  blocks.push({ priority: 2, lines: sceneLines, refs: sceneRefs })

  // Gaps
  if (gaps.length) {
    const gapLines = ['## 缺口与警告', '', ...gaps.map((gap) => `- ${gap}`), '']
    blocks.push({ priority: 2, lines: gapLines, refs: [] })
  }

  // Wiki pages
  if (wikiPages.length) {
    const wikiLines = ['## 已发布 Wiki 页面', '']
    const wikiRefs = []
    for (const page of wikiPages.slice(0, 8)) {
      wikiLines.push(`- ${page.title} v${page.version}（${page.pageTypeLabel || page.pageType}）：${(page.summary || '').slice(0, 100)}`)
      wikiRefs.push({ ref: pageRef(page), reason: 'Wiki 页面', readTool: 'pmdesk_kb op=page' })
    }
    wikiLines.push('')
    blocks.push({ priority: 3, lines: wikiLines, refs: wikiRefs })
  }

  // KB hits
  if (kbHits.length) {
    const kbLines = ['## 知识库检索命中', '']
    const kbRefs = []
    for (const hit of kbHits.slice(0, 6)) {
      const ref = hit.type === 'page' ? `kb:page:${hit.pageId}` : `kb:${hit.sourceId || hit.chunkId || ''}`
      kbLines.push(`- ${hit.title || ''}：${(hit.snippet || '').slice(0, 120)}`)
      kbRefs.push({ ref, reason: '知识库命中', readTool: hit.type === 'page' ? 'pmdesk_kb op=page' : 'pmdesk_kb op=search' })
    }
    kbLines.push('')
    blocks.push({ priority: 3, lines: kbLines, refs: kbRefs })
  }

  // Iteration context (bound requirement, non-iteration scenes)
  if (iteration && resolvedScene !== 'iteration') {
    const iterLines = ['## 当前迭代', '', `- ${iteration.name}（${iteration.status}）：${(iteration.goal || '').slice(0, 140)}`]
    const iterRefs = []
    for (const fact of iterationFacts.slice(0, 6)) {
      iterLines.push(`- ${fact.statement.slice(0, 140)}`)
      iterRefs.push({ ref: factRef(fact), reason: '迭代记忆', readTool: 'pmdesk_query kind=facts' })
    }
    iterLines.push('')
    blocks.push({ priority: 4, lines: iterLines, refs: iterRefs })
  }

  // --- budget trim (whole blocks, never mid-line) --------------------------------
  const sorted = blocks.slice().sort((a, b) => a.priority - b.priority)
  let text = ''
  const omittedRefs = []
  for (const block of sorted) {
    const blockText = block.lines.join('\n') + '\n'
    const projected = text + blockText
    const overHard = [...projected].length > caps.hard
    const overSoft = [...projected].length > caps.soft
    if (!overHard && !overSoft) {
      text = projected
      continue
    }
    if (block.priority === 0 || (block.priority === 1 && !overHard)) {
      // The identity header always survives; the L0 index survives within the hard cap.
      text = projected
      continue
    }
    for (const ref of block.refs) omittedRefs.push(ref)
  }
  const truncated = omittedRefs.length > 0 || [...text].length > caps.hard
  if (omittedRefs.length && !text.includes('## 已省略条目')) {
    const unique = []
    const seen = new Set()
    for (const item of omittedRefs) {
      if (seen.has(item.ref)) continue
      seen.add(item.ref)
      unique.push(item)
    }
    const shown = unique.slice(0, 30)
    text += '## 已省略条目与读取入口\n\n'
      + shown.map((item) => `- ${item.ref}（${item.reason}；用 ${item.readTool} 深读）`).join('\n')
      + (unique.length > shown.length ? `\n- 其余 ${unique.length - shown.length} 条见结构化字段 omittedRefs\n` : '\n')
  }

  return {
    packHash,
    generatedAt: new Date().toISOString(),
    asOf,
    scene: resolvedScene,
    stage: stage || '',
    mode: resolvedMode,
    budget: caps,
    project: { id: projectId, name: project.name, summary: project.summary || '', profile: profile.relPath ? profile : null },
    applications: appViews.map((app) => ({
      id: app.id,
      code: app.code,
      name: app.name,
      baseline: app.baseline.relPath ? app.baseline : null,
      designSpec: app.designSpec.relPath ? app.designSpec : null,
      features: app.features,
      facts: app.facts,
      featureCount: app.featureCount,
    })),
    facts: citableFacts,
    pendingCount,
    assumptionCount,
    staleFactIds,
    wiki: wikiPages,
    iterations: iteration
      ? { id: iteration.id, name: iteration.name, goal: iteration.goal || '', status: iteration.status, facts: iterationFacts }
      : null,
    analysis: analysisDigest,
    gaps,
    omittedRefs,
    truncated,
    text,
  }
}
