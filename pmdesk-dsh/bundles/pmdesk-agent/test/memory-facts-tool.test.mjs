/**
 * propose_memory_facts tooling contract: the closed action, the pmdesk-memory
 * skill gate, project scoping, prompt rule 24, the pack registration and the
 * pmdesk-memory SKILL.md proposed-only contract.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const src = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8')
const skills = fs.readFileSync(new URL('../skills.mjs', import.meta.url), 'utf8')
const memorySkill = fs.readFileSync(new URL('../skills/pmdesk-memory/SKILL.md', import.meta.url), 'utf8')

test('propose_memory_facts is in the closed action list and gated on pmdesk-memory', () => {
  assert.match(src, /'propose_memory_facts',/)
  assert.match(src, /propose_memory_facts: \{ any: \['pmdesk-memory'\]/)
})

test('the action is project-scoped in the proposal tool', () => {
  assert.match(src, /\['publish_baseline', 'generate_memory_doc', 'propose_memory_facts', 'publish_wiki_pages', 'request_wiki_compile', 'save_wiki_drafts', 'archive_wiki_page'\]\.includes\(args\.action\)/)
})

test('prompt rule 24 directs fact harvesting through the memory fact chain', () => {
  const rule24 = src.match(/24\. 会话事实沉淀走记忆事实链路[\s\S]*?`/)?.[0] || ''
  assert.ok(rule24, 'rule 24 not found')
  assert.match(rule24, /pmdesk-memory/)
  assert.match(rule24, /kind=facts/)
  assert.match(rule24, /kind=memory/)
  assert.match(rule24, /propose_memory_facts/)
  assert.match(rule24, /sessionId/)
  assert.match(rule24, /assumption\/pending/)
  assert.match(rule24, /不要自行确认/)
})

test('the pack registers pmdesk-memory with its SKILL.md as the source', () => {
  assert.match(skills, /name: 'pmdesk-memory'/)
  assert.match(skills, /readSkill\('pmdesk-memory'\)/)
})

test('the pmdesk-memory skill carries the fact contract and proposed-only rules', () => {
  assert.match(memorySkill, /propose_memory_facts/)
  assert.match(memorySkill, /inserted\/duplicates\/conflicts\/items/)
  assert.match(memorySkill, /source\.type='session'/)
  assert.match(memorySkill, /messageId/)
  assert.match(memorySkill, /逐字/)
  assert.match(memorySkill, /evidence/)
  assert.match(memorySkill, /assumption/)
  assert.match(memorySkill, /不自动覆盖/)
  assert.match(memorySkill, /kind=facts/)
  assert.match(memorySkill, /绝不/)
})
