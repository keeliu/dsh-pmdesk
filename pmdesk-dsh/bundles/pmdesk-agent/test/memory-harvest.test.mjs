/**
 * Session memory harvest (ai-orchestration「会话事实采集与蒸馏」P1): unit
 * tests for the pure helpers in memory-harvest.mjs plus source-contract
 * assertions on the session/event listener wired into index.js.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as harvest from '../memory-harvest.mjs'

const src = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8')

// --- pure helpers -----------------------------------------------------------

test('collectTurnTexts keeps only user/assistant texts and tracks turns', () => {
  const events = [
    { type: 'turn/start', seq: 0, data: { turn: 2 } },
    { type: 'system/message', seq: 1, data: { content: '系统提示' } },
    { type: 'user/message', seq: 2, data: { id: 'M-1', content: '  用户问题\r\n第二行  ' } },
    { type: 'user/message', seq: 3, data: { id: 'M-CX', content: '注入的上下文', source: { kind: 'pmdesk-memory' } } },
    { type: 'user/message', seq: 4, data: { id: 'M-SYS', content: '每日整理', source: { kind: 'system' } } },
    {
      type: 'assistant/message',
      seq: 5,
      data: {
        turn: 2,
        message: { id: 'M-2', content: [{ type: 'text', text: '助手回答' }, { type: 'tool-call', name: 'pmdesk_query' }] },
      },
    },
    { type: 'tool/result', seq: 6, data: { output: '{"big":"json"}' } },
  ]
  assert.deepEqual(harvest.collectTurnTexts(events), [
    { seq: 2, messageId: 'M-1', role: 'user', turn: 2, text: '用户问题\n第二行' },
    { seq: 5, messageId: 'M-2', role: 'assistant', turn: 2, text: '助手回答' },
  ])
})

test('collectTurnTexts falls back to the last seen turn when data.turn is missing', () => {
  const events = [
    { type: 'turn/start', seq: 0, data: { turn: 7 } },
    { type: 'user/message', seq: 1, data: { id: 'M-1', content: '问题' } },
  ]
  const entries = harvest.collectTurnTexts(events)
  assert.equal(entries[0].turn, 7)
  assert.deepEqual(harvest.collectTurnTexts([{ type: 'user/message', seq: 1, data: { content: '无回合' } }])[0], {
    seq: 1,
    messageId: null,
    role: 'user',
    turn: null,
    text: '无回合',
  })
})

test('buildHarvestPrompt embeds the transcript and the truth rules', () => {
  const prompt = harvest.buildHarvestPrompt([{ seq: 3, turn: 1, role: 'user', text: '客户资料统一由 CRM 维护' }])
  assert.match(prompt, /seq=3 用户（第 1 回合）：客户资料统一由 CRM 维护/)
  assert.match(prompt, /只输出一个 JSON 数组/)
  assert.match(prompt, /implemented/)
  assert.match(prompt, /assumption 或 pending/)
  assert.match(prompt, /逐字来自会话原文/)
})

test('parseCandidateFacts handles plain arrays, fenced JSON and garbage', () => {
  const plain = harvest.parseCandidateFacts('[{"statement":" 客户资料由 CRM 维护 ","kind":"baseline","factType":"decided","quote":" 客户资料 "}]')
  assert.equal(plain.parseable, true)
  assert.equal(plain.candidates.length, 1)
  assert.equal(plain.candidates[0].statement, '客户资料由 CRM 维护')
  assert.equal(plain.candidates[0].quote, '客户资料')

  const fenced = harvest.parseCandidateFacts('```json\n[{"statement":"一条事实","kind":"preference","factType":"preference"}]\n```')
  assert.equal(fenced.parseable, true)
  assert.equal(fenced.candidates[0].kind, 'preference')

  const empty = harvest.parseCandidateFacts('[]')
  assert.equal(empty.parseable, true)
  assert.deepEqual(empty.candidates, [])

  assert.equal(harvest.parseCandidateFacts('模型拒绝输出').parseable, false)
  assert.equal(harvest.parseCandidateFacts('{"statement":"不是数组"}').parseable, false)
  assert.equal(harvest.parseCandidateFacts('').parseable, false)
  assert.equal(harvest.parseCandidateFacts(null).parseable, false)
})

test('filterUsableCandidates drops contract-violating entries', () => {
  const allowed = {
    kinds: ['baseline', 'preference'],
    factTypes: ['implemented', 'decided', 'assumption'],
    evidenceTypes: ['requirement', 'baseline', 'code', 'manual'],
  }
  const candidates = [
    { kind: 'baseline', factType: 'decided' },
    { kind: 'bogus', factType: 'decided' },
    { kind: 'baseline', factType: 'implemented', evidence: 'requirement' },
    { kind: 'baseline', factType: 'implemented' },
    { kind: 'baseline', factType: 'decided', scope: 'product', applicationId: null },
  ]
  const usable = harvest.filterUsableCandidates(candidates, allowed)
  assert.equal(usable.length, 2)
  assert.deepEqual(usable.map((candidate) => candidate.kind), ['baseline', 'baseline'])
})

test('locateCandidateEntry finds the first message containing the verified quote', () => {
  const entries = [
    { seq: 1, role: 'user', text: '客户资料由 CRM 维护' },
    { seq: 2, role: 'assistant', text: '是的，客户资料由 CRM 维护' },
  ]
  const verify = (quote, text) => (text.includes(quote) ? { ok: true } : { ok: false, reason: 'quote-not-found' })
  const entry = harvest.locateCandidateEntry(entries, { quote: '客户资料由 CRM 维护' }, verify)
  assert.equal(entry.seq, 1)
  assert.equal(harvest.locateCandidateEntry(entries, { quote: '不存在的原话' }, verify), null)
  assert.equal(harvest.locateCandidateEntry(entries, { quote: null }, verify), null)
})

test('candidateToFact shapes the proposeFacts payload with a session source', () => {
  const fact = harvest.candidateToFact(
    {
      scope: 'project',
      kind: 'baseline',
      factType: 'implemented',
      statement: '客户导入已上线',
      confidence: 0.9,
      quote: '客户导入已经上线了',
      evidence: 'requirement',
    },
    { seq: 5, messageId: 'M-9', turn: 3, text: '客户导入已经上线了' },
    'SES-1',
  )
  assert.deepEqual(fact, {
    scope: 'project',
    kind: 'baseline',
    factType: 'implemented',
    statement: '客户导入已上线',
    confidence: 0.9,
    source: {
      type: 'session',
      sessionId: 'SES-1',
      messageId: 'M-9',
      turnId: 3,
      quote: '客户导入已经上线了',
      evidence: 'requirement',
    },
  })
})

// --- source contract ----------------------------------------------------------

test('the listener registers on session/event inside an agent context effect', () => {
  assert.match(src, /agentCtx\.effect\(\(\) =>\s*\n?\s*agentCtx\.on\('session\/event', \(session, event\) => \{/)
})

test('the listener routes turn/end, compaction/start and compaction/end', () => {
  assert.match(src, /if \(event\.type === 'turn\/end'\) \{/)
  assert.match(src, /!compactingSessions\.has\(sessionId\)\) enqueueHarvest\(sessionId, session, Number\(event\.seq\)\)/)
  assert.match(src, /event\.type === 'compaction\/start'\) \{\s*\n?\s*compactingSessions\.add\(sessionId\)/)
  assert.match(src, /event\.type === 'compaction\/end'\) \{\s*\n?\s*compactingSessions\.delete\(sessionId\)\s*\n?\s*enqueueHarvest\(sessionId, session, Number\(event\.seq\)\)/)
})

test('the listener never appends to the publishing session and never throws', () => {
  assert.ok(!/session\.append\(/.test(src), 'the harvest listener must not append to the session')
  assert.match(src, /catch \(error\) \{[\s\S]*?memory-harvest-error[\s\S]*?\}\s*\)\s*\.catch\(\(\) => \{\}\)/)
  assert.match(src, /'memory-harvest-error'/)
})

test('the worker resolves the session binding and reads the append-only log by seq range', () => {
  assert.match(src, /const binding = kernel\.memoryHarvest\.sessionBinding\(sessionId\)/)
  assert.match(src, /if \(!binding\) return/)
  assert.match(src, /const watermark = kernel\.memoryHarvest\.harvestWatermark\(sessionId\)/)
  assert.match(src, /const fromSeq = watermark \? Number\(watermark\.lastHarvestedSeq\) \+ 1 : 0/)
  assert.match(src, /typeof session\.ownEvents !== 'function'\) return \[\]/)
})

test('the worker distills via ctx.llm.stream with the default model selection', () => {
  assert.match(src, /const llm = ctx\.get \? ctx\.get\('llm'\) : ctx\.llm/)
  assert.match(src, /ctx\.agentDefaultModel && typeof ctx\.agentDefaultModel\.currentSelection === 'function'/)
  assert.match(src, /llm\.stream\(\{/)
  assert.match(src, /provider: selection\.provider,\s*\n?\s*model: selection\.model,/)
  assert.match(src, /chunk\.type === 'text-delta' && typeof chunk\.text === 'string'/)
})

test('unavailable model or unparseable output fails without advancing the watermark', () => {
  assert.match(src, /'memory-harvest-failed'/)
  assert.match(src, /'模型服务不可用或未配置默认模型'/)
  assert.match(src, /if \(!parsed\.parseable\) \{/)
  assert.match(src, /'蒸馏输出不符合事实契约'/)
})

test('facts are proposed (never decided) and the watermark advances only after propose', () => {
  assert.match(src, /kernel\.memoryFacts\.proposeFacts\(binding\.projectId, actor\.id, 'pm', facts\)/)
  assert.ok(!src.includes('decideFacts'), 'the harvest must never decide facts')
  const proposeIndex = src.indexOf('proposeFacts(binding.projectId')
  const advanceCall = 'advanceHarvestWatermark(sessionId, binding.projectId, binding.requirementId, upToSeq)'
  assert.ok(proposeIndex !== -1 && src.indexOf(advanceCall, proposeIndex) > proposeIndex, 'watermark advances after propose')
})

test('unlocatable quotes are dropped and logged as memory-harvest-rejected', () => {
  assert.match(src, /memoryHarvestLib\.locateCandidateEntry\(entries, candidate, kernel\.memoryHarvest\.verifySessionQuote\)/)
  assert.match(src, /'memory-harvest-rejected'/)
  assert.match(src, /rejected \+= 1/)
})

test('project sessions only produce project-scope candidates', () => {
  assert.match(src, /if \(!binding\.requirementId\) \{/)
  assert.match(src, /candidates = candidates\.map\(\(candidate\) => \(\{ \.\.\.candidate, scope: 'project', applicationId: null \}\)\)/)
})

test('per-session work is serialized through a coalescing chain', () => {
  assert.match(src, /const harvestChains = new Map\(\)/)
  assert.match(src, /if \(state && state\.inflight\) \{[\s\S]*?state\.pendingSeq = Math\.max\(state\.pendingSeq === null \? -1 : state\.pendingSeq, upToSeq\)/)
  assert.match(src, /\.finally\(\(\) => \{/)
})

test('candidate batches are filtered against the kernel fact contract', () => {
  assert.match(src, /kinds: kernel\.memoryFacts\.FACT_KINDS,/)
  assert.match(src, /factTypes: kernel\.memoryFacts\.FACT_TYPES,/)
  assert.match(src, /evidenceTypes: kernel\.memoryFacts\.IMPLEMENTED_EVIDENCE,/)
})

test('collected messages persist before distillation and never block a turn', () => {
  assert.match(src, /kernel\.memoryHarvest\.persistHarvestMessages\(sessionId, binding\.projectId, binding\.requirementId, entries\)/)
  assert.match(src, /memoryHarvestLib\.collectTurnTexts\(readSessionEvents\(session, fromSeq, upToSeq\)\)/)
})
