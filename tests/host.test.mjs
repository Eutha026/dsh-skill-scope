/**
 * Host-half smoke test: mounts the plugin against a stub Cordis context, serves
 * its real HTTP routes, and drives the same requests the panel sends.
 *
 * Run: node tests/host.test.mjs
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = await mkdtemp(join(tmpdir(), 'skill-scope-'))
process.env.DSH_SKILL_SCOPE_HOME = home

const plugin = await import('../lib/index.js')

let passed = 0
const failures = []
async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log('  ok  ' + name)
  } catch (error) {
    failures.push(name)
    console.log('  FAIL ' + name + ' :: ' + (error && error.message))
  }
}

console.log('[1] plugin shape')
await check('exports name/inject/version', () => {
  assert.equal(plugin.name, 'dsh-skill-scope')
  assert.deepEqual(plugin.inject, ['skills', 'webServer'])
  assert.match(plugin.version, /^\d+\.\d+\.\d+$/)
  assert.equal(typeof plugin.apply, 'function')
})

const REAL_SKILLS = [
  { name: 'alpha', description: 'Alpha skill', source: 'user-dsh', invocation: { modelInvocable: true, userInvocable: true } },
  { name: 'beta', description: 'Beta skill', source: 'user-dsh', invocation: { modelInvocable: true, userInvocable: true } },
  { name: 'gamma', description: 'Bundled skill', source: 'bundled', invocation: { modelInvocable: true, userInvocable: true } },
]

const disposers = []
let provider
let route
const WORKSPACES = [{ id: 'w1', title: '工作区一', path: 'D:/w', sessionIds: ['s-live'] }]
const ctx = {
  inject(deps, factory) {
    if (deps.includes('workspaceRegistry')) factory({ workspaceRegistry: { list: () => WORKSPACES } })
  },
  effect(fn) {
    disposers.push(fn())
  },
  skills: {
    registerProvider(create) {
      provider = create({ invalidate() {} })
      return () => {}
    },
    async list() {
      return REAL_SKILLS.slice()
    },
  },
  webServer: {
    register(definition) {
      route = definition
      return () => {}
    },
  },
  logger: { info() {}, warn() {} },
}

plugin.apply(ctx)

console.log('[2] registration')
await check('provider and route registered', () => {
  assert.ok(provider, 'provider missing')
  assert.equal(provider.name, 'skill-scope')
  assert.ok(route, 'route missing')
  assert.equal(route.kind, 'prefix')
  assert.equal(route.path, '/dsh-skill-scope')
})
await check('nothing is hidden initially', async () => {
  const shadows = await provider.list({ cwd: 'D:/none' })
  assert.deepEqual(shadows, [])
})

const server = createServer((req, res) => route.handler(req, res))
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const base = 'http://127.0.0.1:' + server.address().port + '/dsh-skill-scope'

console.log('[3] http surface')
let health
await check('GET /health reports the mounted store', async () => {
  health = await (await fetch(base + '/health')).json()
  assert.equal(health.ok, true)
  assert.equal(health.mounted, true)
  assert.equal(health.provider, 'skill-scope')
  assert.ok(health.file.endsWith('config.json'))
})
await check('GET /state lists both skills, none hidden', async () => {
  const state = await (await fetch(base + '/state?workspaceId=w1&title=W&path=D%3A%2Fw')).json()
  assert.deepEqual(state.skills.map(s => s.name), ['alpha', 'beta'])
  assert.deepEqual(state.disabled, [])
  assert.deepEqual(state.bundledSkills, ['gamma'])
  assert.equal(state.level, 'global')
})
await check('POST /toggle hides beta for the workspace', async () => {
  const response = await fetch(base + '/toggle', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'beta', disabled: true, level: 'workspace', workspaceId: 'w1', workspaceTitle: 'W', workspacePath: 'D:/w', description: 'Beta skill', source: 'user-dsh' }),
  })
  const state = await response.json()
  assert.equal(state.ok, true)
  assert.deepEqual(state.skills.map(s => s.name), ['alpha'])
  assert.deepEqual(state.disabled.map(s => s.name), ['beta'])
  assert.equal(state.disabled[0].description, 'Beta skill')
  assert.equal(state.level, 'workspace')
})
await check('the provider now shadows beta', async () => {
  const shadows = await provider.list({ cwd: 'D:/w' })
  assert.deepEqual(shadows.map(s => s.name), ['beta'])
  assert.equal(shadows[0].invocation.modelInvocable, false)
  assert.equal(shadows[0].invocation.userInvocable, false)
  assert.equal(shadows[0].rank, 50)
})
await check('another workspace still sees beta', async () => {
  const shadows = await provider.list({ cwd: 'D:/other' })
  assert.deepEqual(shadows, [])
})
await check('the config file on disk has one workspace entry', async () => {
  const raw = JSON.parse(await readFile(join(home, 'config.json'), 'utf8'))
  assert.deepEqual(raw.workspaces.w1.disabled, ['beta'])
  assert.equal(raw.global.disabled.length, 0)
})
await check('POST /toggle restores beta', async () => {
  const response = await fetch(base + '/toggle', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'beta', disabled: false, level: 'workspace', workspaceId: 'w1' }),
  })
  const state = await response.json()
  assert.deepEqual(state.disabled, [])
  assert.deepEqual((await provider.list({ cwd: 'D:/w' })), [])
})
await check('POST /toggle rejects an empty name', async () => {
  const response = await fetch(base + '/toggle', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: '   ' }),
  })
  assert.equal(response.status, 400)
})
await check('GET /nope is a 404', async () => {
  const response = await fetch(base + '/nope')
  assert.equal(response.status, 404)
})
await check('GET /state resolves a workspace from cwd through the registry', async () => {
  const state = await (await fetch(base + '/state?cwd=' + encodeURIComponent('D:/w') + '&path=' + encodeURIComponent('D:/w'))).json()
  assert.equal(state.workspaceId, 'w1')
  assert.equal(state.level, 'workspace')
})

await check('GET /state resolves a workspace from a session id', async () => {
  const state = await (await fetch(base + '/state?sessionId=s-live')).json()
  assert.equal(state.workspaceId, 'w1')
})

await check('POST /prune refuses when no live session can be confirmed', async () => {
  await fetch(base + '/toggle', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'beta', disabled: true, level: 'session', sessionId: 's-live', workspaceId: 'w1' }),
  })
  WORKSPACES.length = 0
  const response = await fetch(base + '/prune', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({}),
  })
  assert.equal(response.status, 409)
  const raw = JSON.parse(await readFile(join(home, 'config.json'), 'utf8'))
  assert.deepEqual(Object.keys(raw.sessions), ['s-live'])
  WORKSPACES.push({ id: 'w1', title: '工作区一', path: 'D:/w', sessionIds: ['s-live'] })
})

await check('POST /prune removes records for dead sessions', async () => {
  await fetch(base + '/toggle', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'alpha', disabled: true, level: 'session', sessionId: 's-dead', workspaceId: 'w1' }),
  })
  const pruned = await (await fetch(base + '/prune', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ liveSessionIds: [] }),
  })).json()
  assert.deepEqual(pruned.removed, ['s-dead'])
  const raw = JSON.parse(await readFile(join(home, 'config.json'), 'utf8'))
  assert.deepEqual(Object.keys(raw.sessions), ['s-live'])
})

await rm(home, { recursive: true, force: true })

console.log('')
console.log('[7] session surface')
await check('GET /sessions without a workspace is rejected', async () => {
  const response = await fetch(base + '/sessions')
  assert.equal(response.status, 400)
})
await check('POST /session-bulk none hides every managed skill in that session', async () => {
  const response = await fetch(base + '/session-bulk', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 's-live', workspaceId: 'w1', action: 'none' }),
  })
  const body = await response.json()
  assert.equal(body.ok, true)
  assert.equal(body.hidden, 2)
  const state = await (await fetch(base + '/state?workspaceId=w1&sessionId=s-live&path=D%3A%2Fw')).json()
  assert.deepEqual(state.skills, [])
  assert.deepEqual(state.disabled.map(s => s.name), ['alpha', 'beta'])
})
await check('POST /session-bulk all reopens that session', async () => {
  await fetch(base + '/session-bulk', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 's-live', workspaceId: 'w1', action: 'all' }),
  })
  const state = await (await fetch(base + '/state?workspaceId=w1&sessionId=s-live&path=D%3A%2Fw')).json()
  assert.equal(state.disabled.length, 0)
})
await check('POST /stub makes the shadow visible again without content', async () => {
  await fetch(base + '/toggle', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'alpha', disabled: true, level: 'session', sessionId: 's-live', workspaceId: 'w1' }),
  })
  const off = await provider.list({ cwd: 'D:/w', scope: { session: { id: 's-live' } } })
  assert.equal(off[0].invocation.modelInvocable, false)
  await fetch(base + '/stub', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 's-live', workspaceId: 'w1', enabled: true }),
  })
  const on = await provider.list({ cwd: 'D:/w', scope: { session: { id: 's-live' } } })
  assert.equal(on[0].invocation.modelInvocable, true)
  assert.match(on[0].description, /已隐藏/)
})

await new Promise(resolve => server.close(resolve))

if (failures.length > 0) {
  console.log('FAILED ' + failures.length)
  process.exitCode = 1
} else {
  console.log('ALL PASS (' + passed + ')')
}
