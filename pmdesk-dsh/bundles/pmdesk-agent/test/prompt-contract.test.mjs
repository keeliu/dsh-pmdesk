/**
 * Long-term prompt↔runtime contract (P0): every tool name, `pmdesk_query
 * kind=`, `pmdesk_kb op=` and action name referenced by the pmdesk static
 * prompt must exist in the registries the tools are built from. Any drift
 * fails the build. index.js runs inside the DSH host, so both sides are
 * parsed from the same source (the registries ARE the runtime enums), and
 * the bundle action list is additionally checked against the kernel's
 * closed ACTION_NAMES.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// The kernel opens its database at import time; point it at a temp dir so the
// contract check never touches the real data directory.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmdesk-agent-contract-'))
process.env.PMDESK_DATA_DIR = dir
process.env.WORKBENCH_DB = path.join(dir, 'agent-test.db')
process.env.APP_SECRET = 'agent-test-secret'

const src = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8')

function quotedArray(src, name) {
  const block = src.match(new RegExp(`(?:export )?const ${name} = \\[([\\s\\S]*?)\\]`))
  assert.ok(block, `${name} registry not found`)
  return [...block[1].matchAll(/'([^']+)'/g)].map((m) => m[1])
}

const QUERY_KINDS = quotedArray(src, 'QUERY_KINDS')
const KB_OPS = quotedArray(src, 'KB_OPS')
// ACTION_NAMES is a spread of ACTIONS (never a second list), so parsing
// ACTIONS is exactly the runtime enum the tools enforce.
const ACTION_NAMES = quotedArray(src, 'ACTIONS')
assert.match(src, /export const ACTION_NAMES = \[\.\.\.ACTIONS\]/)

const promptMatch = src.match(/const PROMPT_SECTION = `([\s\S]*?)`\n\nconst REQUIREMENT_ID/)
assert.ok(promptMatch, 'PROMPT_SECTION not found')
const projectPromptMatch = src.match(/const PROJECT_PROMPT_SECTION = `([\s\S]*?)`\n\nconst KNOWLEDGE_PROMPT_HINT/)
assert.ok(projectPromptMatch, 'PROJECT_PROMPT_SECTION not found')
const prompt = `${promptMatch[1]}\n${projectPromptMatch[1]}`
// The per-action payload contracts moved into the pmdesk_propose_action tool
// description (ACTION_PAYLOAD_DOCS); the prompt points there instead of
// carrying the schemas. Both corpora participate in the contract checks.
const payloadDocsMatch = src.match(/const ACTION_PAYLOAD_DOCS = \[([\s\S]*?)\n\]/)
assert.ok(payloadDocsMatch, 'ACTION_PAYLOAD_DOCS not found')
const payloadDocs = payloadDocsMatch[1]
const actionCorpus = `${prompt}\n${payloadDocs}`

// Vocabulary that legitimately sits next to parens in the prompt without
// being an action name: KB ops, registered skill names, envelope fields,
// statuses, memory kinds, tool names and host modules.
const skillNames = [
  ...fs.readFileSync(new URL('../skills.mjs', import.meta.url), 'utf8').matchAll(/name: '([a-z0-9-]+)'/g),
].map((m) => m[1])
const NON_ACTIONS = new Set([
  ...KB_OPS,
  ...skillNames,
  'pmdesk_propose_action', 'pmdesk_confirm_action', 'pmdesk_skill', 'pmdesk_query', 'pmdesk_kb', 'pmdesk_read_doc', 'pmdesk_intake',
  'items', 'total', 'limit', 'offset', 'truncated',
  'decided', 'implemented', 'pending', 'assumption',
  'decision', 'integration', 'baseline', 'glossary', 'iteration', 'profile', 'facts', 'discovery',
  'kernel', 'null', 'user', 'screenshot', 'html', 'markdown', 'word', 'pdf', 'ontology', 'action',
  'code', 'manual', 'grilling',
])

test('every pmdesk tool name in the prompt is a registered tool', () => {
  const registered = ['pmdesk_propose_action', 'pmdesk_confirm_action', 'pmdesk_skill', 'pmdesk_query', 'pmdesk_kb', 'pmdesk_read_doc', 'pmdesk_intake']
  const names = [...new Set([...prompt.matchAll(/pmdesk_[a-z_]+/g)].map((m) => m[0]))]
  assert.ok(names.length >= 4, 'prompt should reference several pmdesk tools')
  for (const name of names) {
    assert.ok(registered.includes(name), `prompt references unregistered tool ${name}`)
  }
})

test('every pmdesk_query kind in the prompt is in the runtime enum', () => {
  const kinds = [...new Set([...prompt.matchAll(/pmdesk_query\s+kind=([a-zA-Z]+)/g)].map((m) => m[1]))]
  assert.ok(kinds.length >= 5, `expected several kind references, got ${kinds.join(',')}`)
  const drift = kinds.filter((kind) => !QUERY_KINDS.includes(kind))
  assert.deepEqual(drift, [], `prompt kinds not in QUERY_KINDS: ${drift.join(', ')}`)
})

test('every pmdesk_kb op in the prompt is in the runtime enum', () => {
  const ops = new Set()
  for (const m of prompt.matchAll(/op=([a-zA-Z/]+)/g)) {
    for (const token of m[1].split('/')) {
      if (/^[a-zA-Z]+$/.test(token)) ops.add(token)
    }
  }
  assert.ok(ops.size >= 5, `expected several op references, got ${[...ops].join(',')}`)
  const drift = [...ops].filter((op) => !KB_OPS.includes(op))
  assert.deepEqual(drift, [], `prompt ops not in KB_OPS: ${drift.join(', ')}`)
})

test('every action name referenced by prompt or payload docs is in the closed action list', () => {
  const candidates = new Set()
  // payload doc entries: 'action_name：{...}'
  for (const m of actionCorpus.matchAll(/\n\s*'([a-z_]{4,})：/g)) candidates.add(m[1])
  // bullet labels: "- action_name：{...}"
  for (const m of actionCorpus.matchAll(/^\s*-\s+([a-z_]{4,})：/gm)) candidates.add(m[1])
  // slash-separated parenthetical lists: （create_project / create_iteration / ...）
  for (const group of actionCorpus.matchAll(/（([^（）]*?\/[^（）]*?)）/g)) {
    for (const token of group[1].split('/')) {
      const clean = token.trim().replace(/等$/, '')
      if (/^[a-z_]{4,}$/.test(clean) && !NON_ACTIONS.has(clean)) candidates.add(clean)
    }
  }
  // action names directly followed by a paren: publish_wiki_pages（{...}）
  for (const m of actionCorpus.matchAll(/([a-z_]{4,})（/g)) {
    if (!NON_ACTIONS.has(m[1])) candidates.add(m[1])
  }
  assert.ok(candidates.size >= 5, `expected several action references, got ${[...candidates].join(',')}`)
  const drift = [...candidates].filter((action) => !ACTION_NAMES.includes(action))
  assert.deepEqual(drift, [], `prompt actions not in ACTION_NAMES: ${drift.join(', ')}`)
})

test('every registered action is documented in the prompts or a skill file', () => {
  // Skill-gated actions are documented in the SKILL.md the prompt tells the
  // agent to load for that stage, so the contract corpus is the whole agent
  // source (both prompt sections) plus the shipped skills.
  const skillDocs = fs.readdirSync(new URL('../skills', import.meta.url)).map((name) => {
    const file = new URL(`../skills/${name}/SKILL.md`, import.meta.url)
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  }).join('\n')
  const corpus = `${src}\n${skillDocs}`
  const missing = ACTION_NAMES.filter((action) => !new RegExp(`\\b${action}\\b`).test(corpus))
  assert.deepEqual(missing, [], `ACTIONS documented nowhere: ${missing.join(', ')}`)
})

test('the bundle action list stays inside the kernel closed list', async () => {
  const kernel = await import('@pmdesk/kernel')
  const kernelActions = kernel.actionsList.ACTION_NAMES
  const drift = ACTION_NAMES.filter((action) => !kernelActions.includes(action))
  assert.deepEqual(drift, [], `bundle actions missing from kernel ACTION_NAMES: ${drift.join(', ')}`)
})

test('tool renders no longer slice output at 4000 characters', () => {
  assert.doesNotMatch(src, /slice\(0, 4000\)/)
  assert.doesNotMatch(src, /已截断显示/)
  assert.doesNotMatch(src, /preview\.length > 4000/)
})

test('the prompt no longer references the docs kind that did not exist (rule 19 fix)', () => {
  const rule19 = prompt.match(/19\. 流程图与原型都由技能产出[\s\S]*?\n20\./)?.[0] || ''
  assert.ok(rule19, 'rule 19 not found')
  assert.match(rule19, /pmdesk_query kind=docs 查设计规范记忆文档索引/)
  assert.match(rule19, /pmdesk_read_doc 按 relPath 深读对应正文/)
})

test('the rule 9 kind enum is exactly the runtime QUERY_KINDS list', () => {
  const rule9 = prompt.match(/9\. pmdesk_query 可查（kind 枚举）：([^\n]+?)。/)?.[1] || ''
  assert.ok(rule9, 'rule 9 kind enum not found')
  const kinds = [...rule9.matchAll(/([a-z]+)/g)].map((m) => m[1])
  assert.deepEqual([...kinds].sort(), [...QUERY_KINDS].sort(), 'rule 9 enum drifted from QUERY_KINDS')
})

test('every systemPrompt.section call registers with interpolate: false', () => {
  const calls = src.match(/systemPrompt\.section\(\{[\s\S]*?\n\s*\}\)/g) || []
  assert.ok(calls.length >= 1, 'expected at least one systemPrompt.section call')
  for (const call of calls) {
    assert.match(call, /interpolate:\s*false/, `section call missing interpolate: false:\n${call}`)
  }
})
