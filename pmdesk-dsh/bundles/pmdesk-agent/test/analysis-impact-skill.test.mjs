/**
 * Impact contract in the prd-analysis skill: the structured impact payload,
 * the closed changeType enum, feature references, evidence vocabulary and the
 * confirmed/pending evidence rules the kernel gate enforces.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const skill = fs.readFileSync(new URL('../skills/prd-analysis/SKILL.md', import.meta.url), 'utf8')

test('the prd-analysis skill documents the structured impact payload', () => {
  assert.match(skill, /"impact": \{/)
  assert.match(skill, /"applications": \[/)
  assert.match(skill, /"changes": \[/)
  assert.match(skill, /"externalSystems"/)
  assert.match(skill, /"noImpactReason"/)
  assert.match(skill, /"risks"/)
  assert.match(skill, /"pending"/)
})

test('the skill teaches the closed changeType enum and feature references', () => {
  assert.match(skill, /new\|modify\|reuse\|deprecate/)
  assert.match(skill, /reuse\/modify\/deprecate 必填/)
  assert.match(skill, /featureId/)
  assert.match(skill, /已实现/)
  assert.match(skill, /不得引用不匹配的 `featureId`/)
})

test('the skill teaches the evidence vocabulary and confirmed/pending rules', () => {
  assert.match(skill, /feature\|fact\|wiki\|doc\|kb\|qa/)
  assert.match(skill, /feature:ID/)
  assert.match(skill, /fact:ID/)
  assert.match(skill, /wiki:ID@vN/)
  assert.match(skill, /memory-doc:relPath/)
  assert.match(skill, /memory-fact:ID/)
  assert.match(skill, /pmdesk_query kind=impact/)
  assert.match(skill, /confirmed\|pending/)
  assert.match(skill, /置信度低于 0\.6/)
  assert.match(skill, /必须写 `reason`/)
})
