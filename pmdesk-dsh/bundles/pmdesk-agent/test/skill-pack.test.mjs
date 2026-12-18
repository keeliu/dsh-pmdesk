/**
 * Skill pack 1.5.0 contract: the pack version, the new page-annotator
 * registration, and the reworked prd-design-spec confirm-first wording.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { SKILL_PACK, SKILLS } from '../skills.mjs'

const skillFile = (slug) => fs.readFileSync(new URL(`../skills/${slug}/SKILL.md`, import.meta.url), 'utf8')

test('the agent pack reports qoder-prd-skill-pack@1.5.0', () => {
  assert.deepEqual(SKILL_PACK, { name: 'qoder-prd-skill-pack', version: '1.5.0' })
  assert.equal(SKILLS.length >= 14, true)
})

test('page-annotator is registered with review stages and the reading contract', () => {
  const entry = SKILLS.find((item) => item.name === 'page-annotator')
  assert.ok(entry, 'page-annotator is not registered')
  assert.deepEqual(entry.stages, ['prototype', 'review', 'spec'])
  assert.match(entry.content, /__ANNOTATIONS__/)
  assert.match(entry.content, /pmdesk_read_doc/)
  assert.match(entry.content, /annotated\.html/)
})

test('page-annotator teaches the data contract and proposal routing', () => {
  const body = skillFile('page-annotator')
  assert.match(body, /schemaVersion/)
  assert.match(body, /pageId/)
  assert.match(body, /annotations/)
  assert.match(body, /update_analysis/)
  assert.match(body, /generate_prototype/)
  assert.match(body, /regenerate_spec/)
  assert.match(body, /ANNO-\d+/)
})

test('prd-design-spec prefers the user spec and confirms before writing', () => {
  const body = skillFile('prd-design-spec')
  assert.match(body, /用户提供规范优先/)
  assert.match(body, /提案/)
  assert.match(body, /确认/)
  assert.match(body, /designSpec/)
  assert.match(body, /design-spec/)
})

test('annotated copy sections land in assemble, visuals and quality skills', () => {
  for (const slug of ['prd-assemble', 'prd-visuals', 'prd-prototype', 'prd-quality']) {
    const body = skillFile(slug)
    assert.match(body, /标注副本/, `${slug} must mention the annotated copy`)
  }
  assert.match(skillFile('prd-quality'), /ANN-01/)
  assert.match(skillFile('prd-quality'), /ANN-02/)
})

test('prd-discovery reads requirement attachments before grilling', () => {
  const entry = SKILLS.find((item) => item.name === 'prd-discovery')
  assert.ok(entry, 'prd-discovery is not registered')
  assert.match(entry.content, /attachments/)
  assert.match(entry.content, /pmdesk_read_doc 按 relPath 逐份深读/)
  assert.match(entry.content, /不虚构正文/)
})
