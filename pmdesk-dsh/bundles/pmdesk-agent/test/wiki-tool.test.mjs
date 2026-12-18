/**
 * Wiki compile tooling contract: the three wiki proposal actions enter the
 * closed list, are gated on the pmdesk-wiki skill, and pmdesk_kb exposes the
 * read-only knowledge endpoints project-scoped. index.js runs inside the DSH
 * host, so the tests assert the source contract instead of executing it.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const src = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8')
const skills = fs.readFileSync(new URL('../skills.mjs', import.meta.url), 'utf8')
const wikiSkill = fs.readFileSync(new URL('../skills/pmdesk-wiki/SKILL.md', import.meta.url), 'utf8')
const analysisSkill = fs.readFileSync(new URL('../skills/prd-analysis/SKILL.md', import.meta.url), 'utf8')

test('the wiki proposal actions are in the closed action list', () => {
  for (const action of ['publish_wiki_pages', 'request_wiki_compile', 'save_wiki_drafts', 'archive_wiki_page']) {
    assert.match(src, new RegExp(`'${action}',`), `${action} missing from ACTIONS`)
  }
})

test('the wiki proposal actions require the pmdesk-wiki skill', () => {
  for (const action of ['publish_wiki_pages', 'request_wiki_compile', 'save_wiki_drafts', 'archive_wiki_page']) {
    assert.match(src, new RegExp(`${action}: \\{ any: \\['pmdesk-wiki'\\]`), `${action} missing from SKILL_GATES`)
  }
})

test('the wiki actions are project-scoped in the proposal tool', () => {
  assert.match(src, /'publish_wiki_pages', 'request_wiki_compile', 'save_wiki_drafts', 'archive_wiki_page'\]\.includes\(args\.action\)/)
})

test('pmdesk_kb is registered with read-only knowledge ops', () => {
  assert.match(src, /name: 'pmdesk_kb'/)
  const enumLine = src.match(/export const KB_OPS = \[[\s\S]*?\]/)?.[0] || ''
  assert.ok(enumLine, 'KB_OPS registry not found')
  assert.match(src, /enum: KB_OPS/)
  for (const op of ['sources', 'search', 'pages', 'page', 'ask', 'askHistory', 'gaps', 'graph', 'coverage', 'jobs', 'job', 'ontology']) {
    assert.match(enumLine, new RegExp(`'${op}'`), `pmdesk_kb op ${op} missing`)
  }
  assert.match(src, /写操作（发页面草稿、请求编译、归档页面）必须走 pmdesk_propose_action/)
})

test('pmdesk_kb hits the knowledge and wiki routes project-scoped', () => {
  assert.match(src, /\/projects\/\$\{projectId\}\/knowledge\/sources/)
  assert.match(src, /\/projects\/\$\{projectId\}\/knowledge\/search/)
  assert.match(src, /\/projects\/\$\{projectId\}\/knowledge\/ask/)
  assert.match(src, /\/projects\/\$\{projectId\}\/knowledge\/ontology/)
  assert.match(src, /\/projects\/\$\{projectId\}\/wiki\/pages/)
  assert.match(src, /\/projects\/\$\{projectId\}\/wiki\/jobs/)
  assert.match(src, /op=ask 需要不少于 4 字的问题/)
})

test('prompt rule 23 directs KB-first retrieval before analysis and page-first conflicts', () => {
  const rule23 = src.match(/23\. 需求分析相关环节开工前[\s\S]*?`/)?.[0] || ''
  assert.ok(rule23, 'rule 23 not found')
  assert.match(rule23, /pmdesk_kb/)
  assert.match(rule23, /op=search/)
  assert.match(rule23, /op=pages/)
  assert.match(rule23, /op=ontology/)
  assert.match(rule23, /以已发布页面为准/)
  assert.match(rule23, /request_wiki_compile/)
  assert.match(rule23, /archive_wiki_page/)
  assert.match(rule23, /不静默覆盖/)
  assert.match(rule23, /建议补充资料/)
})

test('prompt rule 22 directs wiki writes through proposals and draft honesty', () => {
  const rule22 = src.match(/22\. 项目知识库用 pmdesk_kb 只读查询[\s\S]*?`/)?.[0] || ''
  assert.ok(rule22, 'rule 22 not found')
  assert.match(rule22, /publish_wiki_pages/)
  assert.match(rule22, /request_wiki_compile/)
  assert.match(rule22, /archive_wiki_page/)
  assert.match(rule22, /先加载 pmdesk-wiki 技能/)
  assert.match(rule22, /草稿不会进入检索与问答/)
  assert.match(rule22, /不要声称已发布/)
})

test('the pack registers pmdesk-wiki with its SKILL.md as the source', () => {
  assert.match(skills, /name: 'pmdesk-wiki'/)
  assert.match(skills, /readSkill\('pmdesk-wiki'\)/)
})

test('the pmdesk-wiki skill enforces citations, closed types and publish honesty', () => {
  for (const type of ['overview', 'module', 'feature', 'process', 'rule', 'integration', 'term', 'role', 'design-spec', 'faq', 'decision', 'unverified']) {
    assert.match(wikiSkill, new RegExp(type), `page type ${type} missing`)
  }
  assert.match(wikiSkill, /citations\[\]\.source/)
  assert.match(wikiSkill, /page:<页面id>/)
  assert.match(wikiSkill, /unverified 页面并标注「待核实」/)
  assert.match(wikiSkill, /action=publish_wiki_pages/)
  assert.match(wikiSkill, /action=save_wiki_drafts/)
  assert.match(wikiSkill, /action=request_wiki_compile/)
  assert.match(wikiSkill, /action=archive_wiki_page/)
  assert.match(wikiSkill, /状态是 draft 时只能说「待发布」/)
  assert.match(wikiSkill, /标 stale/)
  assert.match(wikiSkill, /增量重编译/)
})

test('the prd-analysis skill retrieves the knowledge base before analysis', () => {
  assert.match(analysisSkill, /pmdesk_kb/)
  assert.match(analysisSkill, /op=search/)
  assert.match(analysisSkill, /op=pages/)
  assert.match(analysisSkill, /op=ask/)
  assert.match(analysisSkill, /op=ontology/)
  assert.match(analysisSkill, /先检索知识库再分析/)
  assert.match(analysisSkill, /与已发布页面冲突时以页面为准/)
  assert.match(analysisSkill, /request_wiki_compile/)
  assert.match(analysisSkill, /archive_wiki_page/)
  assert.match(analysisSkill, /不静默覆盖/)
})
