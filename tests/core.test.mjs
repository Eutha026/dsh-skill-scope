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
  setIndependentInConfig,
  setStubInConfig,
  shadowCandidates,
  toggleInConfig,
  workspaceForCwd,
  autoStateOf,
  hasSessionEntry,
  markAutoJudged,
  clearAutoJudged,
  markWorkspaceJudged,
  removeSessions,
  workspaceAutoState,
  recordMisjudge,
  setAllOff,
  hiddenNames,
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
test('stubs are on by default, so the model still sees the name', () => {
  const cfg = normalizeConfig({ global: { disabled: ['a', 'b'] } })
  const shadows = shadowCandidates(cfg, {})
  assert.equal(shadows.length, 2)
  assert.deepEqual(shadows.map(s => s.name), ['a', 'b'])
  for (const shadow of shadows) {
    assert.equal(shadow.invocation.modelInvocable, true)
    assert.equal(shadow.invocation.userInvocable, false)
    assert.equal(shadow.provider, PROVIDER)
    assert.equal(shadow.rank, RANK)
    assert.equal(shadow.metadata.stub, true)
  }
})
test('stubs cannot be turned off', () => {
  const cfg = setStubInConfig(normalizeConfig({ global: { disabled: ['a'] } }), {}, false)
  assert.equal(resolveScope(cfg, {}).stub, true)
  const shadows = shadowCandidates(cfg, {})
  assert.equal(shadows.length, 1)
  assert.equal(shadows[0].invocation.modelInvocable, true)
  assert.equal(shadows[0].metadata.stub, true)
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

// -- independence switch -----------------------------------------------------
const wsHidden = toggleInConfig(emptyConfig(), { workspaceId: 'w1' }, 'alpha', true, { description: 'A' })
const madeOwn = setIndependentInConfig(wsHidden, { sessionId: 's1', workspaceId: 'w1', title: 'T' }, true)
assert.deepEqual(madeOwn.sessions.s1.disabled, ['alpha'], 'new own scope starts from what it inherited')
const backToWs = setIndependentInConfig(madeOwn, { sessionId: 's1', workspaceId: 'w1' }, false)
assert.equal(backToWs.sessions.s1, undefined, 'follow mode drops the record')
assert.deepEqual(resolveScope(backToWs, { sessionId: 's1', workspaceId: 'w1' }).disabled, ['alpha'])
const ownChanged = toggleInConfig(madeOwn, { sessionId: 's1', workspaceId: 'w1' }, 'beta', true, { description: 'B' })
assert.deepEqual(ownChanged.sessions.s1.disabled, ['alpha', 'beta'])
assert.deepEqual(ownChanged.workspaces.w1.disabled, ['alpha'], 'own scope does not leak into the workspace')
console.log('  ok  independence switch snapshots inheritance and can fall back')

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

console.log('[8] automatic judgement')
test('a judged session records what it hid', () => {
  const cfg = markAutoJudged(base(), { sessionId: 's1', workspaceId: WS }, ['alpha', 'beta'], '2026-01-01T00:00:00.000Z')
  assert.deepEqual(cfg.sessions.s1.disabled, ['alpha', 'beta'])
  assert.deepEqual(cfg.sessions.s1.auto.names, ['alpha', 'beta'])
  const state = autoStateOf(cfg, 's1')
  assert.equal(state.judged, true)
  assert.equal(state.misjudge, 0)
  assert.equal(autoStateOf(cfg, 's2').judged, false)
})

test('the automatic judge defaults to on and can be switched off', () => {
  assert.equal(normalizeConfig({}).global.autoJudge, true)
  assert.equal(normalizeConfig({ global: { autoJudge: false } }).global.autoJudge, false)
  const state = buildState(normalizeConfig({}), { where: {}, skills: [] })
  assert.equal(state.autoJudge, true)
})

test('only auto-hidden skills count as misjudgements', () => {
  let cfg = markAutoJudged(base(), { sessionId: 's1', workspaceId: WS }, ['alpha'], '2026-01-01T00:00:00.000Z')
  cfg = recordMisjudge(cfg, { sessionId: 's1' }, 'alpha')
  cfg = recordMisjudge(cfg, { sessionId: 's1' }, 'alpha')
  assert.equal(autoStateOf(cfg, 's1').misjudge, 2)
  const untouched = recordMisjudge(cfg, { sessionId: 's1' }, 'beta')
  assert.equal(autoStateOf(untouched, 's1').misjudge, 2, 'a skill the judge did not hide is not a misjudgement')
})

test('re-judging forgets the verdict and undoes what it hid', () => {
  let cfg = markAutoJudged(base(), { sessionId: 's1', workspaceId: WS }, ['alpha'], '2026-01-01T00:00:00.000Z')
  cfg = recordMisjudge(cfg, { sessionId: 's1' }, 'alpha')
  cfg = toggleInConfig(cfg, { level: 'session', sessionId: 's1', workspaceId: WS }, 'beta', true)
  assert.equal(autoStateOf(cfg, 's1').judged, true)
  const cleared = clearAutoJudged(cfg, { sessionId: 'session-s1' })
  assert.equal(autoStateOf(cleared, 's1').judged, false)
  assert.equal(autoStateOf(cleared, 's1').misjudge, 1, 'the tally is history, not state')
  assert.deepEqual(cleared.sessions.s1.disabled, ['beta'], 'the auto-hidden name is reverted, the manual one stays')
  assert.equal(cleared.sessions.s1.known.alpha, undefined, 'its remembered description is dropped too')
})

test('session entries are found under either id spelling', () => {
  const cfg = markAutoJudged(base(), { sessionId: 'session-abc', workspaceId: WS }, [], '2026-01-01T00:00:00.000Z')
  assert.equal(hasSessionEntry(cfg, 'abc'), true)
  assert.equal(hasSessionEntry(cfg, 'session-abc'), true)
  assert.equal(hasSessionEntry(cfg, 'nope'), false)
})

test('a prefixed and a bare session entry are folded into one', () => {
  const cfg = normalizeConfig({
    sessions: {
      'session-abc': { disabled: ['alpha'], known: {}, updatedAt: '2026-01-01T00:00:00Z', misjudge: 1 },
      abc: { disabled: ['beta'], known: { beta: { description: 'B' } }, updatedAt: '2026-01-02T00:00:00Z', misjudge: 3 },
    },
  })
  assert.deepEqual(Object.keys(cfg.sessions), ['abc'])
  assert.deepEqual(cfg.sessions.abc.disabled.sort(), ['alpha', 'beta'])
  assert.equal(cfg.sessions.abc.misjudge, 3)
  assert.equal(cfg.sessions.abc.updatedAt, '2026-01-02T00:00:00Z')
  assert.equal(resolveScope(cfg, { sessionId: 'session-abc' }).disabled.length, 2)
  assert.equal(resolveScope(cfg, { sessionId: 'abc' }).disabled.length, 2)
})

test('the judge can work at workspace scope', () => {
  assert.equal(normalizeConfig({ global: { autoJudgeScope: 'workspace' } }).global.autoJudgeScope, 'workspace')
  assert.equal(normalizeConfig({ global: { autoJudgeScope: 'nonsense' } }).global.autoJudgeScope, 'session')
  const cfg = markWorkspaceJudged(base(), { workspaceId: WS, title: 'W' }, ['alpha'], '2026-01-01T00:00:00.000Z',
    { alpha: { description: 'A', source: 'user-dsh', path: '' } })
  assert.deepEqual(cfg.workspaces[WS].auto.names, ['alpha'])
  assert.equal(workspaceAutoState(cfg, WS).judged, true)
  assert.equal(workspaceAutoState(cfg, 'other').judged, false)
  // a session that never judged anything inherits the workspace decision
  assert.deepEqual(resolveScope(cfg, { sessionId: 's9', workspaceId: WS }).disabled, ['alpha'])
  // and keeps the purpose excerpt so stub mode can show it
  const [shadow] = shadowCandidates(cfg, { sessionId: 's9', workspaceId: WS })
  assert.equal(shadow.name, 'alpha')
  assert.match(shadow.description, /A/)
  // the workspace switch itself still survives a round trip through the writer
  const toggled = toggleInConfig(cfg, { workspaceId: WS }, 'beta', true, { description: 'B' }, '2026-01-02T00:00:00.000Z')
  assert.deepEqual(toggled.workspaces[WS].auto.names, ['alpha'])
  assert.deepEqual(workspaceAutoState(toggled, WS).names, ['alpha'])
})

test('stale session records can be removed by id', () => {
  let cfg = markAutoJudged(base(), { sessionId: 'gone', workspaceId: WS }, ['alpha'], '2026-01-01T00:00:00.000Z')
  cfg = { ...cfg, feedback: [{ at: 't', sessionId: 'gone', skill: 'alpha', why: 'x' }] }
  const result = removeSessions(cfg, ['session-gone'])
  assert.deepEqual(result.removed, ['gone'], 'either spelling targets the same record')
  assert.equal(hasSessionEntry(result.config, 'gone'), false)
  assert.deepEqual(result.config.feedback, [], 'the feedback of a dead session goes with it')
  const untouched = removeSessions(cfg, [])
  assert.deepEqual(untouched.removed, [])
  assert.equal(hasSessionEntry(untouched.config, 'gone'), true)
})

test('a workspace-level misjudgement is counted on the workspace', () => {
  let cfg = markWorkspaceJudged(base(), { workspaceId: WS, title: 'W' }, ['alpha'], '2026-01-01T00:00:00.000Z')
  cfg = recordMisjudge(cfg, { sessionId: 's1', workspaceId: WS }, 'alpha')
  cfg = recordMisjudge(cfg, { sessionId: 's2', workspaceId: WS }, 'alpha')
  assert.equal(workspaceAutoState(cfg, WS).misjudge, 2)
  assert.equal(autoStateOf(cfg, 's1').misjudge, 0, 'the session did not judge anything itself')
  const untouched = recordMisjudge(cfg, { sessionId: 's1', workspaceId: WS }, 'beta')
  assert.equal(workspaceAutoState(untouched, WS).misjudge, 2, 'a manually hidden skill is not a misjudgement')
})

test('the stub description keeps a short purpose excerpt', () => {
  const cfg = normalizeConfig({
    sessions: {
      abc: {
        disabled: ['humanizer'],
        known: { humanizer: { description: '去除文本中的AI写作痕迹，让文字读起来更像人类写作。', source: 'user-dsh', path: '' } },
        stub: true,
      },
    },
  })
  const [shadow] = shadowCandidates(cfg, { sessionId: 'abc' })
  assert.equal(shadow.name, 'humanizer')
  assert.equal(shadow.invocation.modelInvocable, true, 'stub mode keeps the name visible')
  assert.match(shadow.description, /^（已隐藏）/)
  assert.match(shadow.description, /去除文本中的AI写作痕迹/)
  assert.match(shadow.description, /skill_scope_manage/)
})

console.log('')
if (failures.length > 0) {
  console.log('FAILED ' + failures.length + ' / ' + (passed + failures.length))
  process.exitCode = 1
} else {
  console.log('[10] closing everything stays closed for future skills')
  test('a closed level hides skills installed later', () => {
    let cfg = emptyConfig()
    cfg = setAllOff(cfg, { level: 'workspace', workspaceId: 'w1', title: 'W' }, true, ['alpha', 'beta'])
    assert.equal(resolveScope(cfg, { workspaceId: 'w1' }).allOff, true, 'workspace records the closed state')
    assert.deepEqual(hiddenNames(cfg, { workspaceId: 'w1' }, ['alpha', 'beta', 'gamma-new']).sort(),
      ['alpha', 'beta', 'gamma-new'], 'a skill installed later is hidden too')
    assert.equal(shadowCandidates(cfg, { workspaceId: 'w1' }, ['alpha', 'beta', 'gamma-new']).length, 3,
      'a skill installed later still gets a stub')
  })
  test('switching one on while closed makes it an exception', () => {
    let cfg = emptyConfig()
    cfg = setAllOff(cfg, { level: 'workspace', workspaceId: 'w1' }, true, ['alpha', 'beta'])
    cfg = toggleInConfig(cfg, { level: 'workspace', workspaceId: 'w1' }, 'beta', false, { description: 'B' })
    assert.deepEqual(hiddenNames(cfg, { workspaceId: 'w1' }, ['alpha', 'beta', 'gamma-new']).sort(),
      ['alpha', 'gamma-new'], 'the exception stays visible')
    cfg = toggleInConfig(cfg, { level: 'workspace', workspaceId: 'w1' }, 'beta', true, {})
    assert.deepEqual(hiddenNames(cfg, { workspaceId: 'w1' }, ['alpha', 'beta']).sort(),
      ['alpha', 'beta'], 'switching it off again drops the exception')
  })
  test('reopening clears the closed state', () => {
    let cfg = emptyConfig()
    cfg = setAllOff(cfg, { level: 'workspace', workspaceId: 'w1' }, true, ['alpha', 'beta'])
    cfg = setAllOff(cfg, { level: 'workspace', workspaceId: 'w1' }, false, [])
    assert.equal(resolveScope(cfg, { workspaceId: 'w1' }).allOff, false, 'reopening clears the state')
    assert.deepEqual(hiddenNames(cfg, { workspaceId: 'w1' }, ['alpha', 'beta']), [], 'nothing stays hidden')
  })

  console.log('ALL PASS (' + passed + ')')
}
