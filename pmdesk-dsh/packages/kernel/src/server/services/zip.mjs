/**
 * Minimal ZIP reader for skill-pack import.
 *
 * Skill packs are ordinary deflate/store archives. The kernel deliberately does
 * not add a dependency: the central directory format is stable and small enough
 * to read here, and every entry is validated before import (see `readZip`).
 */
import zlib from 'node:zlib'

export const ZIP_LIMITS = {
  maxEntries: 1000,
  maxEntryBytes: 10 * 1024 * 1024,
  maxTotalBytes: 50 * 1024 * 1024,
}

function fail(message, code = 'ZIP_INVALID') {
  const error = new Error(message)
  error.statusCode = 400
  error.code = code
  throw error
}

function findEndOfCentralDirectory(buffer) {
  const stop = Math.max(0, buffer.length - 22 - 0xffff)
  for (let i = buffer.length - 22; i >= stop; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) return i
  }
  return -1
}

export function readZip(input) {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input)
  if (buffer.length < 22) fail('ZIP 文件不完整', 'ZIP_TRUNCATED')
  const eocd = findEndOfCentralDirectory(buffer)
  if (eocd < 0) fail('不是有效的 ZIP 文件（缺少目录结尾）', 'ZIP_CORRUPT')

  const count = buffer.readUInt16LE(eocd + 10)
  const cdSize = buffer.readUInt32LE(eocd + 12)
  const cdOffset = buffer.readUInt32LE(eocd + 16)
  if (count === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) {
    fail('暂不支持 ZIP64 格式', 'ZIP64_UNSUPPORTED')
  }
  if (count === 0) fail('ZIP 中没有文件', 'ZIP_EMPTY')
  if (count > ZIP_LIMITS.maxEntries) {
    fail(`ZIP 条目过多（${count} > ${ZIP_LIMITS.maxEntries}）`, 'ZIP_TOO_MANY_ENTRIES')
  }
  if (cdOffset + cdSize > buffer.length) fail('ZIP 目录越界', 'ZIP_CORRUPT')

  const entries = []
  let totalBytes = 0
  let cursor = cdOffset
  for (let index = 0; index < count; index += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== 0x02014b50) {
      fail('ZIP 中央目录损坏', 'ZIP_CORRUPT')
    }
    const flags = buffer.readUInt16LE(cursor + 8)
    const method = buffer.readUInt16LE(cursor + 10)
    const compressedSize = buffer.readUInt32LE(cursor + 20)
    const uncompressedSize = buffer.readUInt32LE(cursor + 24)
    const nameLength = buffer.readUInt16LE(cursor + 28)
    const extraLength = buffer.readUInt16LE(cursor + 30)
    const commentLength = buffer.readUInt16LE(cursor + 32)
    const externalAttributes = buffer.readUInt32LE(cursor + 38)
    const localOffset = buffer.readUInt32LE(cursor + 42)

    if (flags & 0x0001) fail('不支持加密的 ZIP 条目', 'ZIP_ENCRYPTED')
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) {
      fail('暂不支持 ZIP64 格式', 'ZIP64_UNSUPPORTED')
    }
    if (uncompressedSize > ZIP_LIMITS.maxEntryBytes) {
      fail(`ZIP 条目过大（${uncompressedSize} 字节）`, 'ZIP_ENTRY_TOO_LARGE')
    }
    totalBytes += uncompressedSize
    if (totalBytes > ZIP_LIMITS.maxTotalBytes) {
      fail('ZIP 解压后体积超过 50MB', 'ZIP_TOO_LARGE')
    }
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) {
      fail('ZIP 本地文件头损坏', 'ZIP_CORRUPT')
    }
    const localNameLength = buffer.readUInt16LE(localOffset + 26)
    const localExtraLength = buffer.readUInt16LE(localOffset + 28)
    const name = buffer.toString('utf8', cursor + 46, cursor + 46 + nameLength)
    const dataStart = localOffset + 30 + localNameLength + localExtraLength
    if (dataStart + compressedSize > buffer.length) fail('ZIP 条目数据越界', 'ZIP_TRUNCATED')

    const raw = buffer.subarray(dataStart, dataStart + compressedSize)
    let data
    if (method === 0) data = Buffer.from(raw)
    else if (method === 8) {
      try {
        data = zlib.inflateRawSync(raw)
      } catch {
        fail(`ZIP 条目解压失败：${name}`, 'ZIP_DEFLATE_FAILED')
      }
    } else {
      fail(`不支持的 ZIP 压缩方式：${method}`, 'ZIP_METHOD_UNSUPPORTED')
    }
    if (data.length !== uncompressedSize) fail(`ZIP 条目大小不一致：${name}`, 'ZIP_SIZE_MISMATCH')

    const fileType = (externalAttributes >>> 16) & 0o170000
    if (fileType === 0o120000) fail(`ZIP 中不允许符号链接：${name}`, 'ZIP_SYMLINK')

    // Archives built on Windows store `\` separators; normalize before the
    // directory check or `skills\` slips through as a file entry.
    const normalizedName = name.replace(/\\/g, '/')
    entries.push({
      name: normalizedName,
      data,
      directory: normalizedName.endsWith('/'),
      mode: (externalAttributes >>> 16) & 0o777,
    })
    cursor += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

export function safeRelativePath(name) {
  if (typeof name !== 'string' || !name) return null
  const normalized = name.replace(/\\/g, '/')
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) return null
  const segments = normalized.split('/')
  if (segments.some((segment) => segment === '..' || segment === '')) return null
  return segments.join('/')
}
