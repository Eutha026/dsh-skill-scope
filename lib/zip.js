/**
 * A very small ZIP reader.
 *
 * The updater must unpack its own release archive on machines where neither
 * `tar` nor a usable `Expand-Archive` can be assumed, so the formats it accepts
 * are exactly the ones we publish: stored (0) and deflate (8) entries written by
 * PowerShell's Compress-Archive or `zip -r`. Everything else is rejected loudly
 * instead of producing a half-extracted tree.
 */

import { promises as fsp } from 'node:fs'
import { dirname, join, normalize, sep } from 'node:path'
import { inflateRawSync } from 'node:zlib'

const EOCD_SIGNATURE = 0x06054b50
const CENTRAL_SIGNATURE = 0x02014b50
const LOCAL_SIGNATURE = 0x04034b50

/**
 * Locate the end-of-central-directory record.
 * @param {Buffer} buffer - whole archive.
 * @returns {number} offset of the EOCD signature.
 */
function findEndOfCentralDirectory(buffer) {
  const minimum = Math.max(0, buffer.length - 0xffff - 22)
  for (let offset = buffer.length - 22; offset >= minimum; offset -= 1) {
    if (buffer.readUInt32LE(offset) === EOCD_SIGNATURE) return offset
  }
  throw new Error('不是有效的 zip 文件（找不到目录结尾）')
}

/**
 * Read the central directory into a list of entries.
 * @param {Buffer} buffer - whole archive.
 * @returns {{ name: string, method: number, compressedSize: number, size: number, localOffset: number }[]}
 */
export function listEntries(buffer) {
  const eocd = findEndOfCentralDirectory(buffer)
  const count = buffer.readUInt16LE(eocd + 10)
  let offset = buffer.readUInt32LE(eocd + 16)
  const entries = []
  for (let index = 0; index < count; index += 1) {
    if (buffer.readUInt32LE(offset) !== CENTRAL_SIGNATURE) {
      throw new Error('zip 中央目录损坏（偏移 ' + offset + '）')
    }
    const flags = buffer.readUInt16LE(offset + 8)
    if ((flags & 0x1) !== 0) throw new Error('不支持加密的 zip 条目')
    const method = buffer.readUInt16LE(offset + 10)
    const compressedSize = buffer.readUInt32LE(offset + 20)
    const size = buffer.readUInt32LE(offset + 24)
    const nameLength = buffer.readUInt16LE(offset + 28)
    const extraLength = buffer.readUInt16LE(offset + 30)
    const commentLength = buffer.readUInt16LE(offset + 32)
    const localOffset = buffer.readUInt32LE(offset + 42)
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength)
    entries.push({ name, method, compressedSize, size, localOffset })
    offset += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

/**
 * Turn an entry name into a safe absolute path below the destination.
 * @param {string} destination - extraction root.
 * @param {string} name - entry name from the archive.
 * @returns {string}
 */
function safeJoin(destination, name) {
  const cleaned = normalize(name.replace(/\\/g, '/')).replace(/^([/\\])+/, '')
  if (cleaned === '' || cleaned === '.') throw new Error('zip 内出现空路径')
  if (cleaned.split(/[/\\]/).includes('..')) throw new Error('zip 内含越界路径：' + name)
  const target = join(destination, cleaned)
  const root = destination.endsWith(sep) ? destination : destination + sep
  if (!target.startsWith(root)) throw new Error('zip 内含越界路径：' + name)
  return target
}

/**
 * Extract every entry below `destination`.
 * @param {Buffer} buffer - whole archive.
 * @param {string} destination - directory that must already exist.
 * @param {{ skip?: (name: string) => boolean }} [options]
 * @returns {Promise<string[]>} written file paths, relative to destination.
 */
export async function extractZip(buffer, destination, options = {}) {
  const skip = options.skip ?? (() => false)
  const entries = listEntries(buffer)
  const written = []
  for (const entry of entries) {
    if (entry.name.endsWith('/') || entry.name.endsWith('\\')) continue
    if (skip(entry.name)) continue
    const target = safeJoin(destination, entry.name)
    const header = entry.localOffset
    if (buffer.readUInt32LE(header) !== LOCAL_SIGNATURE) {
      throw new Error('zip 本地文件头损坏：' + entry.name)
    }
    const nameLength = buffer.readUInt16LE(header + 26)
    const extraLength = buffer.readUInt16LE(header + 28)
    const start = header + 30 + nameLength + extraLength
    const raw = buffer.subarray(start, start + entry.compressedSize)
    let content
    if (entry.method === 0) {
      content = raw
    } else if (entry.method === 8) {
      content = inflateRawSync(raw)
    } else {
      throw new Error('不支持的压缩方式 ' + entry.method + '：' + entry.name)
    }
    if (content.length !== entry.size) {
      throw new Error('解压长度不符：' + entry.name)
    }
    await fsp.mkdir(dirname(target), { recursive: true })
    await fsp.writeFile(target, content)
    written.push(entry.name)
  }
  return written
}
