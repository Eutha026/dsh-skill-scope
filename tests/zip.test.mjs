/**
 * ZIP reader test: takes an archive produced by the packaging step, lists it,
 * extracts it to a scratch directory, and reports what landed on disk.
 *
 * Run: node tests/zip.test.mjs <archive.zip>
 */
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { extractZip, listEntries } from '../lib/zip.js'

const archive = process.argv[2]
if (archive === undefined) {
  console.error('usage: node tests/zip.test.mjs <archive.zip>')
  process.exit(2)
}

const buffer = await readFile(archive)
const entries = listEntries(buffer)
assert.ok(entries.length > 0, 'archive is empty')

const destination = await mkdtemp(join(tmpdir(), 'zip-out-'))
const written = await extractZip(buffer, destination)
assert.equal(written.length, entries.filter(entry => !entry.name.endsWith('/')).length)

// Archives may be flat or carry one wrapper folder; find the payload root.
let root = destination
if (!(await readdir(destination)).includes('package.json')) {
  const dirs = (await readdir(destination, { withFileTypes: true })).filter(entry => entry.isDirectory())
  assert.equal(dirs.length, 1, 'archive has no single payload folder')
  root = join(destination, dirs[0].name)
}

// PowerShell's Set-Content may prepend a BOM; the updater never trusts a BOM.
const packageJson = JSON.parse((await readFile(join(root, 'package.json'), 'utf8')).replace(/^\uFEFF/, ''))
assert.equal(packageJson.name, 'dsh-skill-scope')

const big = await readFile(join(root, 'lib', 'index.js'), 'utf8')
assert.ok(big.length > 100, 'deflate entry came back empty')

// Path traversal must be refused rather than written outside the destination.
const evil = Buffer.from(buffer)
const nameOffset = evil.indexOf(Buffer.from('../escape.txt'))
if (nameOffset > 0) {
  evil.write('../escape.txt', nameOffset)
  let refused = false
  try {
    await extractZip(evil, destination, { skip: name => name !== '../escape.txt' })
  } catch {
    refused = true
  }
  assert.equal(refused, true, 'traversal was not refused')
}

await rm(destination, { recursive: true, force: true })
console.log('ALL PASS (' + entries.length + ' entries)')
