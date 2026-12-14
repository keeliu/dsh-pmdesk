/**
 * prd-prototype skill source contract: the skill must demand one self-contained
 * interactive html per page, read design specs through knowledge +
 * pmdesk_read_doc, and obey the inline-script discipline the kernel enforces.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const skill = fs.readFileSync(new URL('../skills/prd-prototype/SKILL.md', import.meta.url), 'utf8')

test('each page carries an html field with the interactive page contract', () => {
  assert.match(skill, /"html"/)
  assert.match(skill, /自包含交互页面/)
  assert.match(skill, /真实控件/)
  assert.match(skill, /状态切换控件/)
  assert.match(skill, /\?page=N/)
})

test('design tokens come from kernel-injected CSS variables only', () => {
  assert.match(skill, /--page-accent/)
  assert.match(skill, /--page-radius/)
  assert.match(skill, /--page-font-size/)
  assert.match(skill, /不得硬编码其它品牌色/)
})

test('interaction discipline: inline scripts with addEventListener, no handlers or javascript URLs', () => {
  assert.match(skill, /内联 `<script>`/)
  assert.match(skill, /addEventListener/)
  assert.match(skill, /禁止 `on\*` 属性/)
  assert.match(skill, /`javascript:` URL/)
  assert.match(skill, /无任何外部资源/)
})

test('missing analysis content is marked instead of invented', () => {
  assert.match(skill, /分析未提供/)
  assert.match(skill, /不得编造字段/)
})

test('design specs are read via knowledge plus pmdesk_read_doc, not a docs kind', () => {
  assert.match(skill, /pmdesk_query kind=knowledge/)
  assert.match(skill, /pmdesk_read_doc/)
  assert.doesNotMatch(skill, /kind=docs/)
})
