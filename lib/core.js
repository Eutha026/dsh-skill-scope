/**
 * Pure scope logic for dsh-skill-scope.
 *
 * Everything here is deterministic and free of I/O so Node tests can drive it
 * directly. The host half owns the file, the client half owns the pixels.
 */

/** Provider name shown in skill metadata; also the marker the panel uses to spot shadows. */
export const PROVIDER = 'skill-scope'

/**
 * Lower ranks win a duplicate name before provider registration order matters.
 * 50 sits ahead of the filesystem provider (project 100 … bundled 600) and the
 * runtime provider (250), so a shadow always beats the skill it hides.
 */
export const RANK = 50

/** Description carried by a shadow so the model understands the absence is deliberate. */
/**
 * The stub a hidden skill leaves behind when the session asks for a visible
 * name: the model still sees that the skill exists, but nothing inviting.
 */
export const STUB_DESCRIPTION = '（已隐藏）本轮确需时用 skill_scope_manage 开启，否则不要提及。'

function excerpt(text, limit) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (clean === '') return ''
  return clean.length > limit ? clean.slice(0, limit).replace(/[，。；、,.;:\s]+$/, '') + '…' : clean
}

export const SHADOW_DESCRIPTION = '该技能在当前作用域已被用户隐藏，不要调用。'

/** Schema version written into the config file. */
export const CONFIG_VERSION = 1

/** @returns {object} A fresh empty configuration. */
export function emptyConfig() {
  return {
    version: CONFIG_VERSION,
    global: { disabled: [], known: {}, autoJudge: true, autoJudgeScope: 'session' },
    workspaces: {},
    sessions: {},
    feedback: [],
  }
}

function asString(value) {
  return typeof value === 'string' ? value : ''
}

function asNameList(value) {
  if (!Array.isArray(value)) return []
  const seen = new Set()
  const out = []
  for (const item of value) {
    const name = asString(item).trim()
    if (name === '' || seen.has(name)) continue
    seen.add(name)
    out.push(name)
  }
  return out.sort((a, b) => a.localeCompare(b))
}

function asKnown(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  const out = {}
  for (const [name, meta] of Object.entries(value)) {
    if (name === '' || meta === null || typeof meta !== 'object') continue
    out[name] = {
      description: asString(meta.description),
      source: asString(meta.source),
      path: asString(meta.path),
    }
  }
  return out
}

/**
 * Coerce arbitrary parsed JSON into the documented shape. Unknown keys are
 * dropped rather than carried forward, so a hand-edited file cannot poison a
 * later write.
 * @param {unknown} raw - parsed config file, or anything else.
 * @returns {object} a valid configuration.
 */
/**
 * Compare two paths the way Windows and the workspace registry do: slashes
 * unified, trailing separators dropped, case folded.
 * @param {string} value
 * @returns {string}
 */
export function normalizePath(value) {
  return asString(value).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

export function normalizeConfig(raw) {
  const base = emptyConfig()
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return base

  if (raw.global !== null && typeof raw.global === 'object') {
    base.global.disabled = asNameList(raw.global.disabled)
    base.global.known = asKnown(raw.global.known)
  }
  if (raw.global !== null && typeof raw.global === 'object' && typeof raw.global.stub === 'boolean') {
    base.global.stub = raw.global.stub
  }
  if (raw.global !== null && typeof raw.global === 'object' && typeof raw.global.autoJudge === 'boolean') {
    base.global.autoJudge = raw.global.autoJudge
  }
  if (raw.global !== null && typeof raw.global === 'object'
    && (raw.global.autoJudgeScope === 'workspace' || raw.global.autoJudgeScope === 'session')) {
    base.global.autoJudgeScope = raw.global.autoJudgeScope
  }
  for (const [id, entry] of Object.entries(raw.workspaces ?? {})) {
    if (id === '' || entry === null || typeof entry !== 'object') continue
    base.workspaces[id] = {
      title: asString(entry.title),
      path: asString(entry.path),
      disabled: asNameList(entry.disabled),
      known: asKnown(entry.known),
      ...(entry.allOff === true ? { allOff: true, allowed: asNameList(entry.allowed) } : {}),
      ...(typeof entry.stub === 'boolean' ? { stub: entry.stub } : {}),
      ...(entry.auto !== null && typeof entry.auto === 'object' && Array.isArray(entry.auto.names)
        ? { auto: { at: asString(entry.auto.at), names: asNameList(entry.auto.names) } }
        : {}),
      ...(typeof entry.misjudge === 'number' && entry.misjudge > 0 ? { misjudge: entry.misjudge } : {}),
      updatedAt: asString(entry.updatedAt),
    }
  }
  if (Array.isArray(raw.feedback)) {
    base.feedback = raw.feedback
      .filter(item => item !== null && typeof item === 'object' && typeof item.skill === 'string')
      .slice(-200)
      .map(item => ({
        at: asString(item.at),
        sessionId: asString(item.sessionId),
        workspaceId: asString(item.workspaceId),
        skill: asString(item.skill),
        kind: asString(item.kind) || 'needed',
        why: asString(item.why),
      }))
  }
  for (const [rawId, entry] of Object.entries(raw.sessions ?? {})) {
    if (rawId === '' || entry === null || typeof entry !== 'object') continue
    const id = canonicalSessionId(rawId)
    if (id === '') continue
    const prior = base.sessions[id]
    if (prior !== undefined) {
      // Fold a legacy prefixed twin into the bare key instead of keeping both.
      const mergedDisabled = prior.disabled.slice()
      for (const name of asNameList(entry.disabled)) if (!mergedDisabled.includes(name)) mergedDisabled.push(name)
      base.sessions[id] = {
        ...prior,
        ...(entry.workspaceId ? { workspaceId: asString(entry.workspaceId) } : {}),
        disabled: mergedDisabled,
        known: { ...prior.known, ...asKnown(entry.known) },
        ...(typeof entry.stub === 'boolean' ? { stub: entry.stub } : { ...(typeof prior.stub === 'boolean' ? { stub: prior.stub } : {}) }),
        ...(entry.allOff === true ? { allOff: true, allowed: asNameList(entry.allowed) } : {}),
        ...(entry.auto !== null && typeof entry.auto === 'object' ? { auto: { at: asString(entry.auto.at), names: asNameList(entry.auto.names) } } : (prior.auto !== undefined ? { auto: prior.auto } : {})),
        misjudge: Math.max(prior.misjudge || 0, typeof entry.misjudge === 'number' ? Math.floor(entry.misjudge) : 0) || undefined,
        updatedAt: asString(entry.updatedAt) || prior.updatedAt,
      }
      if (base.sessions[id].misjudge === undefined) delete base.sessions[id].misjudge
      continue
    }
    base.sessions[id] = {
      workspaceId: asString(entry.workspaceId),
      disabled: asNameList(entry.disabled),
      known: asKnown(entry.known),
      ...(typeof entry.stub === 'boolean' ? { stub: entry.stub } : {}),
      ...(entry.auto !== null && typeof entry.auto === 'object'
        ? { auto: { at: asString(entry.auto.at), names: asNameList(entry.auto.names) } }
        : {}),
      ...(typeof entry.misjudge === 'number' && entry.misjudge > 0 ? { misjudge: Math.floor(entry.misjudge) } : {}),
      updatedAt: asString(entry.updatedAt),
    }
  }
  return base
}

/**
 * Find the workspace whose stored path contains the lookup directory.
 * The longest matching path wins so nested workspaces resolve to the inner one.
 * @param {object} cfg - normalized config.
 * @param {string} cwd - directory the caller is working in.
 * @returns {{ id: string, entry: object } | undefined}
 */
export function workspaceForCwd(cfg, cwd) {
  const needle = asString(cwd).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  if (needle === '') return undefined
  let best
  for (const [id, entry] of Object.entries(cfg.workspaces)) {
    const raw = entry.path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    if (raw === '') continue
    if (needle === raw || needle.startsWith(raw + '/')) {
      if (best === undefined || raw.length > best.length) best = { id, entry, length: raw.length }
    }
  }
  return best === undefined ? undefined : { id: best.id, entry: best.entry }
}

/**
 * Resolve which layer supplies the disabled set, and where that set came from.
 * Session beats workspace beats global; a missing layer inherits the next one
 * without writing anything.
 * @param {object} cfg - normalized config.
 * @param {{ workspaceId?: string, sessionId?: string }} where - scope selectors.
 * @returns {{ level: 'session'|'workspace'|'global', inheritedFrom: 'workspace'|'global'|null, disabled: string[], known: object, entry: object|undefined }}
 */
/**
 * Sessions are keyed by the id the panel saw, which may or may not carry the
 * `session-` prefix. Accept either spelling so a lookup never misses.
 * @param {object} cfg
 * @param {string} sessionId
 */
/**
 * Session ids arrive both bare and prefixed ("session-…"); keep one spelling in
 * the config so two code paths never create two entries for one session.
 * @param {unknown} value
 * @returns {string}
 */
export function canonicalSessionId(value) {
  const text = asString(value)
  if (text === '') return ''
  return text.replace(/^session-/, '')
}

function sessionEntryOf(cfg, sessionId) {
  const bare = canonicalSessionId(sessionId)
  if (bare === '') return undefined
  return cfg.sessions[bare] ?? cfg.sessions['session-' + bare]
}

export function resolveScope(cfg, where = {}) {
  const sessionId = asString(where.sessionId)
  const workspaceId = asString(where.workspaceId)
  const session = sessionId === '' ? undefined : sessionEntryOf(cfg, sessionId)
  if (session !== undefined) {
    return {
      level: 'session',
      inheritedFrom: null,
      disabled: session.disabled.slice(),
      allowed: (session.allowed || []).slice(),
      allOff: session.allOff === true,
      known: session.known,
      stub: true,
      entry: session,
    }
  }
  const workspace = workspaceId === '' ? undefined : cfg.workspaces[workspaceId]
  if (workspace !== undefined) {
    return {
      level: 'workspace',
      inheritedFrom: null,
      disabled: workspace.disabled.slice(),
      allowed: (workspace.allowed || []).slice(),
      allOff: workspace.allOff === true,
      known: workspace.known,
      stub: true,
      entry: workspace,
    }
  }
  return {
    level: 'global',
    inheritedFrom: workspaceId === '' ? null : 'global',
    disabled: cfg.global.disabled.slice(),
    allowed: [],
    allOff: false,
    known: cfg.global.known,
    stub: true,
    entry: undefined,
  }
}

/**
 * Hidden names for a scope, taking "close everything" into account.
 * @param {object} cfg
 * @param {object} where
 * @param {string[]} names every manageable name in the current catalog
 * @returns {string[]}
 */
export function hiddenNames(cfg, where, names) {
  const scope = resolveScope(cfg, where)
  if (!scope.allOff) return scope.disabled.slice()
  const allowed = new Set(scope.allowed)
  const out = []
  for (const name of names) if (!allowed.has(name) && !out.includes(name)) out.push(name)
  return out
}

/**
 * Whether a named layer exists, without mutating anything.
 * @param {object} cfg - normalized config.
 * @param {{ workspaceId?: string, sessionId?: string }} where - scope selectors.
 * @returns {'session'|'workspace'|'global'}
 */
export function currentLevel(cfg, where = {}) {
  return resolveScope(cfg, where).level
}

/**
 * Which layer a write lands in when the caller does not say: a session edit
 * needs a session, a workspace edit needs a workspace, everything else is global.
 * @param {{ workspaceId?: string, sessionId?: string }} where
 * @returns {'session'|'workspace'|'global'}
 */
export function defaultLevel(where = {}) {
  if (asString(where.sessionId) !== '') return 'session'
  if (asString(where.workspaceId) !== '') return 'workspace'
  return 'global'
}

function entryForWrite(cfg, where, level) {
  const next = {
    version: CONFIG_VERSION,
    global: { disabled: cfg.global.disabled.slice(), known: { ...cfg.global.known } },
    workspaces: { ...cfg.workspaces },
    sessions: { ...cfg.sessions },
  }
  const sessionId = canonicalSessionId(where.sessionId)
  const workspaceId = asString(where.workspaceId)
  if (level === 'session') {
    const existing = next.sessions[sessionId]
    const seed = existing !== undefined
      ? existing
      : { disabled: resolveScope(cfg, { workspaceId }).disabled.slice(), known: { ...resolveScope(cfg, { workspaceId }).known } }
    next.sessions[sessionId] = {
      workspaceId,
      disabled: seed.disabled.slice(),
      known: { ...seed.known },
      ...(seed.allOff === true ? { allOff: true, allowed: asNameList(seed.allowed) } : {}),
      ...(typeof seed.stub === 'boolean' ? { stub: seed.stub } : {}),
      ...(seed.auto !== undefined
        ? { auto: { at: seed.auto.at, names: seed.auto.names.slice() } }
        : {}),
      ...(typeof seed.misjudge === 'number' && seed.misjudge > 0 ? { misjudge: seed.misjudge } : {}),
      updatedAt: '',
    }
    return { next, entry: next.sessions[sessionId] }
  }
  if (level === 'workspace') {
    const existing = next.workspaces[workspaceId]
    const seed = existing !== undefined
      ? existing
      : { title: asString(where.title), path: asString(where.path), disabled: cfg.global.disabled.slice(), known: {}, updatedAt: '' }
    next.workspaces[workspaceId] = {
      title: asString(seed.title),
      path: asString(seed.path),
      disabled: seed.disabled.slice(),
      known: { ...seed.known },
      ...(seed.allOff === true ? { allOff: true, allowed: asNameList(seed.allowed) } : {}),
      ...(typeof seed.stub === 'boolean' ? { stub: seed.stub } : {}),
      ...(seed.auto !== undefined
        ? { auto: { at: asString(seed.auto.at), names: asNameList(seed.auto.names) } }
        : {}),
      ...(typeof seed.misjudge === 'number' && seed.misjudge > 0 ? { misjudge: seed.misjudge } : {}),
      updatedAt: '',
    }
    return { next, entry: next.workspaces[workspaceId] }
  }
  return { next, entry: next.global }
}

/**
 * Apply one checkbox change and return a new config. The first edit of a layer
 * materializes it from the layer it was inheriting, so later global edits no
 * longer leak into it — that is what "this workspace has its own rules" means.
 * @param {object} cfg - normalized config.
 * @param {{ workspaceId?: string, sessionId?: string, title?: string, path?: string, level?: string }} where - scope selectors.
 * @param {string} skillName - skill to change.
 * @param {boolean} disabled - desired state.
 * @param {{ description?: string, source?: string, path?: string }} [meta] - metadata captured when hiding.
 * @param {string} [now] - ISO timestamp (injectable for tests).
 * @returns {object} a new normalized config.
 */
export function toggleInConfig(cfg, where, skillName, disabled, meta = {}, now = new Date().toISOString()) {
  const name = asString(skillName).trim()
  if (name === '') throw new Error('skill name is required')
  const level = where.level ?? defaultLevel(where)
  const { next, entry } = entryForWrite(cfg, where, level)
  const set = new Set(entry.disabled)
  const allowed = new Set(entry.allOff === true ? asNameList(entry.allowed) : [])
  if (disabled) {
    set.add(name)
    allowed.delete(name)
    entry.known = { ...entry.known, [name]: {
      description: asString(meta.description),
      source: asString(meta.source),
      path: asString(meta.path),
    } }
  } else {
    set.delete(name)
    if (entry.allOff === true) allowed.add(name)
    if (entry.known !== undefined) {
      const { [name]: _dropped, ...rest } = entry.known
      entry.known = rest
    }
  }
  if (entry.allOff === true) entry.allowed = Array.from(allowed).sort((a, b) => a.localeCompare(b))
  entry.disabled = Array.from(set).sort((a, b) => a.localeCompare(b))
  entry.updatedAt = now
  return normalizeConfig(next)
}

/**
 * Turn the stub for one session on or off. Stubs only make sense per session,
 * because they exist so that one conversation can report a missing skill.
 * @param {object} cfg - normalized config.
 * @param {{ workspaceId?: string, sessionId?: string, title?: string, path?: string }} where
 * @param {boolean} stub
 * @param {string} [now] - ISO timestamp.
 * @returns {object} a new normalized config.
 */
export function setStubInConfig(cfg, where = {}, stub, now = new Date().toISOString()) {
  const level = asString(where.level) || defaultLevel(where)
  if (level === 'session' && asString(where.sessionId) === '') {
    throw new Error('session id is required for a session stub')
  }
  if (level === 'workspace' && asString(where.workspaceId) === '') {
    throw new Error('workspace id is required for a workspace stub')
  }
  const { next, entry } = entryForWrite(cfg, where, level)
  entry.stub = stub === true
  entry.updatedAt = now
  return normalizeConfig(next)
}

/**
 * Turn a session into its own scope, or drop it back into the workspace.
 * Enabling snapshots what the session currently inherits, so flipping the
 * switch is inert until the user actually changes something.
 * @param {object} cfg - normalized config.
 * @param {object} where - `{ sessionId, workspaceId, title, path }`.
 * @param {boolean} independent - true keeps a session entry, false removes it.
 * @param {string} [now] - ISO timestamp.
 * @returns {object} the next config.
 */
export function setIndependentInConfig(cfg, where = {}, independent, now = new Date().toISOString()) {
  const sessionId = canonicalSessionId(where.sessionId)
  if (sessionId === '') throw new Error('session id is required to switch independence')
  const sessions = { ...cfg.sessions }
  if (independent !== true) {
    delete sessions[sessionId]
    return normalizeConfig({ ...cfg, sessions })
  }
  if (sessions[sessionId]) return cfg
  const inherited = resolveScope(cfg, { workspaceId: where.workspaceId })
  sessions[sessionId] = {
    workspaceId: asString(where.workspaceId),
    disabled: inherited.disabled.slice(),
    known: { ...inherited.known },
    stub: inherited.stub === true,
    updatedAt: now,
  }
  return normalizeConfig({ ...cfg, sessions })
}

/**
 * Clear every session record that no longer maps to a live session.
 * @param {object} cfg - normalized config.
 * @param {Iterable<string>} liveSessionIds - sessions the host can still see.
 * @returns {{ config: object, removed: string[] }}
 */
export function pruneSessions(cfg, liveSessionIds) {
  const live = new Set(Array.from(liveSessionIds, value => asString(value)))
  const sessions = {}
  const removed = []
  for (const [id, entry] of Object.entries(cfg.sessions)) {
    if (live.has(id)) sessions[id] = entry
    else removed.push(id)
  }
  return { config: normalizeConfig({ ...cfg, sessions }), removed }
}

/**
 * Build the shadow candidates for one lookup: one per disabled name, carrying
 * the same name so it wins the merge, with both invocation surfaces off.
 * @param {object} cfg - normalized config.
 * @param {{ workspaceId?: string, sessionId?: string }} where - scope selectors.
 * @returns {object[]} provider candidates.
 */
export function sessionStub(cfg, sessionId) {
  // Stubs are always on: the knob was removed from the UI and cannot be turned off.
  void cfg
  void sessionId
  return true
}

/**
 * Resolve the config key a session id is stored under, accepting either the
 * prefixed or the bare spelling.
 * @param {object} cfg
 * @param {string} sessionId
 * @returns {string} the stored key or ''.
 */
function sessionKeyOf(cfg, sessionId) {
  const bare = asString(sessionId).replace(/^session-/, '')
  for (const key of [asString(sessionId), bare, 'session-' + bare]) {
    if (key !== '' && cfg.sessions[key] !== undefined) return key
  }
  return ''
}

/**
 * What the automatic judge has done for one session.
 * @param {object} cfg
 * @param {string} sessionId
 * @returns {{ judged: boolean, names: string[], misjudge: number, at: string }}
 */
export function hasSessionEntry(cfg, sessionId) {
  return sessionKeyOf(cfg, sessionId) !== ''
}

export function autoStateOf(cfg, sessionId) {
  const key = sessionKeyOf(cfg, sessionId)
  if (key === '') return { judged: false, names: [], misjudge: 0, at: '' }
  const entry = cfg.sessions[key]
  const names = Array.isArray(entry?.auto?.names) ? entry.auto.names.slice() : []
  return {
    judged: entry?.auto !== undefined,
    names,
    misjudge: typeof entry?.misjudge === 'number' ? entry.misjudge : 0,
    at: typeof entry?.auto?.at === 'string' ? entry.auto.at : '',
  }
}

/**
 * Record one automatic judgement: the names it hid plus a marker so the host
 * never judges the same session twice.
 * @param {object} cfg
 * @param {{ sessionId?: string, workspaceId?: string }} where
 * @param {string[]} names
 * @param {string} [now]
 * @returns {object} a new normalized config.
 */
export function markAutoJudged(cfg, where = {}, names = [], now = new Date().toISOString(), metaMap = {}) {
  const sessionId = asString(where.sessionId)
  if (sessionId === '') return cfg
  const { next, entry } = entryForWrite(cfg, { sessionId, workspaceId: asString(where.workspaceId) }, 'session')
  const list = asNameList(names)
  entry.auto = { at: now, names: list }
  const set = new Set(entry.disabled)
  for (const name of list) set.add(name)
  entry.disabled = Array.from(set).sort((a, b) => a.localeCompare(b))
  const known = { ...entry.known }
  for (const name of list) {
    const meta = metaMap[name]
    if (meta !== undefined && known[name] === undefined) known[name] = meta
  }
  entry.known = known
  entry.updatedAt = now
  return normalizeConfig(next)
}

/**
 * What the automatic judge has done for one workspace.
 * @param {object} cfg
 * @param {string} workspaceId
 * @returns {{ judged: boolean, names: string[], at: string }}
 */
export function workspaceAutoState(cfg, workspaceId) {
  const id = asString(workspaceId)
  if (id === '') return { judged: false, names: [], at: '' }
  const entry = cfg.workspaces[id]
  const names = Array.isArray(entry?.auto?.names) ? entry.auto.names.slice() : []
  return {
    judged: entry?.auto !== undefined,
    names,
    misjudge: typeof entry?.misjudge === 'number' ? entry.misjudge : 0,
    at: typeof entry?.auto?.at === 'string' ? entry.auto.at : '',
  }
}

/**
 * Record one automatic judgement at the workspace layer: every session of that
 * workspace inherits the hidden set until it edits its own rules.
 * @param {object} cfg
 * @param {{ workspaceId?: string, title?: string, path?: string }} where
 * @param {string[]} names
 * @param {string} [now]
 * @param {object} [metaMap]
 * @returns {object} a new normalized config.
 */
export function markWorkspaceJudged(cfg, where = {}, names = [], now = new Date().toISOString(), metaMap = {}) {
  const workspaceId = asString(where.workspaceId)
  if (workspaceId === '') return cfg
  const { next, entry } = entryForWrite(cfg, where, 'workspace')
  const list = asNameList(names)
  entry.auto = { at: now, names: list }
  const set = new Set(entry.disabled)
  for (const name of list) set.add(name)
  entry.disabled = Array.from(set).sort((a, b) => a.localeCompare(b))
  const known = { ...entry.known }
  for (const name of list) {
    const meta = metaMap[name]
    if (meta !== undefined && known[name] === undefined) known[name] = meta
  }
  entry.known = known
  entry.updatedAt = now
  return normalizeConfig(next)
}

/**
 * Delete exactly these session records (used by the panel's cleanup button).
 * Their feedback entries go with them: a record for a session that no longer
 * exists cannot be acted on.
 * @param {object} cfg
 * @param {string[]} ids
 * @returns {{ config: object, removed: string[] }}
 */
export function removeSessions(cfg, ids) {
  const drop = new Set((Array.isArray(ids) ? ids : []).map(value => canonicalSessionId(value)).filter(id => id !== ''))
  if (drop.size === 0) return { config: cfg, removed: [] }
  const sessions = {}
  const removed = []
  for (const [key, entry] of Object.entries(cfg.sessions)) {
    if (drop.has(key)) removed.push(key)
    else sessions[key] = entry
  }
  const feedback = cfg.feedback.filter(item => !drop.has(canonicalSessionId(item.sessionId)))
  return { config: normalizeConfig({ ...cfg, sessions, feedback }), removed }
}

/**
 * Count one skill the model had to re-enable after the judge hid it.
 * @param {object} cfg
 * @param {{ sessionId?: string }} where
 * @param {string} name
 * @param {string} [now]
 * @returns {object} a new normalized config (unchanged when the skill was not auto-hidden).
 */
/**
 * Forget that a session was auto-judged so the next request judges it again.
 * The misjudge tally stays: it is history, not state.
 * @param {object} cfg
 * @param {object} where
 * @returns {object}
 */
export function clearWorkspaceJudged(cfg, where = {}) {
  const base = normalizeConfig(cfg)
  const id = asString(where.workspaceId)
  if (id === '') return base
  const entry = base.workspaces[id]
  if (entry === undefined) return base
  const decided = entry.auto && Array.isArray(entry.auto.names) ? entry.auto.names : []
  if (decided.length > 0) {
    const drop = new Set(decided)
    entry.disabled = entry.disabled.filter(name => !drop.has(name))
    for (const name of decided) delete entry.known[name]
  }
  delete entry.auto
  return base
}

export function clearAutoJudged(cfg, where = {}) {
  const sessionId = canonicalSessionId(where.sessionId)
  if (!sessionId) return cfg
  const entry = sessionEntryOf(cfg, sessionId)
  if (entry === undefined) return cfg
  /* Undo what the judge hid, so the next verdict starts from the manual baseline. */
  const names = Array.isArray(entry.auto?.names) ? entry.auto.names : []
  if (names.length > 0) {
    const drop = new Set(names)
    entry.disabled = (entry.disabled ?? []).filter(name => !drop.has(name))
    const known = entry.known ?? {}
    entry.known = Object.fromEntries(Object.entries(known).filter(([name]) => !drop.has(name)))
  }
  delete entry.auto
  return cfg
}

export function recordMisjudge(cfg, where = {}, name, now = new Date().toISOString()) {
  const skill = asString(name).trim()
  const key = sessionKeyOf(cfg, where.sessionId)
  if (skill === '') return cfg
  if (key !== '') {
    const entry = cfg.sessions[key]
    if (entry?.auto !== undefined && entry.auto.names.includes(skill)) {
      return normalizeConfig({
        ...cfg,
        sessions: {
          ...cfg.sessions,
          [key]: { ...entry, misjudge: (typeof entry.misjudge === 'number' ? entry.misjudge : 0) + 1, updatedAt: now },
        },
      })
    }
  }
  // The judge may have decided at workspace scope; that decision belongs to the
  // workspace, so the correction is counted there instead of in one session.
  const workspaceId = asString(where.workspaceId)
  if (workspaceId === '') return cfg
  const ws = cfg.workspaces[workspaceId]
  if (ws?.auto === undefined || !ws.auto.names.includes(skill)) return cfg
  const next = entryForWrite(cfg, { workspaceId, title: ws.title, path: ws.path }, 'workspace')
  next.entry.misjudge = (typeof next.entry.misjudge === 'number' ? next.entry.misjudge : 0) + 1
  next.entry.updatedAt = now
  return normalizeConfig(next.next)
}

export function shadowCandidates(cfg, where = {}, names = []) {
  const scope = resolveScope(cfg, where)
  const stub = resolveScope(cfg, where).stub
  const hidden = scope.allOff ? hiddenNames(cfg, where, names) : scope.disabled
  return hidden.map(name => {
    const known = scope.known !== undefined && scope.known[name] !== undefined ? scope.known[name] : null
    const purpose = known !== null ? excerpt(known.description, 40) : ''
    const stubText = purpose === ''
      ? STUB_DESCRIPTION
      : '（已隐藏）' + purpose + '。本轮确需时用 skill_scope_manage 开启。'
    return {
    name,
    description: stub ? stubText : SHADOW_DESCRIPTION,
    invocation: stub
      ? { modelInvocable: true, userInvocable: false }
      : { modelInvocable: false, userInvocable: false },
    source: 'runtime',
    provider: PROVIDER,
    rank: RANK,
    locator: { name, hidden: true, stub },
    metadata: { hiddenBy: PROVIDER, level: scope.level, stub },
    }
  })
}

/**
 * Turn a whole page of skills on or off at once.
 * The user-facing model is one boolean per skill; this writes that snapshot.
 * @param {object} cfg - normalized config.
 * @param {object} where - scope selectors (may carry `level`).
 * @param {string[]} names - skill names to write.
 * @param {boolean} disabled - target state.
 * @param {Record<string, { description?: string, source?: string, path?: string }>} [metaMap] - metadata for hidden ones.
 * @param {string} [now] - ISO timestamp.
 * @returns {object} a new normalized config.
 */
export function bulkSetInConfig(cfg, where = {}, names = [], disabled = true, metaMap = {}, now = new Date().toISOString()) {
  const level = where.level ?? defaultLevel(where)
  const { next, entry } = entryForWrite(cfg, where, level)
  const set = new Set(entry.disabled)
  for (const raw of names) {
    const name = asString(raw).trim()
    if (name === '') continue
    if (disabled) {
      set.add(name)
      const meta = metaMap[name] ?? {}
      entry.known = {
        ...entry.known,
        [name]: {
          description: asString(meta.description),
          source: asString(meta.source),
          path: asString(meta.path),
        },
      }
    } else {
      set.delete(name)
      if (entry.known !== undefined) {
        const { [name]: _dropped, ...rest } = entry.known
        entry.known = rest
      }
    }
  }
  entry.disabled = Array.from(set).sort((a, b) => a.localeCompare(b))
  entry.updatedAt = now
  return normalizeConfig(next)
}

/**
 * Close or reopen every skill of one level. "Closed" keeps the level closed for
 * skills that are installed later, which a plain name list cannot express.
 * @param {object} cfg - normalized config.
 * @param {{ level?: string, workspaceId?: string, sessionId?: string, title?: string, path?: string }} where
 * @param {boolean} allOff - true closes everything, false reopens everything.
 * @param {string[]} [names] - every manageable name in the current catalog.
 * @param {string} [now]
 * @returns {object} normalized config.
 */
export function setAllOff(cfg, where = {}, allOff, names = [], now = new Date().toISOString()) {
  const level = where.level ?? defaultLevel(where)
  const { next, entry } = entryForWrite(cfg, where, level)
  if (allOff) {
    entry.allOff = true
    entry.allowed = []
    entry.disabled = asNameList(names)
  } else {
    delete entry.allOff
    delete entry.allowed
    entry.disabled = []
  }
  delete entry.auto
  entry.updatedAt = now
  return normalizeConfig(next)
}

/**
 * Build the whole state payload the panel renders.
 * @param {object} cfg - normalized config.
 * @param {object} input - live catalog and scope selectors.
 * @param {{ level: string, workspaceId?: string, sessionId?: string, workspaceTitle?: string, workspacePath?: string }} input.where
 * @param {object[]} input.skills - skills currently visible (shadows already removed).
 * @param {string} [input.version] - plugin version.
 * @returns {object} JSON-safe state.
 */
export function buildState(cfg, { where = {}, skills = [], version = '' } = {}) {
  const scope = resolveScope(cfg, where)
  const stub = resolveScope(cfg, where).stub
  const managed = []
  for (const skill of skills) {
    if (asString(skill.source) === 'bundled') continue
    const managedName = asString(skill.name)
    if (managedName !== '') managed.push(managedName)
  }
  const hidden = new Set(scope.allOff ? hiddenNames(cfg, where, managed) : scope.disabled)
  const bundled = []
  const visible = []
  for (const skill of skills) {
    if (asString(skill.source) === 'bundled') {
      bundled.push(asString(skill.name))
      continue
    }
    const name = asString(skill.name)
    if (name === '' || hidden.has(name)) continue
    visible.push({
      name,
      description: asString(skill.description),
      source: asString(skill.source),
      path: asString(skill.path),
      modelInvocable: skill.invocation?.modelInvocable !== false,
      userInvocable: skill.invocation?.userInvocable !== false,
    })
  }
  visible.sort((a, b) => a.name.localeCompare(b.name))
  const disabled = []
  for (const name of hidden) {
    const meta = scope.known[name]
    disabled.push({
      name,
      description: meta === undefined ? '' : meta.description,
      source: meta === undefined ? '' : meta.source,
      path: meta === undefined ? '' : meta.path,
      known: meta !== undefined,
    })
  }
  bundled.sort((a, b) => a.localeCompare(b))
  return {
    version,
    level: scope.level,
    stub,
    allOff: scope.allOff === true,
    autoJudge: cfg.global.autoJudge !== false,
    autoJudgeScope: cfg.global.autoJudgeScope === 'workspace' ? 'workspace' : 'session',
    auto: autoStateOf(cfg, asString(where.sessionId)),
    workspaceAuto: workspaceAutoState(cfg, asString(where.workspaceId)),
    bundledSkills: bundled,
    inheritedFrom: scope.inheritedFrom,
    workspaceId: asString(where.workspaceId),
    workspaceTitle: asString(where.workspaceTitle),
    workspacePath: asString(where.workspacePath),
    hasWorkspaceEntry: asString(where.workspaceId) !== '' && cfg.workspaces[asString(where.workspaceId)] !== undefined,
    hasSessionEntry: asString(where.sessionId) !== '' && sessionEntryOf(cfg, asString(where.sessionId)) !== undefined,
    globalDisabled: cfg.global.disabled.length,
    skills: visible,
    disabled,
  }
}
