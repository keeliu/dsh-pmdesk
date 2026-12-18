/**
 * Source-contract tests for the agent/pre-step context pack injection wired
 * into index.js. index.js runs inside the DSH host, so the tests assert the
 * source contract instead of executing it.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const src = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8')

test('the pre-step hook defers to next() and only injects on enter decisions', () => {
  assert.match(src, /agentCtx\.on\('agent\/pre-step', async \(payload, next\) => \{/)
  assert.match(src, /const decision = await next\(\)/)
  assert.match(src, /if \(!decision \|\| decision\.kind !== 'enter'\) return decision/)
  assert.match(src, /return \{ \.\.\.decision, messages: \[\.\.\.\(decision\.messages \|\| \[\]\), packMessage\] \}/)
  // an unknown session never mutates the decision
  assert.match(src, /return decision\s*\n?\s*\}\s*\n?\s*const pack = /)
})

test('the injected message comes from packMessageOf with a pmdesk-memory source', () => {
  assert.match(src, /const packMessage = packMessageOf\(pack, requirementId, diffText\)/)
  assert.match(src, /import \{[\s\S]*?packMessageOf[\s\S]*?\} from '\.\/context-projection\.mjs'/)
})

test('same hash and not shadowed logs context-pack-skipped and returns unchanged', () => {
  assert.match(src, /const sameHash = Boolean\(prior && prior\.packHash === packHash\)/)
  assert.match(src, /const shadowed = Boolean\(prior && prior\.shadowed\)/)
  assert.match(src, /if \(sameHash && !shadowed\) \{/)
  assert.match(src, /type: 'context-pack-skipped'/)
  assert.match(src, /packHash: packHash\.slice\(0, 12\)/)
  assert.match(src, /return decision\s*\n?\s*\}\s*\n?\s*let diffText = ''/)
})

test('rebuilds log context-pack-rebuilt with previous hash and shadow flag, fresh builds log built', () => {
  assert.match(src, /type: prior && prior\.packHash \? 'context-pack-rebuilt' : 'context-pack-built'/)
  assert.match(src, /previousHash: prior && prior\.packHash \? prior\.packHash\.slice\(0, 12\) : null/)
  assert.match(src, /shadowed,/)
  assert.match(src, /type: 'context-pack-injected'/)
  assert.match(src, /chars: pack\.text \? \[\.\.\.pack\.text\]\.length : 0/)
})

test('any failure logs context-pack-failed and hands the decision back unchanged', () => {
  assert.match(src, /type: 'context-pack-failed'/)
  assert.match(src, /message: '上下文包注入失败'/)
  assert.match(src, /payload: \{ error: String\(\(error && error\.message\) \|\| error\) \}/)
  assert.match(src, /return decision\s*\n?\s*\}\s*\n?\s*\}\)/, 'outer catch returns the original decision')
})

test('session resolution prefers requirement binding, falls back to project sessions', () => {
  assert.match(src, /kernel\.repo\.requirementOfSession\(sessionId\)/)
  assert.match(src, /stage = stageFromStatus\(bound\.status\)/)
  assert.match(src, /sessionId\.startsWith\(PROJECT_SESSION_PREFIX\)/)
  assert.match(src, /mode = 'project'/)
  assert.match(src, /kernel\.contextPack\.buildContextPack\(\{ projectId, requirementId, mode, stage \}\)/)
})

test('the projection registers under sessionProjections with the host-only key', () => {
  assert.match(src, /ctx\.inject\(\['sessionProjections'\], \(projectionCtx\) => \{/)
  assert.match(src, /projectionCtx\.sessionProjections\.register\(contextPackProjection\(\)\)/)
})

test('the snapshot read is defensive and misses degrade to a rebuild', () => {
  assert.match(src, /typeof projections\.snapshot === 'function'/)
  assert.match(src, /prior = \(snap && snap\.values && snap\.values\[CONTEXT_PACK_KEY\]\) \|\| null/)
  assert.match(src, /catch \{[\s\S]*?prior = null[\s\S]*?\}/)
})

test('the memory context section passes interpolate: false explicitly', () => {
  assert.match(src, /order: 1200,\s*\n\s*text: promptText,\s*\n\s*interpolate: false,\s*\n\s*\}\)/)
  assert.match(src, /systemPrompt\.section\(\{/)
})

test('diff text comes from the kernel diff against the previous refs pseudo-pack', () => {
  assert.match(src, /const previous = pseudoPackOf\(prior\.refs\)/)
  assert.match(src, /diffText = diffNote\(kernel\.contextPack\.diffContextPacks\(previous, pack\)\)/)
})

test('the pack message never uses the legacy kind:plugin wrapper', () => {
  assert.ok(!/kind:\s*['"]plugin['"]/.test(src), 'index.js must not wrap messages in kind:plugin')
  assert.ok(!src.includes("plugin: 'pmdesk'"))
})
