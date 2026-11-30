import fs from 'node:fs'

const asar = process.argv[2]
const outDir = process.argv[3]
const match = process.argv[4] || 'sidebar'
fs.mkdirSync(outDir, { recursive: true })

const fd = fs.openSync(asar, 'r')
const sizeBuf = Buffer.alloc(8)
fs.readSync(fd, sizeBuf, 0, 8, 0)
const headerSize = sizeBuf.readUInt32LE(4)
const headerBuf = Buffer.alloc(headerSize)
fs.readSync(fd, headerBuf, 0, headerSize, 8)
const header = JSON.parse(headerBuf.toString('utf8').replace(/\0+$/, ''))
const baseOffset = 8 + headerSize

const hits = []
function walk(node, prefix) {
  for (const [name, value] of Object.entries(node.files || {})) {
    const full = prefix + '/' + name
    if (value.files) walk(value, full)
    else if (full.includes(match)) hits.push({ full, offset: Number(value.offset), size: value.size })
  }
}
walk(header, '')

for (const hit of hits) {
  const target = outDir + hit.full.replace(/[\\/]/g, '__')
  const buf = Buffer.alloc(hit.size)
  fs.readSync(fd, buf, 0, hit.size, baseOffset + hit.offset)
  fs.writeFileSync(target, buf)
}
fs.closeSync(fd)
console.log(`extracted ${hits.length} files matching ${match} -> ${outDir}`)
for (const hit of hits.slice(0, 20)) console.log('  ' + hit.full.slice(-110))
