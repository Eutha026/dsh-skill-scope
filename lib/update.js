/**
 * Self-update for dsh-skill-scope.
 *
 * The manifest is a tiny JSON file published from the repository root and served
 * by GitHub Pages; the payload is the same zip that ships to new users, so a
 * release has exactly one artifact. Downloads are verified twice (length and
 * sha256) before anything on disk is replaced, and the previous copy is kept as
 * `<dir>.backup-<version>` so a bad release can be rolled back by hand.
 */

import { promises as fsp } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { createHash } from 'node:crypto'
import { extractZip } from './zip.js'

/** Repository that publishes this plugin. */
export const OWNER = 'Eutha026'
export const REPO = 'dsh-skill-scope'

/** Manifest mirrors, tried in order. */
export const ENDPOINTS = [
  'https://eutha026.github.io/dsh-skill-scope/version.json',
  'https://cdn.jsdelivr.net/gh/' + OWNER + '/' + REPO + '@latest/version.json',
  'https://github.com/' + OWNER + '/' + REPO + '/releases/latest/download/version.json',
]

/** Package name every payload must carry. */
const PACKAGE_NAME = 'dsh-skill-scope'

/** Paths that are never copied or backed up. */
const NEVER = new Set(['node_modules', '.git', 'cache'])

/**
 * Compare two dotted versions. Missing segments count as zero.
 * @param {string} left
 * @param {string} right
 * @returns {number} -1, 0 or 1
 */
export function compareVersions(left, right) {
  const a = String(left).trim().split('.')
  const b = String(right).trim().split('.')
  const length = Math.max(a.length, b.length)
  for (let index = 0; index < length; index += 1) {
    const x = Number.parseInt(a[index] ?? '0', 10) || 0
    const y = Number.parseInt(b[index] ?? '0', 10) || 0
    if (x !== y) return x < y ? -1 : 1
  }
  return 0
}

/**
 * Fetch one JSON document with a deadline.
 * @param {string} url
 * @param {number} timeoutMs
 * @returns {Promise<any>}
 */
export async function fetchJson(url, timeoutMs = 7000) {
  const response = await fetch(url, {
    redirect: 'follow',
    cache: 'no-store',
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'cache-control': 'no-cache' },
  })
  if (!response.ok) throw new Error('HTTP ' + response.status + ' · ' + url)
  return response.json()
}

/**
 * Ask every mirror for the manifest and keep the newest usable answer.
 * @param {{ current: string, endpoints?: string[], timeout?: number }} options
 * @returns {Promise<{ ok: boolean, hasNew: boolean, remote: string, meta?: object, endpoint?: string, error?: string }>}
 */
export async function check(options) {
  const current = String(options.current ?? '0.0.0')
  const endpoints = options.endpoints ?? ENDPOINTS
  const timeout = options.timeout ?? 7000
  const problems = []
  for (const endpoint of endpoints) {
    const url = endpoint + (endpoint.includes('?') ? '&' : '?') + 't=' + Date.now()
    try {
      const meta = await fetchJson(url, timeout)
      const remote = String(meta.version ?? '').trim()
      if (remote === '') throw new Error('清单缺少 version 字段')
      if (typeof meta.zip !== 'string' || meta.zip === '') throw new Error('清单缺少 zip 地址')
      return { ok: true, hasNew: compareVersions(remote, current) > 0, remote, meta, endpoint }
    } catch (error) {
      problems.push(endpoint + ' → ' + String(error && error.message ? error.message : error))
    }
  }
  return { ok: false, hasNew: false, remote: '', error: problems.join(' ; ') }
}

/**
 * Download a release archive and verify it before returning.
 * @param {string} url
 * @param {string} destination
 * @param {{ sha256?: string, size?: number, timeout?: number, onProgress?: (received: number, total: number) => void }} [options]
 * @returns {Promise<{ bytes: number, sha256: string }>}
 */
export async function download(url, destination, options = {}) {
  const timeout = options.timeout ?? 60000
  const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(timeout) })
  if (!response.ok) throw new Error('下载失败：HTTP ' + response.status)
  const total = Number(response.headers.get('content-length') ?? 0)
  const hash = createHash('sha256')
  const chunks = []
  let received = 0
  if (response.body === null) throw new Error('下载失败：响应没有内容')
  for await (const chunk of response.body) {
    received += chunk.length
    hash.update(chunk)
    chunks.push(chunk)
    options.onProgress?.(received, total)
  }
  const buffer = Buffer.concat(chunks)
  const digest = hash.digest('hex')
  if (options.size !== undefined && options.size > 0 && buffer.length !== options.size) {
    throw new Error('文件不完整（' + buffer.length + '/' + options.size + ' 字节）')
  }
  if (options.sha256 !== undefined && options.sha256 !== '' && digest !== options.sha256.toLowerCase()) {
    throw new Error('校验失败（sha256 不匹配），已丢弃下载文件')
  }
  await fsp.mkdir(dirname(destination), { recursive: true })
  await fsp.writeFile(destination, buffer)
  return { bytes: buffer.length, sha256: digest }
}

/**
 * Copy a directory tree, skipping the paths that must survive an update.
 * @param {string} from
 * @param {string} to
 * @param {(name: string) => boolean} [skip]
 * @returns {Promise<string[]>} copied paths relative to `from`
 */
async function copyTree(from, to, skip = () => false) {
  const copied = []
  const visit = async (current) => {
    for (const entry of await fsp.readdir(current, { withFileTypes: true })) {
      if (NEVER.has(entry.name) || skip(entry.name)) continue
      const source = join(current, entry.name)
      const target = join(to, relative(from, source))
      if (entry.isDirectory()) {
        await fsp.mkdir(target, { recursive: true })
        await visit(source)
      } else if (entry.isFile()) {
        await fsp.mkdir(dirname(target), { recursive: true })
        await fsp.copyFile(source, target)
        copied.push(relative(from, source))
      }
    }
  }
  await visit(from)
  return copied
}

/**
 * Find the folder that actually holds package.json (archives may nest one level).
 * @param {string} root
 * @returns {Promise<string>}
 */
export async function payloadRoot(root) {
  const top = await fsp.readdir(root, { withFileTypes: true })
  const files = top.filter(entry => entry.isFile()).map(entry => entry.name)
  if (files.includes('package.json')) return root
  const dirs = top.filter(entry => entry.isDirectory())
  if (dirs.length === 1) {
    const nested = join(root, dirs[0].name)
    if ((await fsp.readdir(nested)).includes('package.json')) return nested
  }
  throw new Error('压缩包结构不符：找不到 package.json')
}

/**
 * Replace a plugin directory with the contents of a verified archive.
 * @param {string} archive - path of the downloaded zip.
 * @param {string} targetDir - plugin directory to overwrite.
 * @param {{ current?: string, backup?: boolean, skip?: (name: string) => boolean }} [options]
 * @returns {Promise<{ backup: string | null, files: number, version: string }>}
 */
export async function applyUpdate(archive, targetDir, options = {}) {
  const staging = targetDir + '.staging-' + Date.now()
  await fsp.rm(staging, { recursive: true, force: true })
  await fsp.mkdir(staging, { recursive: true })
  try {
    const buffer = await fsp.readFile(archive)
    await extractZip(buffer, staging)
    const root = await payloadRoot(staging)
    const manifest = JSON.parse(
      (await fsp.readFile(join(root, 'package.json'), 'utf8')).replace(/^\uFEFF/, ''),
    )
    if (manifest.name !== PACKAGE_NAME) {
      throw new Error('包名不符：期望 ' + PACKAGE_NAME + '，实际 ' + String(manifest.name))
    }
    await fsp.access(join(root, 'lib', 'index.js'))

    let backup = null
    if (options.backup !== false) {
      backup = targetDir + '.backup-' + (options.current ?? 'old')
      await fsp.rm(backup, { recursive: true, force: true })
      await fsp.mkdir(backup, { recursive: true })
      await copyTree(targetDir, backup)
    }
    const copied = await copyTree(root, targetDir, options.skip)
    return { backup, files: copied.length, version: String(manifest.version ?? '') }
  } finally {
    await fsp.rm(staging, { recursive: true, force: true })
  }
}

/**
 * Where the running plugin lives, derived from this module's own URL.
 * @param {string} moduleUrl - `import.meta.url` of the host half.
 * @returns {string}
 */
export function pluginRoot(moduleUrl) {
  const path = decodeURIComponent(new URL(moduleUrl).pathname)
  const normalized = sep === '/' ? path : path.replace(/^\/([A-Za-z]:)/, '$1')
  return dirname(dirname(normalized))
}
