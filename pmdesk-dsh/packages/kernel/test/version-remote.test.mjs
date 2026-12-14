/**
 * Remote version comparison: fixture injection keeps the tests off the
 * network; the real git path is exercised only through the live check.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { api } from './helpers.mjs'

const version = await import('../src/server/services/version.mjs')

const LOCAL = {}
for (const name of ['pmdesk-kernel', 'pmdesk-agent', 'pmdesk-workbench']) {
  const manifest = new URL('../../../bundles/' + name + '/package.json', import.meta.url)
  LOCAL[name] = JSON.parse(fs.readFileSync(manifest, 'utf8')).version
}

function fixtureRun({ bundles = {}, apiVersion = 12 } = {}) {
  return async (url, branch, dir) => {
    const base = path.join(dir, 'pmdesk-dsh')
    const merged = Object.assign({}, LOCAL, bundles)
    for (const [name, value] of Object.entries(merged)) {
      const bundleDir = path.join(base, 'bundles', name)
      fs.mkdirSync(bundleDir, { recursive: true })
      fs.writeFileSync(path.join(bundleDir, 'package.json'), JSON.stringify({ name: '@local/' + name, version: value }))
    }
    if (apiVersion !== null) {
      const apiDir = path.join(base, 'packages', 'kernel', 'src', 'server')
      fs.mkdirSync(apiDir, { recursive: true })
      fs.writeFileSync(path.join(apiDir, 'api-version.mjs'), `export const API_VERSION = ${apiVersion}\n`)
    }
    return { url, branch }
  }
}

test('a forced check compares each bundle against the remote and reports same', async () => {
  const remote = await version.remoteVersionInfo({ force: true, run: fixtureRun() })
  assert.equal(remote.ok, true)
  assert.equal(remote.error, null)
  assert.equal(remote.apiVersion.local, 12)
  assert.equal(remote.apiVersion.remote, 12)
  assert.equal(remote.outdated, false)
  assert.equal(remote.bundles.length, 3)
  for (const bundle of remote.bundles) {
    assert.equal(bundle.state, 'same')
    assert.equal(bundle.localVersion, bundle.remoteVersion)
  }
})

test('a newer remote version marks the bundle outdated', async () => {
  const remote = await version.remoteVersionInfo({
    force: true,
    run: fixtureRun({ bundles: { 'pmdesk-kernel': '0.2.0' }, apiVersion: 13 }),
  })
  assert.equal(remote.ok, true)
  assert.equal(remote.outdated, true)
  const kernel = remote.bundles.find((bundle) => bundle.name === 'pmdesk-kernel')
  assert.equal(kernel.state, 'outdated')
  assert.equal(kernel.remoteVersion, '0.2.0')
  assert.equal(remote.apiVersion.remote, 13)
  const agent = remote.bundles.find((bundle) => bundle.name === 'pmdesk-agent')
  assert.equal(agent.state, 'same')
})

test('a remote missing a bundle marks the local side ahead', async () => {
  const remote = await version.remoteVersionInfo({
    force: true,
    run: fixtureRun({ bundles: { 'pmdesk-workbench': '' } }),
  })
  const workbench = remote.bundles.find((bundle) => bundle.name === 'pmdesk-workbench')
  assert.equal(workbench.state, 'ahead')
  assert.equal(workbench.remoteVersion, '')
})

test('the result is cached for five minutes and reused without a forced run', async () => {
  await version.remoteVersionInfo({ force: true, run: fixtureRun({ bundles: { 'pmdesk-kernel': '0.3.0' } }) })
  let called = false
  const cached = await version.remoteVersionInfo({ run: async () => { called = true } })
  assert.equal(cached.cached, true)
  assert.equal(called, false, 'cached result must not re-run the clone')
  assert.equal(cached.bundles.find((bundle) => bundle.name === 'pmdesk-kernel').remoteVersion, '0.3.0')
})

test('a failing clone reports ok=false with the git error, never throws', async () => {
  const remote = await version.remoteVersionInfo({
    force: true,
    run: async () => { throw new Error('网络不可达') },
  })
  assert.equal(remote.ok, false)
  assert.match(remote.error, /网络不可达/)
  assert.equal(remote.bundles.length, 0)
})

test('collectRemoteFiles tolerates missing manifests and api-version files', () => {
  const dir = fs.mkdtempSync(path.join(process.env.TEMP || '/tmp', 'pmdesk-fixture-'))
  try {
    const collected = version.collectRemoteFiles(dir)
    assert.deepEqual(collected, { bundles: { 'pmdesk-kernel': '', 'pmdesk-agent': '', 'pmdesk-workbench': '' }, apiVersion: null })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('the configured remote url and branch are honoured through the settings service', async () => {
  await api.handleApi({ method: 'PUT', pathname: '/settings/global', role: 'admin', body: { values: { 'update.remoteUrl': 'https://example.com/team/repo.git', 'update.remoteBranch': 'release' } } })
  let seen = null
  await version.remoteVersionInfo({ force: true, run: async (url, branch) => { seen = { url, branch } } })
  assert.deepEqual(seen, { url: 'https://example.com/team/repo.git', branch: 'release' })
})
