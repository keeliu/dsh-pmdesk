import test from 'node:test'
import assert from 'node:assert/strict'
import { api } from './helpers.mjs'

const { API_VERSION } = await import('../src/server/api-version.mjs')

test('the contract version is 12', () => {
  assert.equal(API_VERSION, 12)
})

test('/health carries the apiVersion contract number', async () => {
  const res = await api.handleApi({ method: 'GET', pathname: '/health', role: 'pm' })
  assert.equal(res.status, 200)
  assert.equal(res.body.apiVersion, API_VERSION)
})

test('/version carries the same apiVersion', async () => {
  const res = await api.handleApi({ method: 'GET', pathname: '/version', role: 'pm' })
  assert.equal(res.status, 200)
  assert.equal(res.body.apiVersion, API_VERSION)
})
