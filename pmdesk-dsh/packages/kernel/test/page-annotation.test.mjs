import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  ANNOTATION_START, ANNOTATION_END, annotatedFileName, injectAnnotation,
  validateAnnotatedPage, writeAnnotatedCopy,
} from '../src/server/services/page-annotation.mjs'

const PAGE = '<!doctype html><html lang="zh-CN"><head><title>t</title></head><body><p>正文</p></body></html>'

test('annotatedFileName maps .html/.htm to a .annotated.html sibling name', () => {
  assert.equal(annotatedFileName('a.html'), 'a.annotated.html')
  assert.equal(annotatedFileName('b.htm'), 'b.annotated.html')
  assert.equal(annotatedFileName('c.md'), 'c.md')
})

test('injectAnnotation is idempotent: a second pass returns the page untouched', () => {
  const first = injectAnnotation(PAGE, { pageId: 'spec:1' })
  assert.equal(first.injected, true)
  assert.equal(first.pageId, 'spec:1')
  assert.deepEqual(first.warnings, [])
  assert.ok(first.html.includes(ANNOTATION_START) && first.html.includes(ANNOTATION_END))

  const second = injectAnnotation(first.html, { pageId: 'spec:1' })
  assert.equal(second.injected, false)
  assert.equal(second.html, first.html)

  const checked = validateAnnotatedPage(first.html)
  assert.equal(checked.ok, true, JSON.stringify(checked))
  assert.equal(checked.info.pageId, 'spec:1')
  assert.equal(checked.info.runtime, 'present')
  assert.equal(checked.info.annotationCount, 0)
})

test('force re-injection preserves annotations from the previous annotated copy', () => {
  const seeded = injectAnnotation(PAGE, { pageId: 'spec:2' })
  const block = seeded.html.match(/<script[^>]*id="__ANNOTATIONS__"[^>]*>([\s\S]*?)<\/script>/i)
  const state = JSON.parse(block[1])
  state.annotations = [{ id: 'a-1', category: 'text', comment: '改标题', target: { annoId: 'h-1' } }]
  const withAnno = seeded.html.replace(block[1], JSON.stringify(state).replace(/<\//g, '<\\/'))

  const forced = injectAnnotation(PAGE, { pageId: 'spec:2', force: true, prevAnnotated: withAnno })
  assert.equal(forced.injected, true)
  assert.equal(forced.preserved, 1)
  const checked = validateAnnotatedPage(forced.html)
  assert.equal(checked.ok, true, JSON.stringify(checked))
  assert.equal(checked.info.annotationCount, 1)
})

test('injection warns on missing html tag, CSP meta and missing body close', () => {
  const fragment = '<p>fragment</p>'
  const result = injectAnnotation(fragment, { pageId: 'spec:3' })
  assert.ok(result.warnings.some((item) => item.includes('<html>')), JSON.stringify(result.warnings))
  assert.ok(result.warnings.some((item) => item.includes('</body>')), JSON.stringify(result.warnings))

  const withCsp = injectAnnotation('<html><head><meta http-equiv="content-security-policy" content="default-src none"></head><body></body></html>', { pageId: 'spec:4' })
  assert.ok(withCsp.warnings.some((item) => item.includes('CSP')), JSON.stringify(withCsp.warnings))
})

test('validateAnnotatedPage flags a stripped runtime, a missing block and corrupt JSON', () => {
  const injected = injectAnnotation(PAGE, { pageId: 'spec:5' }).html

  const noRuntime = injected.replace(/<script[^>]*id="__ANNOT_RUNTIME__"[\s\S]*?<\/script>/i, '')
  const runtimeCheck = validateAnnotatedPage(noRuntime)
  assert.equal(runtimeCheck.ok, false)
  assert.ok(runtimeCheck.errors.some((item) => item.includes('运行时')), JSON.stringify(runtimeCheck.errors))

  const noBlock = injected.replace(/<script[^>]*id="__ANNOTATIONS__"[\s\S]*?<\/script>/i, '')
  const blockCheck = validateAnnotatedPage(noBlock)
  assert.equal(blockCheck.ok, false)
  assert.ok(blockCheck.errors.some((item) => item.includes('数据块')), JSON.stringify(blockCheck.errors))

  const corrupt = injected.replace('"schemaVersion": "1.0"', '"schemaVersion": ')
  const corruptCheck = validateAnnotatedPage(corrupt)
  assert.equal(corruptCheck.ok, false)
  assert.ok(corruptCheck.errors.some((item) => item.includes('解析失败')), JSON.stringify(corruptCheck.errors))
})

test('writeAnnotatedCopy writes the sibling file and preserves reviewer annotations on rewrite', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmdesk-ann-'))
  try {
    const target = path.join(dir, '07-deliverables', 'spec.html')
    const first = writeAnnotatedCopy(target, PAGE, 'spec:6')
    assert.equal(first.preserved, 0)
    assert.ok(fs.existsSync(first.absPath))
    assert.equal(path.basename(first.absPath), 'spec.annotated.html')

    const firstHtml = fs.readFileSync(first.absPath, 'utf8')
    const block = firstHtml.match(/<script[^>]*id="__ANNOTATIONS__"[^>]*>([\s\S]*?)<\/script>/i)
    const state = JSON.parse(block[1])
    state.annotations = [{ id: 'a-9', category: 'layout', comment: '间距加大', target: { selector: '.row' } }]
    fs.writeFileSync(first.absPath, firstHtml.replace(block[1], JSON.stringify(state).replace(/<\//g, '<\\/')), 'utf8')

    const second = writeAnnotatedCopy(target, PAGE, 'spec:6')
    assert.equal(second.preserved, 1)
    const checked = validateAnnotatedPage(fs.readFileSync(first.absPath, 'utf8'))
    assert.equal(checked.ok, true, JSON.stringify(checked))
    assert.equal(checked.info.annotationCount, 1)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
