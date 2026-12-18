/**
 * Deterministic, read-only impact precheck (OpenSpec requirement-analysis
 * 「影响预检查询落地」P1 / ai-orchestration pmdesk_query kind=impact).
 *
 * Same product resolution, feature set, gap wording and evidence vocabulary
 * as memory-context.mjs so the precheck, the context pack and the query tool
 * share one口径: `feature:ID`, `fact:ID`, `wiki:ID@vN`. No model calls, no
 * writes; candidates are only produced when an evidence reference exists.
 */
import { all, get, parseJson } from '../db.mjs'
import { listFeatures } from './feature-index.mjs'
import { listFacts, isCitableFact } from './memory-facts.mjs'
import { listWikiPages, searchKnowledge } from './knowledge-base.mjs'
import { readMemory } from './memory.mjs'
import { applicationsOfRequirement } from './project-docs.mjs'

function fail(status, message, code) {
  const error = new Error(message)
  error.statusCode = status
  error.code = code
  throw error
}

const CHANGE_VERBS = ['修改', '改造', '优化', '调整', '升级', '增强', '重构', '扩展', '替换', '新增', '增加', '下线', '废弃']
const FACT_KIND_FILTER = ['baseline', 'integration', 'decision']

/** Deterministic keywords: ASCII words plus CJK bigrams, in order of appearance. */
function keywordsOf(texts) {
  const raw = texts.map((text) => String(text || '')).filter(Boolean).join(' ')
  const tokens = []
  const seen = new Set()
  for (const token of raw.matchAll(/[A-Za-z0-9_]{2,}/g)) {
    const lower = token[0].toLowerCase()
    if (!seen.has(lower)) { seen.add(lower); tokens.push(lower) }
  }
  const han = raw.replace(/[^\u4e00-\u9fff]/g, '')
  for (let i = 0; i + 1 < han.length; i++) {
    const bigram = han.slice(i, i + 2)
    if (!seen.has(bigram)) { seen.add(bigram); tokens.push(bigram) }
  }
  return tokens.slice(0, 40)
}

function requirementTexts(requirement) {
  const source = parseJson(requirement.source_json, {})
  return [
    requirement.title,
    requirement.code,
    requirement.description,
    source && source.excerpt,
  ].filter(Boolean)
}

function featureRef(feature) {
  return `feature:${feature.id}`
}

function factRef(fact) {
  return `fact:${fact.id}`
}

function pageRef(page) {
  return `wiki:${page.id}@v${page.version}`
}

function matches(text, keyword) {
  return String(text || '').includes(keyword)
}

function factText(fact) {
  return [fact.subject, fact.predicate, fact.object, fact.statement].filter(Boolean).join(' ')
}

/**
 * Build the precheck. `applicationIds` wins over the requirement's involved
 * applications, which wins over all project applications (same resolution as
 * buildContextPack). Read-only: only SELECTs, no model adapter is touched.
 */
export function impactPrecheck(projectId, { requirementId = null, applicationIds = [] } = {}) {
  const project = get('SELECT * FROM projects WHERE id = ?', projectId)
  if (!project) fail(404, '项目不存在', 'PROJECT_NOT_FOUND')

  const requirement = requirementId
    ? get('SELECT * FROM requirements WHERE id = ? AND project_id = ?', requirementId, projectId) || null
    : null
  if (requirementId && !requirement) fail(404, '需求不存在或不属于当前项目', 'REQUIREMENT_NOT_FOUND')

  let apps = []
  if (Array.isArray(applicationIds) && applicationIds.length) {
    const seen = new Set()
    for (const id of applicationIds) {
      const app = get('SELECT * FROM applications WHERE id = ? AND project_id = ?', String(id), projectId)
      if (!app) fail(404, '应用不存在或不属于当前项目', 'APPLICATION_NOT_FOUND')
      if (!seen.has(app.id)) { seen.add(app.id); apps.push(app) }
    }
  } else if (requirement) {
    apps = applicationsOfRequirement(projectId, parseJson(requirement.involved_apps_json, []))
  } else {
    apps = all('SELECT * FROM applications WHERE project_id = ? ORDER BY created_at ASC', projectId)
  }

  const keywords = requirement ? keywordsOf(requirementTexts(requirement)) : []
  const changeIntent = keywords.length > 0
    && CHANGE_VERBS.some((verb) => requirementTexts(requirement).join(' ').includes(verb))

  const allPages = listWikiPages(projectId, { status: 'published' })
  const kbHits = keywords.length
    ? searchKnowledge(projectId, { q: keywords.join(' ').slice(0, 120), limit: 6 }).items
    : []

  const appViews = apps.map((app) => {
    const mem = readMemory(projectId, 'baseline', { withContent: false, applicationId: app.id })
    const baseline = mem.doc
      ? {
          title: mem.doc.title,
          relPath: mem.doc.relPath,
          version: mem.doc.version,
          status: mem.status === 'missing-file' ? 'missing-file' : mem.doc.status,
          updatedAt: mem.doc.updatedAt,
        }
      : null
    const baselineStatus = baseline ? baseline.status : 'missing'
    const features = listFeatures(projectId, { applicationId: app.id, status: 'implemented' })
    const facts = listFacts(projectId, { scope: 'product', applicationId: app.id, status: 'confirmed', limit: 200, offset: 0 })
      .items.filter(isCitableFact)
    const pages = allPages.filter((page) => !page.applicationId || page.applicationId === app.id)
      .filter((page) => keywords.some((kw) => matches(page.title, kw) || matches(page.summary, kw)))
    const appKbHits = kbHits.filter((hit) => !hit.applicationId || hit.applicationId === app.id)

    const relevantFacts = keywords.length
      ? facts.filter((fact) => FACT_KIND_FILTER.includes(fact.kind)
        && keywords.some((kw) => matches(factText(fact), kw)))
      : []
    const factsByKind = { baseline: [], integration: [], decision: [] }
    for (const fact of relevantFacts) factsByKind[fact.kind].push(fact)

    const noBase = baselineStatus !== 'active'
    const noFeatures = features.length === 0
    const noPages = pages.length === 0
    // Same gap wording as the context pack so both share one口径; the extra
    // line names the requirement-analysis scenario-2 condition explicitly.
    const gaps = []
    if (noBase) gaps.push(`产品「${app.name}」缺少可用的产品基线（${baselineStatus}），需整理或复核`)
    if (noFeatures) gaps.push(`产品「${app.name}」尚无已实现功能索引`)
    if (noBase && noFeatures && noPages) {
      gaps.push(`产品「${app.name}」底座缺失：无已确认产品基线、无功能索引且无相关已发布页面，需先整理底座`)
    }

    // Reuse/modify candidates: keyword hits on the implemented feature index.
    const byFeature = new Map()
    const uncovered = []
    for (const keyword of keywords) {
      let hit = false
      for (const feature of features) {
        if (!matches(feature.name, keyword) && !matches(feature.module, keyword)) continue
        hit = true
        const existing = byFeature.get(feature.id)
        const changeType = changeIntent ? 'modify' : 'reuse'
        if (!existing || (existing.changeType === 'reuse' && changeType === 'modify')) {
          byFeature.set(feature.id, { feature, changeType, keyword })
        }
      }
      if (hit) continue
      // New candidates only with evidence: matching facts, pages or kb hits.
      const evidence = []
      for (const fact of facts) {
        if (matches(factText(fact), keyword)) {
          evidence.push({ type: 'fact', ref: factRef(fact), quote: fact.statement.slice(0, 200) })
        }
      }
      for (const page of pages) {
        if (matches(page.title, keyword) || matches(page.summary, keyword)) {
          evidence.push({ type: 'wiki', ref: pageRef(page), version: page.version, quote: (page.summary || '').slice(0, 200) })
        }
      }
      for (const hitItem of appKbHits) {
        if (matches(hitItem.title, keyword) || matches(hitItem.snippet, keyword)) {
          evidence.push({
            type: 'kb',
            ref: hitItem.type === 'page' ? `kb:page:${hitItem.pageId}` : `kb:${hitItem.sourceId || hitItem.chunkId}`,
            quote: (hitItem.snippet || '').slice(0, 200),
          })
        }
      }
      if (evidence.length) {
        const unique = []
        const seenRefs = new Set()
        for (const item of evidence) {
          if (seenRefs.has(item.ref)) continue
          seenRefs.add(item.ref)
          unique.push(item)
        }
        byFeature.set(`new:${keyword}`, { keyword, evidence: unique.slice(0, 3) })
      } else {
        uncovered.push(keyword)
      }
    }

    const candidates = []
    for (const entry of byFeature.values()) {
      if (entry.changeType) {
        candidates.push({
          changeType: entry.changeType,
          module: entry.feature.module,
          functionName: entry.feature.name,
          matchedFeature: { id: entry.feature.id, name: entry.feature.name },
          keyword: entry.keyword,
          evidence: [{ type: 'feature', ref: featureRef(entry.feature), quote: (entry.feature.description || '').slice(0, 200) }],
        })
      } else {
        candidates.push({ changeType: 'new', module: '', functionName: null, matchedFeature: null, keyword: entry.keyword, evidence: entry.evidence })
      }
    }

    // External system clues from integration facts.
    const externalSystems = []
    for (const fact of facts) {
      if (fact.kind !== 'integration') continue
      if (!keywords.some((kw) => matches(factText(fact), kw))) continue
      externalSystems.push({
        name: fact.subject || fact.object || fact.statement.slice(0, 40),
        factId: fact.id,
        evidence: [{ type: 'fact', ref: factRef(fact), quote: fact.statement.slice(0, 200) }],
      })
    }

    return {
      id: app.id,
      code: app.code,
      name: app.name,
      baseline,
      features,
      facts: factsByKind,
      pages,
      kbHits: appKbHits,
      candidates,
      externalSystems,
      uncoveredKeywords: uncovered,
      gaps,
    }
  })

  return {
    projectId,
    requirementId,
    mode: requirement ? 'requirement' : 'project',
    keywords,
    applications: appViews,
    kbHits,
    gaps: appViews.flatMap((app) => app.gaps),
  }
}
