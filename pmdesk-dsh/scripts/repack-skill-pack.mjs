#!/usr/bin/env node
/**
 * Repack a raw prd-skill-pack zip into the canonical kernel seed layout:
 *
 *   skills/<slug>/**        (verbatim entries, no outer folder)
 *   manifest.json           { name, version, skills: [{ name }] }
 *
 * The kernel's importSkillPack strips a single top-level folder and matches
 * entries against `skills/<slug>/...`, and ensureSeedSkills relies on the
 * manifest's skill list to import newly added skills. Raw packs (root `skills/`
 * folder, no manifest) would be stripped down to `<slug>/...` and never import.
 *
 * Usage: node scripts/repack-skill-pack.mjs <source.zip> <seed.zip> [--version 1.5.0]
 */
import fs from 'node:fs'
import path from 'node:path'
import { readZip } from '../packages/kernel/src/server/services/zip.mjs'
import { zipSync, strToU8 } from '../packages/kernel/node_modules/fflate/esm/index.mjs'

const args = process.argv.slice(2)
const source = args.find((arg) => !arg.startsWith('--'))
const rest = args.filter((arg) => arg !== source)
const target = rest.find((arg) => !arg.startsWith('--'))
const versionFlag = rest.indexOf('--version')
const version = versionFlag !== -1 ? rest[versionFlag + 1] : '1.5.0'
if (!source || !target || !/^\d+(\.\d+)*$/.test(version)) {
  console.error('Usage: node scripts/repack-skill-pack.mjs <source.zip> <seed.zip> [--version 1.5.0]')
  process.exit(1)
}

const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/

const entries = readZip(fs.readFileSync(source)).filter((entry) => !entry.directory)
const kept = []
const dropped = []
const slugs = new Map()
for (const entry of entries) {
  const name = String(entry.name).replace(/\\/g, '/')
  const match = /^skills\/([^/]+)\/(.+)$/i.exec(name)
  if (!match) { dropped.push(name); continue }
  const slug = match[1].toLowerCase()
  if (!SLUG_RE.test(slug)) { dropped.push(name); continue }
  kept.push({ name, data: entry.data, slug, inner: match[2] })
  if (!slugs.has(slug)) slugs.set(slug, [])
  slugs.get(slug).push(match[2])
}

if (!kept.length) {
  console.error('源包中没有 skills/<slug>/** 条目，无法重打包')
  process.exit(1)
}
const missingMarkdown = [...slugs.entries()].filter(([, files]) => !files.includes('SKILL.md')).map(([slug]) => slug)
if (missingMarkdown.length) {
  console.error('以下技能缺少 SKILL.md：' + missingMarkdown.join(', '))
  process.exit(1)
}

const fileMap = {}
for (const entry of kept) fileMap[entry.name] = entry.data
// fflate only emits entries we list; directory entries keep readZip's
// directory normalization covered and let folder-only tools see the tree.
const dirs = new Set()
for (const name of Object.keys(fileMap)) {
  const parts = name.split('/')
  for (let i = 1; i < parts.length; i += 1) dirs.add(parts.slice(0, i).join('/') + '/')
}
for (const dir of [...dirs].sort()) fileMap[dir] = strToU8('')
const manifest = {
  name: 'qoder-prd-skill-pack',
  version,
  skills: [...slugs.keys()].sort().map((slug) => ({ name: slug })),
}
fileMap['manifest.json'] = strToU8(JSON.stringify(manifest, null, 2) + '\n')

const bytes = zipSync(fileMap, { level: 6 })
fs.mkdirSync(path.dirname(path.resolve(target)), { recursive: true })
fs.writeFileSync(target, bytes)

// Fidelity check: read the produced zip back and compare per-slug SKILL.md sizes.
const written = readZip(fs.readFileSync(target))
const sizes = new Map()
for (const entry of written) {
  const match = /^skills\/([^/]+)\/SKILL\.md$/i.exec(String(entry.name).replace(/\\/g, '/'))
  if (match) sizes.set(match[1].toLowerCase(), entry.data.length)
}
const mismatched = [...slugs.entries()]
  .map(([slug, files]) => {
    const sourceEntry = kept.find((entry) => entry.slug === slug && entry.inner === 'SKILL.md')
    return { slug, source: sourceEntry.data.length, repacked: sizes.get(slug) }
  })
  .filter((row) => row.source !== row.repacked)

console.log(JSON.stringify({
  source,
  target,
  version,
  entries: kept.length,
  skills: slugs.size,
  slugs: [...slugs.keys()].sort(),
  dropped: dropped.slice(0, 20),
  droppedCount: dropped.length,
  zipBytes: bytes.length,
  mismatched,
}, null, 2))
if (mismatched.length) process.exit(1)
