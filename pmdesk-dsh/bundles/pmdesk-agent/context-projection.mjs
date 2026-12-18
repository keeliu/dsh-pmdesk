/**
 * pmdesk context-pack injection state.
 *
 * Host-free, pure pieces: the `pmdesk.contextPack` session projection unit
 * (fold of `user/message` injections and compaction shadowing), the compact
 * refs snapshot used for pack diffing, and the injected message factory.
 * `index.js` wires these into the DSH host.
 */
import { randomUUID } from 'node:crypto'

export const CONTEXT_PACK_KEY = 'pmdesk.contextPack'
export const SOURCE_KIND = 'pmdesk-memory'
export const CONTEXT_PACK_STATE_VERSION = 1

const STATUS_NAMES = [
  '需求调研中',
  '待需求分析',
  '需求分析中',
  '需求评审中',
  '待开发',
  '开发中',
  '待测试验证',
  '测试验证中',
  '待UAT',
  'UAT中',
  '待试点',
  '试点中',
  '待上线发版',
  '全国推广中',
  '已关闭',
  '挂起',
  '已丢弃',
]

/** Mirrors the workbench client's status → stage mapping (same source of truth). */
export function stageFromStatus(status) {
  if (status === '需求调研中' || status === '待需求分析') return 'clarify'
  if (status === '需求分析中') return 'analysis'
  if (status === '需求评审中') return 'review'
  if (!status) return 'clarify'
  const index = STATUS_NAMES.indexOf(status)
  return index >= 3 ? 'review' : 'analysis'
}

/** State for the empty log. */
export function initialContextPackState() {
  return {
    projectId: null,
    requirementId: null,
    packHash: null,
    injectedSeq: null,
    injectedAt: null,
    scene: null,
    shadowed: false,
    refs: null,
  }
}

/** Pure fold; unrelated events return the same state reference. */
export function applyContextPackState(state, event) {
  if (!event || !event.type) return state
  if (event.type === 'user/message') {
    const data = event.data || {}
    const source = data.source || {}
    if (source.kind !== SOURCE_KIND) return state
    const meta = source.data || {}
    if (!meta.packHash) return state
    return {
      ...state,
      projectId: meta.projectId || state.projectId,
      requirementId: meta.requirementId != null ? meta.requirementId : state.requirementId,
      packHash: meta.packHash,
      injectedSeq: typeof event.seq === 'number' ? event.seq : null,
      injectedAt: meta.injectedAt || null,
      scene: meta.scene || null,
      shadowed: false,
      refs: meta.refs || null,
    }
  }
  if (event.type === 'compaction/summary') {
    if (state.shadowed) return state
    const shadowedSeqs =
      event.data && Array.isArray(event.data.shadowedSeqs) ? event.data.shadowedSeqs : []
    if (state.injectedSeq != null && shadowedSeqs.includes(state.injectedSeq)) {
      return { ...state, shadowed: true }
    }
  }
  return state
}

/** Hand-rolled validator: the registry only needs `{ parse }` (no zod dependency). */
export function contextPackSchema() {
  return {
    parse(value) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('pmdesk.contextPack 投影值必须是对象')
      }
      if (value.packHash != null && typeof value.packHash !== 'string') {
        throw new Error('pmdesk.contextPack packHash 必须是字符串')
      }
      return value
    },
  }
}

/** The complete host registration payload for the `pmdesk.contextPack` unit. */
export function contextPackProjection() {
  return {
    key: CONTEXT_PACK_KEY,
    schema: contextPackSchema(),
    init: initialContextPackState,
    apply: applyContextPackState,
    view: (state) => state,
    stateVersion: CONTEXT_PACK_STATE_VERSION,
  }
}

/** Compact, diff-ready ref snapshot of a pack (no body text). */
export function refsOf(pack) {
  const slimDoc = (doc) =>
    doc && doc.relPath
      ? {
          kind: doc.kind,
          applicationId: doc.applicationId || null,
          relPath: doc.relPath,
          version: doc.version || 0,
          hash: doc.hash || '',
          status: doc.status || '',
          headings: Array.isArray(doc.headings) ? doc.headings.slice(0, 1) : [],
        }
      : null
  const docs = []
  const profile = pack && pack.project && pack.project.profile ? slimDoc(pack.project.profile) : null
  if (profile) docs.push(profile)
  for (const app of (pack && pack.applications) || []) {
    const baseline = slimDoc(app.baseline)
    const designSpec = slimDoc(app.designSpec)
    if (baseline) docs.push(baseline)
    if (designSpec) docs.push(designSpec)
  }
  return {
    docs,
    facts: ((pack && pack.facts) || []).map((fact) => ({ id: fact.id, updatedAt: fact.updatedAt || '' })),
    features: ((pack && pack.applications) || []).flatMap((app) =>
      (app.features || []).map((feature) => ({ id: feature.id, updatedAt: feature.updatedAt || '' })),
    ),
    pages: ((pack && pack.wiki) || []).map((page) => ({ id: page.id, version: page.version || 0 })),
  }
}

/** Reconstruct a pack-shaped object from a refs snapshot for `diffContextPacks`. */
export function pseudoPackOf(refs) {
  if (!refs) return null
  const docs = refs.docs || []
  const profile = docs.find((doc) => doc.kind === 'profile' && !doc.applicationId) || null
  const apps = new Map()
  for (const doc of docs) {
    if (!doc.applicationId) continue
    if (!apps.has(doc.applicationId)) apps.set(doc.applicationId, { baseline: null, designSpec: null, features: [] })
    const app = apps.get(doc.applicationId)
    if (doc.kind === 'baseline' && !app.baseline) app.baseline = doc
    if (doc.kind === 'design-spec' && !app.designSpec) app.designSpec = doc
  }
  return {
    project: { profile },
    applications: [...apps.values()].concat({ baseline: null, designSpec: null, features: refs.features || [] }),
    facts: refs.facts || [],
    wiki: refs.pages || [],
  }
}

/** One short "相对上一包的变化" note listing changed refs (no model). */
export function diffNote(diff, cap = 5) {
  if (!diff) return ''
  const lines = []
  const short = (list) => {
    if (!list || !list.length) return ''
    const shown = list.slice(0, cap).join('、')
    return list.length > cap ? `${shown} 等 ${list.length} 项` : shown
  }
  const groups = [
    ['文档新增', diff.added && diff.added.docs],
    ['文档移除', diff.removed && diff.removed.docs],
    ['文档换版', diff.changed && diff.changed.docs],
    ['事实新增', diff.added && diff.added.facts],
    ['事实移除', diff.removed && diff.removed.facts],
    ['事实更新', diff.changed && diff.changed.facts],
    ['功能新增', diff.added && diff.added.features],
    ['功能更新', diff.changed && diff.changed.features],
    ['页面新增', diff.added && diff.added.pages],
    ['页面换版', diff.changed && diff.changed.pages],
  ]
  for (const [label, list] of groups) {
    const text = short(list)
    if (text) lines.push(`- ${label}：${text}`)
  }
  return lines.length ? `\n\n## 相对上一包的变化\n${lines.join('\n')}\n` : ''
}

/** The injected user message carrying the pack (`source.kind = 'pmdesk-memory'`). */
export function packMessageOf(pack, requirementId, diffText = '') {
  return {
    id: `pmdesk-memory-${randomUUID()}`,
    role: 'user',
    content: [{ type: 'text', text: `${pack.text}${diffText}` }],
    source: {
      kind: SOURCE_KIND,
      data: {
        packHash: pack.packHash,
        projectId: pack.project.id,
        requirementId: requirementId || null,
        stage: pack.stage || '',
        scene: pack.scene,
        mode: pack.mode,
        budget: pack.budget,
        injectedAt: new Date().toISOString(),
        refs: refsOf(pack),
      },
    },
  }
}
