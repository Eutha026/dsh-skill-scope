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
export const SHADOW_DESCRIPTION = '该技能在当前作用域已被用户隐藏，不要调用。'

/** Schema version written into the config file. */
export const CONFIG_VERSION = 1

/** @returns {object} A fresh empty configuration. */
export function emptyConfig() {
  return {
    version: CONFIG_VERSION,
    global: { disabled: [], known: {} },
    workspaces: {},
    sessions: {},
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
  for (const [id, entry] of Object.entries(raw.workspaces ?? {})) {
    if (id === '' || entry === null || typeof entry !== 'object') continue
    base.workspaces[id] = {
      title: asString(entry.title),
      path: asString(entry.path),
      disabled: asNameList(entry.disabled),
      known: asKnown(entry.known),
      updatedAt: asString(entry.updatedAt),
    }
  }
  for (const [id, entry] of Object.entries(raw.sessions ?? {})) {
    if (id === '' || entry === null || typeof entry !== 'object') continue
    base.sessions[id] = {
      workspaceId: asString(entry.workspaceId),
      disabled: asNameList(entry.disabled),
      known: asKnown(entry.known),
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
export function resolveScope(cfg, where = {}) {
  const sessionId = asString(where.sessionId)
  const workspaceId = asString(where.workspaceId)
  const session = sessionId === '' ? undefined : cfg.sessions[sessionId]
  if (session !== undefined) {
    return { level: 'session', inheritedFrom: null, disabled: session.disabled.slice(), known: session.known, entry: session }
  }
  const workspace = workspaceId === '' ? undefined : cfg.workspaces[workspaceId]
  if (workspace !== undefined) {
    return {
      level: 'workspace',
      inheritedFrom: null,
      disabled: workspace.disabled.slice(),
      known: workspace.known,
      entry: workspace,
    }
  }
  return {
    level: 'global',
    inheritedFrom: workspaceId === '' ? null : 'global',
    disabled: cfg.global.disabled.slice(),
    known: cfg.global.known,
    entry: undefined,
  }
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
  const sessionId = asString(where.sessionId)
  const workspaceId = asString(where.workspaceId)
  if (level === 'session') {
    const existing = next.sessions[sessionId]
    const seed = existing !== undefined
      ? existing
      : { disabled: resolveScope(cfg, { workspaceId }).disabled.slice(), known: { ...resolveScope(cfg, { workspaceId }).known } }
    next.sessions[sessionId] = { workspaceId, disabled: seed.disabled.slice(), known: { ...seed.known }, updatedAt: '' }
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
  if (disabled) {
    set.add(name)
    entry.known = { ...entry.known, [name]: {
      description: asString(meta.description),
      source: asString(meta.source),
      path: asString(meta.path),
    } }
  } else {
    set.delete(name)
    if (entry.known !== undefined) {
      const { [name]: _dropped, ...rest } = entry.known
      entry.known = rest
    }
  }
  entry.disabled = Array.from(set).sort((a, b) => a.localeCompare(b))
  entry.updatedAt = now
  return normalizeConfig(next)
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
export function shadowCandidates(cfg, where = {}) {
  const scope = resolveScope(cfg, where)
  return scope.disabled.map(name => ({
    name,
    description: SHADOW_DESCRIPTION,
    invocation: { modelInvocable: false, userInvocable: false },
    source: 'runtime',
    provider: PROVIDER,
    rank: RANK,
    locator: { name, hidden: true },
    metadata: { hiddenBy: PROVIDER, level: scope.level },
  }))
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
  const hidden = new Set(scope.disabled)
  const visible = []
  for (const skill of skills) {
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
  for (const name of scope.disabled) {
    const meta = scope.known[name]
    disabled.push({
      name,
      description: meta === undefined ? '' : meta.description,
      source: meta === undefined ? '' : meta.source,
      path: meta === undefined ? '' : meta.path,
      known: meta !== undefined,
    })
  }
  return {
    version,
    level: scope.level,
    inheritedFrom: scope.inheritedFrom,
    workspaceId: asString(where.workspaceId),
    workspaceTitle: asString(where.workspaceTitle),
    workspacePath: asString(where.workspacePath),
    hasWorkspaceEntry: asString(where.workspaceId) !== '' && cfg.workspaces[asString(where.workspaceId)] !== undefined,
    hasSessionEntry: asString(where.sessionId) !== '' && cfg.sessions[asString(where.sessionId)] !== undefined,
    globalDisabled: cfg.global.disabled.length,
    skills: visible,
    disabled,
  }
}
