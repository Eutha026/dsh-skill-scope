/**
 * Pure-logic tests for dsh-skill-scope. No host, no browser, no Illustrator.
 * Run: node tests/core.test.mjs
 */
import assert from 'node:assert/strict'
import {
  PROVIDER,
  RANK,
  buildState,
  emptyConfig,
  normalizeConfig,
  pruneSessions,
  resolveScope,
  shadowCandidates,
  toggleInConfig,
  workspaceForCwd,
} from '../lib/core.js'

let passed = 0
const failures = []

function test(name, fn) {
  try {
    fn()
    passed += 1
    console.log('  ok  ' + name)
  } catch (error) {
    failures.push({ name, error })
    console.log('  FAIL ' + name + ' :: ' + (error && error.message))
  }
}

const WS = 'ws-1'
const WS2 = 'ws-2'

function base() {
  return normalizeConfig({})
}

console.log('[1] config normalization')
test('empty config has all three layers', () => {
  const cfg = emptyConfig()
  assert.deepEqual(cfg.global.disabled, [])
  assert.deepEqual(cfg.workspaces, {})
  assert.deepEqual(cfg.sessions, {})
})
test('junk input falls back to empty', () => {
  for (const junk of [null, 42, 'x', [], { global: 5 }]) {
    assert.deepEqual(normalizeConfig(junk).global.disabled, [])
  }
})
test('names are trimmed, deduped and sorted', () => {
  const cfg = normalizeConfig({ global: { disabled: [' b', 'a', 'b ', '', '  '] } })
  assert.deepEqual(cfg.global.disabled, ['a', 'b'])
})
test('unknown workspace entries are dropped', () => {
  const cfg = normalizeConfig({ workspaces: { '': { disabled: ['x'] }, [WS]: null } })
  assert.deepEqual(Object.keys(cfg.workspaces), [])
})
test('known metadata keeps only the three documented fields', () => {
  const cfg = normalizeConfig({ workspaces: { [WS]: { path: 'D:/w', disabled: [], known: { a: { description: 'd', source: 'user-dsh', path: 'p', extra: 1 } } } } })
  assert.deepEqual(cfg.workspaces[WS].known.a, { description: 'd', source: 'user-dsh', path: 'p' })
})

console.log('[2] workspace resolution by cwd')
test('exact and nested paths match, separators normalized', () => {
  const cfg = normalizeConfig({ workspaces: {
    [WS]: { path: 'D:\\work\\a' },
    [WS2]: { path: 'D:/work/a/inner' },
  } })
  assert.equal(workspaceForCwd(cfg, 'D:/work/a').id, WS)
  assert.equal(workspaceForCwd(cfg, 'D:/work/a/sub').id, WS)
  assert.equal(workspaceForCwd(cfg, 'D:/work/a/inner').id, WS2)
  assert.equal(workspaceForCwd(cfg, 'D:/work/ab'), undefined)
})
test('no cwd or no workspaces resolves to nothing', () => {
  assert.equal(workspaceForCwd(base(), ''), undefined)
  assert.equal(workspaceForCwd(base(), 'D:/x'), undefined)
})

console.log('[3] scope precedence')
test('global applies when nothing is set', () => {
  const cfg = normalizeConfig({ global: { disabled: ['a'] } })
  assert.equal(resolveScope(cfg, { workspaceId: WS }).level, 'global')
  assert.deepEqual(resolveScope(cfg, { workspaceId: WS }).disabled, ['a'])
})
test('workspace beats global', () => {
  const cfg = normalizeConfig({
    global: { disabled: ['a'] },
    workspaces: { [WS]: { path: 'D:/w', disabled: ['b'] } },
  })
  const scope = resolveScope(cfg, { workspaceId: WS })
  assert.equal(scope.level, 'workspace')
  assert.deepEqual(scope.disabled, ['b'])
})
test('session beats workspace', () => {
  const cfg = normalizeConfig({
    workspaces: { [WS]: { path: 'D:/w', disabled: ['b'] } },
    sessions: { s1: { workspaceId: WS, disabled: ['c'] } },
  })
  const scope = resolveScope(cfg, { workspaceId: WS, sessionId: 's1' })
  assert.equal(scope.level, 'session')
  assert.deepEqual(scope.disabled, ['c'])
})

console.log('[4] toggling')
test('first workspace edit snapshots the inherited set', () => {
  const cfg = normalizeConfig({ global: { disabled: ['a'] } })
  const next = toggleInConfig(cfg, { workspaceId: WS, path: 'D:/w', title: 'W' }, 'b', true)
  assert.deepEqual(next.workspaces[WS].disabled, ['a', 'b'])
  assert.equal(next.workspaces[WS].path, 'D:/w')
  assert.equal(next.workspaces[WS].title, 'W')
  // and the snapshot is independent from later global edits
  const later = normalizeConfig({ ...next, global: { disabled: ['a', 'z'] } })
  assert.deepEqual(resolveScope(later, { workspaceId: WS }).disabled, ['a', 'b'])
})
test('hiding records metadata, showing drops it', () => {
  let cfg = base()
  cfg = toggleInConfig(cfg, { workspaceId: WS, path: 'D:/w' }, 'x', true, { description: 'dx', source: 'user-dsh', path: 'px' })
  assert.equal(cfg.workspaces[WS].known.x.description, 'dx')
  cfg = toggleInConfig(cfg, { workspaceId: WS }, 'x', false)
  assert.deepEqual(cfg.workspaces[WS].disabled, [])
  assert.equal(cfg.workspaces[WS].known.x, undefined)
})
test('global edit needs no workspace', () => {
  const cfg = toggleInConfig(base(), {}, 'x', true, { description: 'd' })
  assert.deepEqual(cfg.global.disabled, ['x'])
  assert.deepEqual(Object.keys(cfg.workspaces), [])
})
test('empty names are rejected', () => {
  assert.throws(() => toggleInConfig(base(), {}, '   ', true), /required/)
})
test('toggling is idempotent', () => {
  let cfg = base()
  cfg = toggleInConfig(cfg, {}, 'x', true)
  cfg = toggleInConfig(cfg, {}, 'x', true)
  assert.deepEqual(cfg.global.disabled, ['x'])
})
test('session edit snapshots the workspace set', () => {
  const cfg = normalizeConfig({ workspaces: { [WS]: { path: 'D:/w', disabled: ['a'] } } })
  const next = toggleInConfig(cfg, { workspaceId: WS, sessionId: 's1' }, 'b', true)
  assert.deepEqual(next.sessions.s1.disabled, ['a', 'b'])
  assert.equal(next.sessions.s1.workspaceId, WS)
})

console.log('[5] shadows')
test('one shadow per disabled name with both surfaces off', () => {
  const cfg = normalizeConfig({ global: { disabled: ['a', 'b'] } })
  const shadows = shadowCandidates(cfg, {})
  assert.equal(shadows.length, 2)
  assert.deepEqual(shadows.map(s => s.name), ['a', 'b'])
  for (const shadow of shadows) {
    assert.equal(shadow.invocation.modelInvocable, false)
    assert.equal(shadow.invocation.userInvocable, false)
    assert.equal(shadow.provider, PROVIDER)
    assert.equal(shadow.rank, RANK)
  }
})
test('rank beats every filesystem layer and the runtime layer', () => {
  assert.ok(RANK < 100 && RANK < 250 && RANK < 600)
})
test('no disabled names means no candidates', () => {
  assert.deepEqual(shadowCandidates(base(), { workspaceId: WS }), [])
})

console.log('[6] panel state')
test('hidden skills leave the visible list and appear in the disabled list', () => {
  const cfg = normalizeConfig({ global: { disabled: ['b'], }, workspaces: {} })
  cfg.global.known = { b: { description: 'B desc', source: 'user-dsh', path: '' } }
  const state = buildState(cfg, {
    where: { workspaceId: WS, workspaceTitle: 'W', workspacePath: 'D:/w' },
    skills: [
      { name: 'a', description: 'A', source: 'user-dsh', invocation: { modelInvocable: true, userInvocable: true } },
      { name: 'b', description: 'B', source: 'user-dsh', invocation: { modelInvocable: false, userInvocable: false } },
    ],
    version: '0.1.0',
  })
  assert.deepEqual(state.skills.map(s => s.name), ['a'])
  assert.deepEqual(state.disabled.map(s => s.name), ['b'])
  assert.equal(state.disabled[0].description, 'B desc')
  assert.equal(state.disabled[0].known, true)
  assert.equal(state.level, 'global')
  assert.equal(state.inheritedFrom, 'global')
  assert.equal(state.hasWorkspaceEntry, false)
})
test('a disabled name without metadata is marked unknown', () => {
  const cfg = normalizeConfig({ workspaces: { [WS]: { path: 'D:/w', disabled: ['ghost'] } } })
  const state = buildState(cfg, { where: { workspaceId: WS }, skills: [] })
  assert.equal(state.disabled[0].known, false)
  assert.equal(state.disabled[0].description, '')
})
test('state counts both layers', () => {
  const cfg = normalizeConfig({
    global: { disabled: ['a'] },
    workspaces: { [WS]: { path: 'D:/w', disabled: ['a', 'b'] } },
  })
  const state = buildState(cfg, { where: { workspaceId: WS }, skills: [] })
  assert.equal(state.globalDisabled, 1)
  assert.equal(state.disabled.length, 2)
})

console.log('[7] session pruning')
test('records for sessions that no longer exist are removed', () => {
  const cfg = normalizeConfig({ sessions: {
    s1: { disabled: ['a'] },
    s2: { disabled: ['b'] },
  } })
  const result = pruneSessions(cfg, ['s1'])
  assert.deepEqual(result.removed, ['s2'])
  assert.deepEqual(Object.keys(result.config.sessions), ['s1'])
})

console.log('')
if (failures.length > 0) {
  console.log('FAILED ' + failures.length + ' / ' + (passed + failures.length))
  process.exitCode = 1
} else {
  console.log('ALL PASS (' + passed + ')')
}
