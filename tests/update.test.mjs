/**
 * Update-channel test: manifest lookup, download verification, and in-place
 * replacement against a local HTTP server — no network, no real release.
 *
 * Run: node tests/update.test.mjs
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { applyUpdate, check, compareVersions, download } from '../lib/update.js'

let passed = 0
const failures = []
async function checkIt(name, fn) {
  try {
    await fn()
    passed += 1
    console.log('  ok  ' + name)
  } catch (error) {
    failures.push(name)
    console.log('  FAIL ' + name + ' :: ' + (error && error.message))
  }
}

/** CRC-32 table for the stored-entry zip writer below. */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buffer) {
  let crc = 0xffffffff
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

/** Build a stored-method zip so the test needs no external archiver. */
function makeZip(files) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text, 'utf8')
    const nameBuffer = Buffer.from(name, 'utf8')
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuffer.length, 26)
    locals.push(local, nameBuffer, data)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBuffer.length, 28)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, nameBuffer)
    offset += 30 + nameBuffer.length + data.length
  }
  const centralBuffer = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(files).length, 8)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(centralBuffer.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, centralBuffer, end])
}

const PAYLOAD = makeZip({
  'pkg/package.json': JSON.stringify({ name: 'dsh-skill-scope', version: '0.2.0' }),
  'pkg/lib/index.js': 'export const name = "dsh-skill-scope"\n',
  'pkg/lib/core.js': 'export const x = 1\n',
})
const DIGEST = createHash('sha256').update(PAYLOAD).digest('hex')

const server = createServer((req, res) => {
  const path = (req.url ?? '/').split('?')[0]
  if (path === '/version.json') {
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ version: '0.2.0', zip: base + '/pkg.zip', sha256: DIGEST, size: PAYLOAD.length }))
    return
  }
  if (path === '/pkg.zip') {
    res.setHeader('content-length', String(PAYLOAD.length))
    res.end(PAYLOAD)
    return
  }
  res.statusCode = 404
  res.end('nope')
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const base = 'http://127.0.0.1:' + server.address().port

const scratch = await mkdtemp(join(tmpdir(), 'skill-scope-upd-'))

console.log('[1] version comparison')
await checkIt('orders dotted versions numerically', () => {
  assert.equal(compareVersions('0.2.0', '0.1.9'), 1)
  assert.equal(compareVersions('0.1.0', '0.1.0'), 0)
  assert.equal(compareVersions('1.0', '1.0.0'), 0)
  assert.equal(compareVersions('0.9.0', '0.10.0'), -1)
})

console.log('[2] manifest lookup')
await checkIt('finds a newer release', async () => {
  const result = await check({ current: '0.1.0', endpoints: [base + '/version.json'] })
  assert.equal(result.ok, true)
  assert.equal(result.hasNew, true)
  assert.equal(result.remote, '0.2.0')
})
await checkIt('reports no update when versions match', async () => {
  const result = await check({ current: '0.2.0', endpoints: [base + '/version.json'] })
  assert.equal(result.ok, true)
  assert.equal(result.hasNew, false)
})
await checkIt('falls through a dead mirror to the live one', async () => {
  const result = await check({ current: '0.1.0', endpoints: [base + '/missing.json', base + '/version.json'], timeout: 2000 })
  assert.equal(result.ok, true)
  assert.equal(result.endpoint, base + '/version.json')
})
await checkIt('reports every mirror failure', async () => {
  const result = await check({ current: '0.1.0', endpoints: [base + '/missing.json'], timeout: 2000 })
  assert.equal(result.ok, false)
  assert.match(result.error, /missing\.json/)
})

console.log('[3] download verification')
await checkIt('accepts a matching archive', async () => {
  const file = join(scratch, 'ok.zip')
  const result = await download(base + '/pkg.zip', file, { sha256: DIGEST, size: PAYLOAD.length })
  assert.equal(result.bytes, PAYLOAD.length)
  assert.equal(result.sha256, DIGEST)
  assert.equal((await readFile(file)).length, PAYLOAD.length)
})
await checkIt('refuses a wrong digest', async () => {
  await assert.rejects(
    download(base + '/pkg.zip', join(scratch, 'bad.zip'), { sha256: '0'.repeat(64) }),
    /sha256 不匹配/,
  )
})
await checkIt('refuses a truncated body', async () => {
  await assert.rejects(
    download(base + '/pkg.zip', join(scratch, 'short.zip'), { size: PAYLOAD.length + 10 }),
    /文件不完整/,
  )
})

console.log('[4] in-place replacement')
const target = join(scratch, 'plugin')
await mkdir(join(target, 'lib'), { recursive: true })
await mkdir(join(target, 'cache'), { recursive: true })
await writeFile(join(target, 'package.json'), JSON.stringify({ name: 'dsh-skill-scope', version: '0.1.0' }))
await writeFile(join(target, 'lib', 'index.js'), 'old\n')
await writeFile(join(target, 'cache', 'keep.txt'), 'cache must survive\n')
let applied
await checkIt('replaces the tree, keeps cache, and backs up', async () => {
  applied = await applyUpdate(join(scratch, 'ok.zip'), target, { current: '0.1.0' })
  assert.equal(applied.version, '0.2.0')
  assert.ok(applied.backup !== null)
  assert.equal((await readFile(join(target, 'lib', 'index.js'), 'utf8')).includes('dsh-skill-scope'), true)
  assert.equal(await readFile(join(target, 'cache', 'keep.txt'), 'utf8'), 'cache must survive\n')
  const backupFiles = await readdir(applied.backup)
  assert.ok(backupFiles.includes('package.json'))
  const manifest = JSON.parse(await readFile(join(target, 'package.json'), 'utf8'))
  assert.equal(manifest.version, '0.2.0')
})
await checkIt('refuses a payload with the wrong package name', async () => {
  const wrong = makeZip({ 'package.json': JSON.stringify({ name: 'someone-else', version: '9.9.9' }), 'lib/index.js': '' })
  const file = join(scratch, 'wrong.zip')
  await writeFile(file, wrong)
  await assert.rejects(applyUpdate(file, target, { current: '0.2.0', backup: false }), /包名不符/)
})
await checkIt('refuses an archive without package.json', async () => {
  const empty = makeZip({ 'readme.txt': 'hi' })
  const file = join(scratch, 'empty.zip')
  await writeFile(file, empty)
  await assert.rejects(applyUpdate(file, target, { backup: false }), /结构不符/)
})

server.close()
await rm(scratch, { recursive: true, force: true })

console.log('')
if (failures.length > 0) {
  console.log('FAILED ' + failures.length)
  process.exitCode = 1
} else {
  console.log('ALL PASS (' + passed + ')')
}
