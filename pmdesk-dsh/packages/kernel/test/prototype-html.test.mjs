import test from 'node:test'
import assert from 'node:assert/strict'
import { renderPrototypePage } from '../src/server/services/prototype-html.mjs'

const prototype = {
  pages: [
    { name: '客户列表', functions: [{ name: '查询客户' }, '导出客户'] },
    { name: '客户详情', functions: ['查看档案'] },
  ],
}

test('a page renders with its name, functions and the five states', () => {
  const result = renderPrototypePage(prototype, 0)
  assert.equal(result.status, 200)
  assert.match(result.body, /客户列表/)
  assert.match(result.body, /查询客户/)
  assert.match(result.body, /导出客户/)
  for (const label of ['默认态', '空态', '加载中', '错误态', '无权限']) {
    assert.match(result.body, new RegExp(label))
  }
  assert.equal(result.index, 0)
  assert.equal(result.pages, 2)
})

test('the renderer is self-contained and script free', () => {
  const { body } = renderPrototypePage(prototype, 1)
  assert.doesNotMatch(body, /<script/i)
  assert.doesNotMatch(body, /\son[a-z]+\s*=/i)
  assert.doesNotMatch(body, /https?:\/\//i)
  assert.match(body, /default-src 'none'/)
})

test('an out of range page index is clamped to the last page', () => {
  const result = renderPrototypePage(prototype, 99)
  assert.equal(result.index, 1)
  assert.match(result.body, /客户详情/)
})

test('a prototype without pages is reported instead of rendering a blank page', () => {
  const result = renderPrototypePage({ pages: [] }, 0)
  assert.equal(result.status, 404)
  assert.equal(result.code, 'PROTOTYPE_PAGES_EMPTY')
})

test('html in page names is escaped', () => {
  const result = renderPrototypePage({ pages: [{ name: '<img src=x onerror=alert(1)>', functions: ['a'] }] }, 0)
  assert.doesNotMatch(result.body, /<img src=x/)
  assert.match(result.body, /&lt;img/)
})
