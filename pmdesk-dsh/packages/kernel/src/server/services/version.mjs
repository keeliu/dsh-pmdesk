/**
 * Version report for the DSH settings page: what is loaded, where it came
 * from, and whether the files on disk changed after the process started.
 * Read-only on purpose — updating is the host's job, not the workbench's.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { dataRoot } from '../db.mjs'
import { API_VERSION } from '../api-version.mjs'
import { readSetting, SETTING_DEFAULTS } from './settings.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)
const BUNDLES = ['pmdesk-kernel', 'pmdesk-agent', 'pmdesk-workbench']

const STARTED_AT = new Date(Date.now() - process.uptime() * 1000).toISOString()

function bundlesRoot() {
  let cursor = __dirname
  for (let depth = 0; depth < 8; depth += 1) {
    const marker = path.join(cursor, 'bundles', 'pmdesk-kernel', 'package.json')
    if (fs.existsSync(marker)) return path.join(cursor, 'bundles')
    const parent = path.dirname(cursor)
    if (parent === cursor) break
    cursor = parent
  }
  return null
}

function bundleEntry(manifest) {
  if (typeof manifest.exports === 'string') return manifest.exports
  const root = manifest.exports && manifest.exports['.']
  if (typeof root === 'string') return root
  if (root && typeof root === 'object' && root.import) return root.import
  return manifest.main || 'index.js'
}

function installedPathOf(packageName) {
  try {
    const resolved = require.resolve(packageName)
    let dir = resolved
    for (let depth = 0; depth < 3; depth += 1) {
      dir = path.dirname(dir)
      if (fs.existsSync(path.join(dir, 'package.json'))) return fs.realpathSync(dir)
    }
    return fs.realpathSync(path.dirname(resolved))
  } catch {
    return null
  }
}

export function versionInfo() {
  const root = bundlesRoot()
  const bundles = BUNDLES.map((name) => {
    const dir = root ? path.join(root, name) : null
    const manifestPath = dir ? path.join(dir, 'package.json') : null
    if (!manifestPath || !fs.existsSync(manifestPath)) {
      return { name, version: '', dir: dir || '', entry: '', mtime: null, installedPath: installedPathOf('@local/' + name), installedStatus: 'missing' }
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    const entry = bundleEntry(manifest)
    const entryPath = path.join(dir, entry)
    let mtime = null
    try {
      mtime = fs.statSync(entryPath).mtime.toISOString()
    } catch {
      mtime = null
    }
    const installed = installedPathOf(manifest.name || ('@local/' + name))
    let installedStatus = 'missing'
    if (installed) {
      const linked = fs.existsSync(path.join(installed, 'package.json'))
        ? path.resolve(installed) === path.resolve(dir)
        : false
      installedStatus = linked ? 'linked' : 'different'
    }
    return {
      name,
      packageName: manifest.name || name,
      version: manifest.version || '',
      dir,
      entry,
      entryPath,
      mtime,
      installedPath: installed || '',
      installedStatus,
    }
  })
  const pendingRestart = bundles.some((bundle) => bundle.mtime && bundle.mtime > STARTED_AT)
  return {
    startedAt: STARTED_AT,
    pendingRestart,
    apiVersion: API_VERSION,
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    dataDir: dataRoot,
    sourceRoot: root || '',
    bundles,
  }
}

// --- remote comparison ------------------------------------------------------

const REMOTE_CACHE_MS = 5 * 60 * 1000
const CLONE_TIMEOUT_MS = 20000
const REMOTE_PATHS = [
  'pmdesk-dsh/bundles/pmdesk-kernel/package.json',
  'pmdesk-dsh/bundles/pmdesk-agent/package.json',
  'pmdesk-dsh/bundles/pmdesk-workbench/package.json',
  'pmdesk-dsh/packages/kernel/src/server/api-version.mjs',
]

let remoteCache = { at: 0, value: null }

function runGit(args, options) {
  return new Promise((resolve, reject) => {
    execFile('git', args, Object.assign({ timeout: CLONE_TIMEOUT_MS, windowsHide: true }, options), (error, stdout, stderr) => {
      if (error) {
        const detail = String(stderr || stdout || error.message).trim().split('\n')[0] || error.message
        reject(new Error(`git ${args[0]} 失败：${detail}`))
        return
      }
      resolve(String(stdout))
    })
  })
}

/** Read the three bundle versions and the contract number out of a checkout. */
export function collectRemoteFiles(root) {
  const bundles = {}
  for (const name of BUNDLES) {
    const manifestPath = path.join(root, 'pmdesk-dsh', 'bundles', name, 'package.json')
    let version = ''
    if (fs.existsSync(manifestPath)) {
      try {
        version = JSON.parse(fs.readFileSync(manifestPath, 'utf8')).version || ''
      } catch {
        version = ''
      }
    }
    bundles[name] = version
  }
  const apiFile = path.join(root, 'pmdesk-dsh', 'packages', 'kernel', 'src', 'server', 'api-version.mjs')
  let apiVersion = null
  if (fs.existsSync(apiFile)) {
    const match = fs.readFileSync(apiFile, 'utf8').match(/export const API_VERSION = (\d+)/)
    apiVersion = match ? Number(match[1]) : null
  }
  return { bundles, apiVersion }
}

/** Shallow clone of the configured branch; only the four manifest files are checked out. */
async function fetchRemoteFiles(url, branch, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmdesk-remote-'))
  try {
    if (run) {
      await run(url, branch, dir)
    } else {
      await runGit(['clone', '--depth', '1', '--filter=blob:none', '--sparse', '--branch', branch, '--', url, dir])
      await runGit(['sparse-checkout', 'set', '--no-cone'].concat(REMOTE_PATHS), { cwd: dir })
    }
    return collectRemoteFiles(dir)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

function compareVersions(localVersion, remoteVersion) {
  const parse = (value) => String(value || '').split('.').slice(0, 3)
    .map((part) => parseInt(part, 10)).filter((n) => !Number.isNaN(n))
  const local = parse(localVersion)
  const remote = parse(remoteVersion)
  if (!local.length && !remote.length) return 'unknown'
  if (!remote.length) return 'ahead'
  if (!local.length) return 'outdated'
  for (let i = 0; i < 3; i += 1) {
    const a = local[i] || 0
    const b = remote[i] || 0
    if (a < b) return 'outdated'
    if (a > b) return 'ahead'
  }
  return 'same'
}

/**
 * Compare the local bundles against the configured git repository. Without a
 * fresh request only the 5-minute cache is returned, so a plain /version call
 * never touches the network.
 */
export async function remoteVersionInfo({ force = false, run } = {}) {
  if (!force && remoteCache.value && Date.now() - remoteCache.at < REMOTE_CACHE_MS) {
    return Object.assign({}, remoteCache.value, { cached: true })
  }
  if (!force && !remoteCache.value) return null
  const url = String(readSetting('global', 'update.remoteUrl') || SETTING_DEFAULTS['update.remoteUrl'])
  const branch = String(readSetting('global', 'update.remoteBranch') || SETTING_DEFAULTS['update.remoteBranch'])
  const checkedAt = new Date().toISOString()
  try {
    const remote = await fetchRemoteFiles(url, branch, run)
    const local = versionInfo()
    const bundles = BUNDLES.map((name) => {
      const localVersion = local.bundles.find((bundle) => bundle.name === name)?.version || ''
      const remoteVersion = remote.bundles[name] || ''
      return { name, localVersion, remoteVersion, state: compareVersions(localVersion, remoteVersion) }
    })
    const value = {
      ok: true,
      checkedAt,
      url,
      branch,
      apiVersion: { local: API_VERSION, remote: remote.apiVersion },
      bundles,
      outdated: bundles.some((bundle) => bundle.state === 'outdated'),
      error: null,
    }
    remoteCache = { at: Date.now(), value }
    return value
  } catch (error) {
    const value = {
      ok: false,
      checkedAt,
      url,
      branch,
      apiVersion: { local: API_VERSION, remote: null },
      bundles: [],
      outdated: false,
      error: String((error && error.message) || error),
    }
    remoteCache = { at: Date.now(), value }
    return value
  }
}
