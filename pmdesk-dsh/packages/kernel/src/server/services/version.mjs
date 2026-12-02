/**
 * Version report for the DSH settings page: what is loaded, where it came
 * from, and whether the files on disk changed after the process started.
 * Read-only on purpose — updating is the host's job, not the workbench's.
 */
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { dataRoot } from '../db.mjs'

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
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    dataDir: dataRoot,
    sourceRoot: root || '',
    bundles,
  }
}
