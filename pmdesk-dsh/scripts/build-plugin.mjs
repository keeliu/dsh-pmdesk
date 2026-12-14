/**
 * Builds dist/pmdesk-plugin-<version>.zip from the three DSH bundles.
 *
 * 1. The three bundle versions must be identical — a mismatched set is the
 *    root cause of "接口不存在" on a second DSH install, so it aborts here.
 * 2. Only the files listed in each package.json `files` field are packed
 *    (test/, lockfiles and stray backups never ship).
 * 3. The zip contains pmdesk-kernel/ pmdesk-agent/ pmdesk-workbench/ at the
 *    root, matching the layout of the bundles/ directory.
 *
 * Usage: node scripts/build-plugin.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '..')
const BUNDLES = ['pmdesk-kernel', 'pmdesk-agent', 'pmdesk-workbench']

function fail(message) {
  console.error('[build-plugin] ' + message)
  process.exit(1)
}

function expandPattern(dir, pattern) {
  if (pattern.endsWith('/**')) {
    const base = pattern.slice(0, -3)
    const start = base ? path.join(dir, base) : dir
    if (!fs.existsSync(start)) return []
    const files = []
    const walk = (cursor) => {
      for (const entry of fs.readdirSync(cursor, { withFileTypes: true })) {
        const full = path.join(cursor, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (entry.isFile()) files.push(full)
      }
    }
    walk(start)
    return files
  }
  const sep = pattern.lastIndexOf('/')
  const base = sep >= 0 ? pattern.slice(0, sep) : ''
  const name = sep >= 0 ? pattern.slice(sep + 1) : pattern
  const dirPath = path.join(dir, base)
  if (!name.includes('*')) {
    const full = path.join(dir, pattern)
    return fs.existsSync(full) ? [full] : []
  }
  if (!fs.existsSync(dirPath)) return []
  const matcher = new RegExp('^' + name.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$')
  return fs.readdirSync(dirPath)
    .filter((entry) => matcher.test(entry) && fs.statSync(path.join(dirPath, entry)).isFile())
    .map((entry) => path.join(dirPath, entry))
}

function crc32(buffer) {
  let crc = 0xffffffff
  for (const byte of buffer) {
    crc ^= byte
    for (let i = 0; i < 8; i += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
  }
  return (crc ^ 0xffffffff) >>> 0
}

function buildZip(entries) {
  const chunks = []
  const central = []
  let offset = 0
  const now = new Date()
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8')
    const crc = crc32(data)
    const compressed = zlib.deflateRawSync(data, { level: 9 })
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(8, 8)
    local.writeUInt16LE(dosTime, 10)
    local.writeUInt16LE(dosDate, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    chunks.push(local, nameBuf, compressed)
    const head = Buffer.alloc(46)
    head.writeUInt32LE(0x02014b50, 0)
    head.writeUInt16LE(20, 4)
    head.writeUInt16LE(20, 6)
    head.writeUInt16LE(0x0800, 8)
    head.writeUInt16LE(8, 10)
    head.writeUInt16LE(dosTime, 12)
    head.writeUInt16LE(dosDate, 14)
    head.writeUInt32LE(crc, 16)
    head.writeUInt32LE(compressed.length, 20)
    head.writeUInt32LE(data.length, 24)
    head.writeUInt16LE(nameBuf.length, 28)
    head.writeUInt32LE(offset, 42)
    central.push(head, nameBuf)
    offset += local.length + nameBuf.length + compressed.length
  }
  const centralSize = central.reduce((sum, buf) => sum + buf.length, 0)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralSize, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...chunks, ...central, end])
}

const manifests = {}
for (const name of BUNDLES) {
  const manifestPath = path.join(root, 'bundles', name, 'package.json')
  if (!fs.existsSync(manifestPath)) fail(`缺少插件包清单：${manifestPath}`)
  manifests[name] = { dir: path.join(root, 'bundles', name), manifest: JSON.parse(fs.readFileSync(manifestPath, 'utf8')) }
}
const versions = Object.fromEntries(BUNDLES.map((name) => [name, manifests[name].manifest.version || '']))
const distinct = [...new Set(Object.values(versions).filter(Boolean))]
if (distinct.length !== 1) {
  fail(`三个插件包版本不一致：${BUNDLES.map((name) => `${name}=${versions[name] || '空'}`).join('，')}。请先对齐 package.json 的 version 再打包。`)
}
const version = distinct[0]
if (!version) fail('插件包版本号为空。')

const entries = []
for (const name of BUNDLES) {
  const { dir, manifest } = manifests[name]
  for (const pattern of manifest.files || []) {
    for (const full of expandPattern(dir, pattern)) {
      entries.push({ name: `${name}/${path.relative(dir, full).split(path.sep).join('/')}`, data: fs.readFileSync(full) })
    }
  }
}
if (!entries.length) fail('没有任何可打包的文件。')

const outDir = path.join(root, 'dist')
fs.mkdirSync(outDir, { recursive: true })
const outPath = path.join(outDir, `pmdesk-plugin-${version}.zip`)
fs.writeFileSync(outPath, buildZip(entries))
const byBundle = Object.fromEntries(BUNDLES.map((name) => [name, entries.filter((entry) => entry.name.startsWith(name + '/')).length]))
console.log(`[build-plugin] 版本 ${version}，共 ${entries.length} 个文件（kernel ${byBundle['pmdesk-kernel']} / agent ${byBundle['pmdesk-agent']} / workbench ${byBundle['pmdesk-workbench']}）`)
console.log(`[build-plugin] 已生成 ${path.relative(process.cwd(), outPath)}`)
