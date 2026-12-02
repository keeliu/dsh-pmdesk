import test from 'node:test'
import assert from 'node:assert/strict'
import * as permission from '../permission.mjs'

function fakeService(overrides = {}) {
  const calls = []
  const service = {
    names: ['read-only', 'workspace-write', 'danger-full-access'],
    defaultPreset: 'workspace-write',
    optionOf(name) {
      return { value: name, name: name.toUpperCase(), description: 'host description' }
    },
    current(events) {
      return events.length ? events[events.length - 1].preset : 'read-only'
    },
    set(session, name) {
      calls.push({ session, name })
      session.events.push({ type: 'permission/preset', preset: name })
    },
    ...overrides,
  }
  return { service, calls }
}

test('catalog keeps host order and overlays Chinese labels for known presets', () => {
  const { service } = fakeService()
  const list = permission.catalog(service)
  assert.deepEqual(list.map((item) => item.id), ['read-only', 'workspace-write', 'danger-full-access'])
  assert.equal(list[0].label, '仅可查看')
  assert.equal(list[1].label, '工作区内修改')
  assert.equal(list[2].label, '完全权限')
  assert.equal(list[2].confirm, true)
})

test('catalog falls back to the built-in three presets without a service', () => {
  const list = permission.catalog(null)
  assert.equal(list.length, 3)
  assert.equal(list[0].id, 'read-only')
})

test('serviceOf resolves only permissionPresets and never agentPresets', () => {
  const { service: permissions } = fakeService()
  const agentPresets = { list: () => [], names: ['analyst'], defaultPreset: 'analyst' }

  const viaGet = { get: (key) => (key === 'permissionPresets' ? permissions : key === 'agentPresets' ? agentPresets : null) }
  assert.equal(permission.serviceOf(viaGet), permissions)

  const onlyAgentPresets = { get: () => undefined, agentPresets }
  assert.equal(permission.serviceOf(onlyAgentPresets), null)

  const viaProperty = { permissionPresets: permissions }
  assert.equal(permission.serviceOf(viaProperty), permissions)
  assert.equal(permission.serviceOf({ permissionPresets: undefined }), null)
})

test('catalog uses the host display name for unknown presets', () => {
  const { service } = fakeService({ names: ['custom-safe'] })
  const list = permission.catalog(service)
  assert.deepEqual(list[0], {
    id: 'custom-safe',
    label: 'CUSTOM-SAFE',
    description: 'host description',
    risk: 'unknown',
    confirm: false,
  })
})

test('currentPreset reads the session events, never the session id', () => {
  const { service } = fakeService()
  const session = { events: [{ preset: 'read-only' }, { preset: 'workspace-write' }] }
  assert.equal(permission.currentPreset(service, session), 'workspace-write')
  assert.equal(permission.currentPreset(service, null), null)
  assert.equal(permission.currentPreset(service, { id: 'pmdesk-R-1' }), null)
})

test('defaultPreset reads the getter', () => {
  const { service } = fakeService()
  assert.equal(permission.defaultPreset(service), 'workspace-write')
  assert.equal(permission.defaultPreset(null), null)
})

test('applyPreset passes the Session object and name to the host', async () => {
  const { service, calls } = fakeService()
  const session = { events: [] }
  await permission.applyPreset(service, session, 'workspace-write')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].session, session)
  assert.equal(calls[0].name, 'workspace-write')
  assert.equal(permission.currentPreset(service, session), 'workspace-write')
})

test('applyPreset reports missing service, missing session and host failures', async () => {
  await assert.rejects(permission.applyPreset(null, {}, 'read-only'), (error) => {
    assert.equal(error.code, 'PERMISSION_UNSUPPORTED')
    assert.equal(error.statusCode, 501)
    return true
  })
  const { service } = fakeService()
  await assert.rejects(permission.applyPreset(service, null, 'read-only'), (error) => {
    assert.equal(error.code, 'PERMISSION_SESSION_MISSING')
    assert.equal(error.statusCode, 409)
    return true
  })
  const failing = fakeService({
    set() {
      throw new Error('sandbox rejected')
    },
  })
  await assert.rejects(permission.applyPreset(failing.service, { events: [] }, 'read-only'), (error) => {
    assert.equal(error.code, 'PERMISSION_SET_FAILED')
    assert.match(error.message, /sandbox rejected/)
    assert.equal(error.detail, 'sandbox rejected')
    return true
  })
})
