/**
 * Context-pack injection state: projection fold, refs snapshot/pseudo-pack
 * diffing, the injection message factory and the status→stage mapping.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CONTEXT_PACK_KEY,
  CONTEXT_PACK_STATE_VERSION,
  SOURCE_KIND,
  applyContextPackState,
  contextPackProjection,
  diffNote,
  initialContextPackState,
  packMessageOf,
  pseudoPackOf,
  refsOf,
  stageFromStatus,
} from '../context-projection.mjs'

function injectedEvent(packHash, seq, extra = {}) {
  return {
    type: 'user/message',
    seq,
    time: Date.now(),
    data: {
      id: 'pmdesk-memory-test',
      role: 'user',
      content: [{ type: 'text', text: 'pack' }],
      source: {
        kind: SOURCE_KIND,
        data: { packHash, projectId: 'P-1', requirementId: 'R-1', scene: 'analysis', injectedAt: '2026-12-18T00:00:00.000Z', ...extra },
      },
    },
  }
}

const PACK = {
  packHash: 'a'.repeat(64),
  text: '## 上下文包正文\n',
  scene: 'analysis',
  stage: 'analysis',
  mode: 'requirement',
  budget: { soft: 8000, hard: 12000 },
  project: {
    id: 'P-1',
    name: '演示项目',
    profile: { kind: 'profile', applicationId: null, relPath: '项目画像/项目画像.md', version: 2, hash: 'h'.repeat(64), status: 'active', headings: [{ title: '干系人' }] },
  },
  applications: [
    {
      id: 'APP-1',
      code: 'CRM',
      name: '客户App',
      baseline: { kind: 'baseline', applicationId: 'APP-1', relPath: '应用管理/APP-1/产品基线/产品基线.md', version: 1, hash: 'b'.repeat(64), status: 'active', headings: [] },
      designSpec: null,
      features: [{ id: 'AFT-1', updatedAt: '2026-12-18T00:00:00.000Z' }],
    },
  ],
  facts: [{ id: 'MF-1', updatedAt: '2026-12-18T00:00:00.000Z' }],
  wiki: [{ id: 'WIKI-1', version: 3 }],
}

test('the projection definition carries the key, state version and pure functions', () => {
  const def = contextPackProjection()
  assert.equal(def.key, CONTEXT_PACK_KEY)
  assert.equal(def.stateVersion, CONTEXT_PACK_STATE_VERSION)
  assert.deepEqual(def.init(), initialContextPackState())
  const state = def.init()
  assert.equal(def.view(state), state)
  const value = def.schema.parse(state)
  assert.equal(value, state)
  assert.throws(() => def.schema.parse(null), /投影值必须是对象/)
  assert.throws(() => def.schema.parse({ packHash: 1 }), /packHash 必须是字符串/)
})

test('apply is a pure fold: unrelated events keep the same reference', () => {
  const state = initialContextPackState()
  assert.equal(applyContextPackState(state, { type: 'turn/start', seq: 1, data: { turn: 1 } }), state)
  assert.equal(applyContextPackState(state, null), state)
  assert.equal(applyContextPackState(state, { type: 'user/message', seq: 2, data: { source: { kind: 'user' } } }), state)
  assert.equal(applyContextPackState(state, { type: 'compaction/summary', seq: 3, data: { shadowedSeqs: [] } }), state)
  assert.equal(applyContextPackState(state, { type: 'user/message', seq: 4, data: { source: { kind: SOURCE_KIND, data: {} } } }), state)
})

test('an injected pack message records hash, seq, scene and refs', () => {
  const state = initialContextPackState()
  const next = applyContextPackState(state, injectedEvent('h'.repeat(64), 7, { refs: { docs: [] } }))
  assert.notEqual(next, state)
  assert.equal(next.packHash, 'h'.repeat(64))
  assert.equal(next.injectedSeq, 7)
  assert.equal(next.injectedAt, '2026-12-18T00:00:00.000Z')
  assert.equal(next.scene, 'analysis')
  assert.equal(next.shadowed, false)
  assert.deepEqual(next.refs, { docs: [] })
  // a newer injection resets the shadow flag
  const again = applyContextPackState(next, injectedEvent('i'.repeat(64), 9))
  assert.equal(again.injectedSeq, 9)
  assert.equal(again.shadowed, false)
})

test('compaction shadowing marks the state and never clears the injected seq', () => {
  const injected = applyContextPackState(initialContextPackState(), injectedEvent('h'.repeat(64), 7))
  const before = applyContextPackState(injected, { type: 'compaction/summary', seq: 9, data: { shadowedSeqs: [2, 3] } })
  assert.equal(before, injected)
  const shadowed = applyContextPackState(injected, { type: 'compaction/summary', seq: 9, data: { shadowedSeqs: [7] } })
  assert.notEqual(shadowed, injected)
  assert.equal(shadowed.shadowed, true)
  assert.equal(shadowed.injectedSeq, 7, 'injectedSeq kept for audit')
  const again = applyContextPackState(shadowed, { type: 'compaction/summary', seq: 10, data: { shadowedSeqs: [7] } })
  assert.equal(again, shadowed)
  const ended = applyContextPackState(shadowed, { type: 'compaction/end', seq: 11, data: { turn: 1 } })
  assert.equal(ended, shadowed, 'compaction/end keeps the marker')
})

test('stageFromStatus mirrors the workbench stage mapping', () => {
  assert.equal(stageFromStatus('需求调研中'), 'clarify')
  assert.equal(stageFromStatus('待需求分析'), 'clarify')
  assert.equal(stageFromStatus('需求分析中'), 'analysis')
  assert.equal(stageFromStatus('需求评审中'), 'review')
  assert.equal(stageFromStatus('待开发'), 'review')
  assert.equal(stageFromStatus('全国推广中'), 'review')
  assert.equal(stageFromStatus('已丢弃'), 'review')
  assert.equal(stageFromStatus(null), 'clarify')
  assert.equal(stageFromStatus('未知状态'), 'analysis')
})

test('refsOf keeps only diff-ready fields and no body text', () => {
  const refs = refsOf(PACK)
  assert.deepEqual(refs.docs, [
    { kind: 'profile', applicationId: null, relPath: '项目画像/项目画像.md', version: 2, hash: 'h'.repeat(64), status: 'active', headings: [{ title: '干系人' }] },
    { kind: 'baseline', applicationId: 'APP-1', relPath: '应用管理/APP-1/产品基线/产品基线.md', version: 1, hash: 'b'.repeat(64), status: 'active', headings: [] },
  ])
  assert.deepEqual(refs.facts, [{ id: 'MF-1', updatedAt: '2026-12-18T00:00:00.000Z' }])
  assert.deepEqual(refs.features, [{ id: 'AFT-1', updatedAt: '2026-12-18T00:00:00.000Z' }])
  assert.deepEqual(refs.pages, [{ id: 'WIKI-1', version: 3 }])
  assert.ok(!JSON.stringify(refs).includes('正文'))
})

test('pseudoPackOf rebuilds a pack-shaped object the kernel diff accepts', () => {
  const pseudo = pseudoPackOf(refsOf(PACK))
  assert.equal(pseudo.project.profile.relPath, '项目画像/项目画像.md')
  assert.equal(pseudo.applications[0].baseline.version, 1)
  assert.equal(pseudo.facts[0].id, 'MF-1')
  assert.equal(pseudo.wiki[0].version, 3)
  assert.equal(pseudo.applications.flatMap((app) => app.features).length, 1)
  assert.equal(pseudoPackOf(null), null)
})

test('diffNote lists changed refs with a cap and stays empty for no diff', () => {
  const diff = {
    added: { docs: ['memory:项目画像/项目画像.md@v1'], facts: [], features: ['feature:AFT-1'], pages: [] },
    removed: { docs: [], facts: ['fact:MF-9'], features: [], pages: [] },
    changed: { docs: ['memory:a@v2'], facts: [], features: [], pages: ['wiki:WIKI-1@v2'] },
  }
  const note = diffNote(diff)
  assert.match(note, /文档新增：memory:项目画像\/项目画像\.md@v1/)
  assert.match(note, /事实移除：fact:MF-9/)
  assert.match(note, /功能新增：feature:AFT-1/)
  assert.match(note, /页面换版：wiki:WIKI-1@v2/)
  assert.equal(diffNote(null), '')
  assert.equal(diffNote({ added: { docs: [], facts: [], features: [], pages: [] }, removed: { docs: [], facts: [], features: [], pages: [] }, changed: { docs: [], facts: [], features: [], pages: [] } }), '')
  const big = diffNote({ added: { docs: Array.from({ length: 9 }, (_, i) => `memory:d${i}@v1`), facts: [], features: [], pages: [] }, removed: { docs: [], facts: [], features: [], pages: [] }, changed: { docs: [], facts: [], features: [], pages: [] } })
  assert.match(big, /等 9 项/)
})

test('packMessageOf carries the pack text and a pmdesk-memory source with metadata', () => {
  const message = packMessageOf(PACK, 'R-1', '\n\n## 相对上一包的变化\n- 文档新增：x\n')
  assert.equal(message.role, 'user')
  assert.match(message.id, /^pmdesk-memory-/)
  assert.equal(message.content[0].type, 'text')
  assert.match(message.content[0].text, /上下文包正文/)
  assert.match(message.content[0].text, /相对上一包的变化/)
  assert.equal(message.source.kind, SOURCE_KIND)
  assert.equal(message.source.data.packHash, PACK.packHash)
  assert.equal(message.source.data.projectId, 'P-1')
  assert.equal(message.source.data.requirementId, 'R-1')
  assert.equal(message.source.data.scene, 'analysis')
  assert.equal(message.source.data.mode, 'requirement')
  assert.ok(message.source.data.injectedAt)
  assert.ok(message.source.data.refs.docs.length === 2)
})

test('two pack messages get distinct ids', () => {
  assert.notEqual(packMessageOf(PACK, 'R-1').id, packMessageOf(PACK, 'R-1').id)
})
