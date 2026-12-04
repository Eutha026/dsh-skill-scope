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
  assert.deepEqual(plugin.inject, ['skills', 'webServer', 'llm'])
  assert.match(plugin.version, /^\d+\.\d+\.\d+$/)
  assert.equal(typeof plugin.apply, 'function')
})

const REAL_SKILLS = [
  { name: 'alpha', description: 'Alpha skill', source: 'user-dsh', invocation: { modelInvocable: true, userInvocable: true } },
  { name: 'beta', description: 'Beta skill', source: 'user-dsh', invocation: { modelInvocable: true, userInvocable: true } },
  { name: 'gamma', description: 'Bundled skill', source: 'bundled', invocation: { modelInvocable: true, userInvocable: true } },
]

const disposers = []
const registeredTools = []
const createdProviders = []
let provider
let route
const WORKSPACES = [{ id: 'w1', title: '工作区一', path: 'D:/w', sessionIds: ['s-live'] }]

/** A live agent whose session already contains one tool call. */
const fakeSession = {
  id: 's-auto',
  snapshotEvents: () => [
    { type: 'user/message', data: { content: [{ type: 'text', text: '把这几个图标矢量化' }] } },
    { type: 'tool/call', data: { name: 'read' } },
    { type: 'tool/call', data: { name: 'write' } },
  ],
  requestHeader: () => ({ config: { provider: 'deepseek', model: 'chat' }, title: '描摹测试' }),
  surface: { nodes: [] },
}
const fakeAgent = {
  id: 's-auto',
  session: fakeSession,
  ctx: { get: name => (name === 'skills' ? ctx.skills : undefined) },
}
const downAgent = {
  id: 's-down',
  session: {
    id: 's-down',
    snapshotEvents: () => [{ type: 'tool/call' }],
    requestHeader: () => ({ config: { provider: 'deepseek', model: 'chat' }, title: '断线测试' }),
  },
  ctx: { get: () => undefined },
}
const globalAgent = {
  id: 's-global',
  session: {
    id: 's-global',
    snapshotEvents: () => [{ type: 'tool/call' }],
    requestHeader: () => ({ config: { provider: 'deepseek', model: 'chat' }, title: '全局触发' }),
  },
  ctx: { get: () => undefined },
}
let judgeReply = '["beta"]'
let llmFails = false
let llmCalls = 0
const ctx = {
  inject(deps, factory) {
    if (deps.includes('workspaceRegistry')) factory({ workspaceRegistry: { list: () => WORKSPACES } })
  },
  effect(fn) {
    disposers.push(fn())
  },
  skills: {
    registerProvider(create) {
      const next = create({ invalidate() {} })
      provider = next
      createdProviders.push(next)
      return () => {}
    },
    async list() {
      return REAL_SKILLS.slice()
    },
    async snapshot() {
      return { skills: REAL_SKILLS.slice(), complete: true }
    },
  },
  webServer: {
    register(definition) {
      route = definition
      return () => {}
    },
  },
  tools: {
    register(definition, options) {
      registeredTools.push({ definition, options })
      return () => {}
    },
  },
  logger: { info() {}, warn() {} },
  agents: {
    get: id => {
      if (id === 's-auto' || id === 'session-s-auto') return fakeAgent
      if (id === 's-global') return globalAgent
      if (id === 's-down') return downAgent
      return undefined
    },
    list: () => [fakeAgent],
  },
  llm: {
    stream() {
      llmCalls += 1
      if (llmFails) throw new Error('route is down')
      return (async function* generate() {
        yield { type: 'text-delta', index: 0, text: judgeReply }
      })()
    },
  },
}

plugin.apply(ctx)
const globalProvider = createdProviders[0]

console.log('[2] registration')
await check('provider and route registered', () => {
  assert.ok(globalProvider, 'provider missing')
  assert.equal(globalProvider.name, 'skill-scope')
  assert.ok(route, 'route missing')
  assert.equal(route.kind, 'prefix')
  assert.equal(route.path, '/dsh-skill-scope')
})
await check('nothing is hidden initially', async () => {
  const shadows = await globalProvider.list({ cwd: 'D:/none' })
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
await check('preflight and responses allow the desktop shell origin', async () => {
  const preflight = await fetch(base + '/state', {
    method: 'OPTIONS',
    headers: { origin: 'dsh-app://app', 'access-control-request-method': 'POST' },
  })
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('access-control-allow-origin'), '*')
  const actual = await fetch(base + '/health', { headers: { origin: 'dsh-app://app' } })
  assert.equal(actual.headers.get('access-control-allow-origin'), '*')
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
  const shadows = await globalProvider.list({ cwd: 'D:/w' })
  assert.deepEqual(shadows.map(s => s.name), ['beta'])
  assert.equal(shadows[0].invocation.modelInvocable, true)
  assert.equal(shadows[0].invocation.userInvocable, false)
  assert.equal(shadows[0].rank, 50)
})
await check('another workspace still sees beta', async () => {
  const shadows = await globalProvider.list({ cwd: 'D:/other' })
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
  assert.deepEqual((await globalProvider.list({ cwd: 'D:/w' })), [])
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
await check('POST /session-mode toggles a session between own and inherited', async () => {
  const own = await (await fetch(base + '/session-mode', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 's-live', workspaceId: 'w1', independent: true }),
  })).json()
  assert.equal(own.ok, true)
  assert.equal(own.level, 'session')
  const listed = await (await fetch(base + '/sessions?workspaceId=w1&path=D%3A%2Fw')).json()
  assert.equal(listed.sessions.find(row => row.id === 's-live').level, 'session')
  const inherited = await (await fetch(base + '/session-mode', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 's-live', workspaceId: 'w1', independent: false }),
  })).json()
  assert.equal(inherited.level, 'workspace')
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
await check('POST /stub leaves stubs on because the switch is gone', async () => {
  await fetch(base + '/toggle', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'alpha', disabled: true, level: 'session', sessionId: 's-live', workspaceId: 'w1' }),
  })
  const off = await globalProvider.list({ cwd: 'D:/w', scope: { session: { id: 's-live' } } })
  assert.equal(off[0].invocation.modelInvocable, true, 'stubs are on by default')
  await fetch(base + '/stub', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 's-live', workspaceId: 'w1', enabled: false }),
  })
  const stillOn = await globalProvider.list({ cwd: 'D:/w', scope: { session: { id: 's-live' } } })
  assert.equal(stillOn[0].invocation.modelInvocable, true, 'stubs are always on')
  await fetch(base + '/stub', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 's-live', workspaceId: 'w1', enabled: true }),
  })
  const on = await globalProvider.list({ cwd: 'D:/w', scope: { session: { id: 's-live' } } })
  assert.equal(on[0].invocation.modelInvocable, true)
  assert.match(on[0].description, /已隐藏/)
})

console.log('[8] model-side feedback')
await check('registers the feedback and manage tools', () => {
  const names = registeredTools.map(item => item.definition.name).sort()
  assert.deepEqual(names, ['skill_scope_feedback', 'skill_scope_manage'])
  const feedback = registeredTools.find(item => item.definition.name === 'skill_scope_feedback')
  assert.deepEqual(feedback.definition.parameters.required, ['skill', 'why'])
  const manage = registeredTools.find(item => item.definition.name === 'skill_scope_manage')
  assert.deepEqual(manage.definition.parameters.properties.enable.type, 'array')
  assert.equal(typeof manage.definition.execute, 'function')
  assert.equal(typeof manage.options.when, 'function')
})
const feedbackTool = registeredTools.find(item => item.definition.name === 'skill_scope_feedback')
const manageTool = registeredTools.find(item => item.definition.name === 'skill_scope_manage')
await check('execute records a report that /feedback returns', async () => {
  const result = await feedbackTool.definition.execute(
    { skill: 'alpha', why: '本轮需要 alpha 的正文' },
    { agent: { id: 'session-s-live' } },
  )
  assert.deepEqual(result, { skill: 'alpha', recorded: true })
  const body = await (await fetch(base + '/feedback?sessionId=s-live')).json()
  assert.equal(body.count, 1)
  assert.equal(body.items[0].skill, 'alpha')
})
await check('session rows carry the open report count', async () => {
  const body = await (await fetch(base + '/sessions?workspaceId=w1')).json()
  const row = body.sessions.find(item => item.id === 's-live')
  assert.equal(row.feedback, 1)
  assert.ok(Array.isArray(row.names), 'rows carry the first hidden names for the list view')
  assert.ok(row.names.length <= 3)
})
await check('POST /feedback-dismiss clears one report', async () => {
  const listed = await (await fetch(base + '/feedback?sessionId=s-live')).json()
  const at = listed.items[0].at
  await fetch(base + '/feedback-dismiss', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 's-live', at }),
  })
  const after = await (await fetch(base + '/feedback?sessionId=s-live')).json()
  assert.equal(after.count, 0)
})

console.log('[9] automatic judgement')
await check('the plugin is known to be unjudged before any tool call is seen', async () => {
  const body = await (await fetch(base + '/state?sessionId=s-auto&cwd=D%3A%2Fw')).json()
  assert.equal(body.auto.judged, false)
  assert.equal(body.autoJudge, true)
})
await check('a provider lookup judges the session once it has a tool call', async () => {
  await globalProvider.list({ cwd: 'D:/w' })
  for (const extra of createdProviders.slice(1)) await extra.list({ cwd: 'D:/w' })
  await new Promise(resolve => setTimeout(resolve, 80))
  const body = await (await fetch(base + '/state?sessionId=s-auto&cwd=D%3A%2Fw')).json()
  assert.equal(body.auto.judged, true)
  assert.deepEqual(body.auto.names, ['beta'])
  assert.equal(body.auto.misjudge, 0)
  assert.deepEqual(body.disabled.map(item => item.name), ['beta'])
  assert.equal(body.skills.some(item => item.name === 'beta'), false, 'hidden skills leave the visible list')
})
await check('judging is recorded once and does not run again', async () => {
  judgeReply = '["alpha"]'
  for (const extra of createdProviders.slice(1)) await extra.list({ cwd: 'D:/w' })
  await new Promise(resolve => setTimeout(resolve, 80))
  const body = await (await fetch(base + '/state?sessionId=s-auto&cwd=D%3A%2Fw')).json()
  assert.deepEqual(body.auto.names, ['beta'], 'the second verdict is ignored')
})
await check('enabling an auto-hidden skill counts as a misjudgement', async () => {
  const result = await manageTool.definition.execute({ enable: ['beta'] }, { agent: fakeAgent })
  assert.deepEqual(result.enabled, ['beta'])
  assert.equal(result.misjudge, 1)
  const body = await (await fetch(base + '/state?sessionId=s-auto&cwd=D%3A%2Fw')).json()
  assert.equal(body.auto.misjudge, 1)
  assert.deepEqual(body.disabled, [])
  assert.equal(body.skills.some(item => item.name === 'beta'), true)
})
await check('enabling a skill the judge never hid is refused quietly', async () => {
  const result = await manageTool.definition.execute({ enable: ['alpha'] }, { agent: fakeAgent })
  assert.deepEqual(result.enabled, [])
  assert.equal(result.misjudge, 0, 'no new misjudgement for a manual hide')
})
await check('a hidden name that is no longer in the catalog can still be enabled', async () => {
  const hide = await (await fetch(base + '/toggle', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 's-auto', name: 'ghost-skill', disabled: true }),
  })).json()
  assert.equal(hide.ok, true)
  const result = await manageTool.definition.execute({ enable: ['ghost-skill'] }, { agent: fakeAgent })
  assert.deepEqual(result.enabled, ['ghost-skill'], 'stub-off names are still valid targets')
  assert.deepEqual(result.rejected, [])
})
await check('the judge log keeps a preview of what the model replied', async () => {
  const body = await (await fetch(base + '/debug?sessionId=s-auto&cwd=D%3A%2Fw')).json()
  assert.equal(Array.isArray(body.judge), true)
  assert.equal(body.judge.some(line => line.includes('(reply')), true)
})
await check('POST /auto toggles the judge and /state reflects it', async () => {
  const off = await (await fetch(base + '/auto', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: false }),
  })).json()
  assert.equal(off.autoJudge, false)
  const body = await (await fetch(base + '/state?sessionId=s-auto&cwd=D%3A%2Fw')).json()
  assert.equal(body.autoJudge, false)
})

await check('a re-judge clears the verdict without touching the hidden list', async () => {
  const before = await (await fetch(base + '/state?sessionId=s-auto&cwd=D%3A%2Fw')).json()
  assert.equal(before.auto.judged, true, 'the session has a verdict to forget')
  const res = await fetch(base + '/rejudge', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 's-auto' }),
  })
  assert.equal(res.status, 200)
  const after = await (await fetch(base + '/state?sessionId=s-auto&cwd=D%3A%2Fw')).json()
  assert.equal(after.auto.judged, false, 'the verdict is forgotten')
  const autoNames = before.auto.names ?? []
  const stillHidden = after.disabled.map(item => item.name)
  for (const name of autoNames) {
    assert.equal(stillHidden.includes(name), false, 'the judge list is reverted: ' + name)
  }
})

console.log('[10] workspace-scope judgement')
await check('POST /auto can move the judge to workspace scope', async () => {
  const body = await (await fetch(base + '/auto', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: true, scope: 'workspace' }),
  })).json()
  assert.equal(body.autoJudge, true)
  assert.equal(body.autoJudgeScope, 'workspace')
  const state = await (await fetch(base + '/state?sessionId=s-auto&cwd=D%3A%2Fw')).json()
  assert.equal(state.autoJudgeScope, 'workspace')
})
await check('one judgement at workspace scope covers every session of it', async () => {
  await (await fetch(base + '/session-mode', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 's-auto', workspaceId: 'w1', independent: false }),
  })).json()
  judgeReply = '["alpha"]'
  await globalProvider.list({ cwd: 'D:/w' })
  for (const extra of createdProviders.slice(1)) await extra.list({ cwd: 'D:/w' })
  await new Promise(resolve => setTimeout(resolve, 80))
  const state = await (await fetch(base + '/state?sessionId=s-auto&cwd=D%3A%2Fw')).json()
  assert.equal(state.workspaceAuto.judged, true)
  assert.deepEqual(state.workspaceAuto.names, ['alpha'])
  assert.deepEqual(state.disabled.map(item => item.name), ['alpha'], 'the session inherits the workspace set')
})
await check('a second trigger does not judge the workspace again', async () => {
  judgeReply = '["gamma"]'
  for (const extra of createdProviders.slice(1)) await extra.list({ cwd: 'D:/w' })
  await new Promise(resolve => setTimeout(resolve, 80))
  const state = await (await fetch(base + '/state?sessionId=s-auto&cwd=D%3A%2Fw')).json()
  assert.deepEqual(state.workspaceAuto.names, ['alpha'])
})

console.log('[11] judging can start from the global provider')
await check('a global lookup with an agent scope judges that agent', async () => {
  // Reset to session scope: the previous section left the judge on workspace scope.
  await (await fetch(base + '/auto', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: true, scope: 'session' }),
  })).json()
  judgeReply = '["alpha"]'
  await globalProvider.list({ cwd: 'D:/w', scope: globalAgent })
  await new Promise(resolve => setTimeout(resolve, 80))
  const state = await (await fetch(base + '/state?sessionId=s-global&cwd=D%3A%2Fw')).json()
  assert.equal(state.auto.judged, true, 'the fallback trigger works even without an agent provider')
  assert.deepEqual(state.auto.names, ['alpha'])
})

console.log('[12] a broken model route is retried a bounded number of times')
await check('after three failures the session is marked judged and stops retrying', async () => {
  llmFails = true
  llmCalls = 0
  for (let round = 0; round < 6; round += 1) {
    await globalProvider.list({ cwd: 'D:/w', scope: downAgent })
    await new Promise(resolve => setTimeout(resolve, 40))
  }
  llmFails = false
  assert.equal(llmCalls, 3, 'the judge stops after the retry limit')
  const state = await (await fetch(base + '/state?sessionId=s-down&cwd=D%3A%2Fw')).json()
  assert.equal(state.auto.judged, true, 'giving up still records a judgement so it never loops')
  assert.deepEqual(state.auto.names, [])
})

console.log('[13] stale session records')
await check('a record whose session no longer exists is listed and can be removed', async () => {
  await (await fetch(base + '/toggle', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 's-gone', name: 'alpha', disabled: true }),
  })).json()
  const stale = await (await fetch(base + '/stale')).json()
  assert.equal(stale.stale.some(row => row.id === 's-gone'), true)
  assert.equal(stale.stale.find(row => row.id === 's-gone').hidden, 1)
  assert.equal(stale.stale.some(row => row.id === 's-live'), false, 'a session of the registry is not stale')
  const pruned = await (await fetch(base + '/prune', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ids: ['s-gone'] }),
  })).json()
  assert.deepEqual(pruned.removed, ['s-gone'])
  const after = await (await fetch(base + '/stale')).json()
  assert.equal(after.stale.some(row => row.id === 's-gone'), false)
})

console.log('[14] closing a whole level')
await check('bulk close hides every catalog skill and reopening clears it', async () => {
  const closed = await (await fetch(base + '/bulk', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ workspaceId: 'w1', action: 'none', title: 'W1', path: 'D:/w' }),
  })).json()
  assert.equal(closed.ok, true)
  assert.ok(closed.count >= 2, 'the catalog was read: ' + closed.count)
  const state = await (await fetch(base + '/state?workspaceId=w1&cwd=D%3A%2Fw')).json()
  assert.equal(state.allOff, true)
  assert.ok(state.disabled.length >= 2, 'all manageable skills are hidden')
  const reopened = await (await fetch(base + '/bulk', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ workspaceId: 'w1', action: 'all' }),
  })).json()
  assert.equal(reopened.ok, true)
  const after = await (await fetch(base + '/state?workspaceId=w1&cwd=D%3A%2Fw')).json()
  assert.equal(after.allOff, false)
  assert.equal(after.disabled.length, 0)
})

await new Promise(resolve => server.close(resolve))

if (failures.length > 0) {
  console.log('FAILED ' + failures.length)
  process.exitCode = 1
} else {
  console.log('ALL PASS (' + passed + ')')
}
