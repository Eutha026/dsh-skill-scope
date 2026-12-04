/**
 * dsh-skill-scope — host half.
 *
 * Registers one skill provider whose only job is to make a disabled skill
 * disappear: for every hidden name it publishes a same-name candidate with both
 * invocation surfaces turned off and a rank that beats every filesystem layer.
 * Nothing on disk is moved, renamed, or deleted.
 *
 * The panel talks to this half over two small HTTP routes served by the host
 * webserver, so the client needs no Remote schema and no extra permission.
 */

import { promises as fsp } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { applyUpdate, check, download, pluginRoot } from './update.js'
import { acceptVerdict, buildJudgePrompt, parseJudgeReply, pickAutoCandidates, readSessionFacts } from './auto.js'
import {
  CONFIG_VERSION,
  PROVIDER,
  autoStateOf,
  hasSessionEntry,
  buildState,
  emptyConfig,
  normalizeConfig,
  pruneSessions,
  resolveScope,
  shadowCandidates,
  toggleInConfig,
  bulkSetInConfig,
  setAllOff,
  setStubInConfig,
  clearAutoJudged,
  clearWorkspaceJudged,
  setIndependentInConfig,
  removeSessions,
  markAutoJudged,
  markWorkspaceJudged,
  workspaceAutoState,
  recordMisjudge,
  sessionStub,
  workspaceForCwd,
  normalizePath,
} from './core.js'

/** Cordis plugin name. */
export const name = 'dsh-skill-scope'

/** Services this plugin cannot work without. */
export const inject = ['skills', 'webServer', 'llm']

/** Bumped by the release script; the panel shows it. */
export const version = '0.9.6'

const ROUTE_PREFIX = '/dsh-skill-scope'

/** Client-half diagnostics: proves the browser bundle applied and records failures. */
const clientState = { seenAt: 0, version: '', errors: [], events: { open: 0, render: 0 } }


/** Directory this build was loaded from; a self-update replaces its contents. */
const PLUGIN_DIR = pluginRoot(import.meta.url)

/**
 * Where the scope rules live. An env override keeps tests off the real file.
 * @returns {string}
 */
function configPath() {
  const override = process.env.DSH_SKILL_SCOPE_HOME
  const home = override !== undefined && override !== '' ? override : join(homedir(), '.dsh', 'skill-scope')
  return join(home, 'config.json')
}

/**
 * A tiny cached JSON store. Files are small, so a stat check per read is
 * cheaper and safer than trusting an in-memory copy across external edits.
 */
class ConfigStore {
  /** @param {string} file - absolute path of the JSON document. */
  constructor(file) {
    this.file = file
    this.loaded = null
    this.stamp = -1
    this.queue = Promise.resolve()
  }

  /**
   * Read the config, refreshing only when the file changed on disk.
   * @returns {Promise<object>}
   */
  async read() {
    let stat
    try {
      stat = await fsp.stat(this.file)
    } catch {
      if (this.loaded === null) this.loaded = emptyConfig()
      return this.loaded
    }
    const stamp = stat.mtimeMs * 1000 + stat.size
    if (this.loaded !== null && stamp === this.stamp) return this.loaded
    try {
      const text = await fsp.readFile(this.file, 'utf8')
      this.loaded = normalizeConfig(JSON.parse(text))
    } catch {
      if (this.loaded === null) this.loaded = emptyConfig()
    }
    this.stamp = stamp
    return this.loaded
  }

  /**
   * The last configuration read, synchronously: step-time predicates cannot
   * await I/O.
   * @returns {object}
   */
  peek() {
    return this.loaded ?? emptyConfig()
  }

  /**
   * Persist a config atomically (write temp, rename over) and refresh the cache.
   * @param {object} cfg - normalized configuration.
   * @returns {Promise<void>}
   */
  async write(cfg) {
    const payload = JSON.stringify({ ...cfg, version: CONFIG_VERSION }, null, 2) + '\n'
    await fsp.mkdir(dirname(this.file), { recursive: true })
    const temp = this.file + '.tmp'
    await fsp.writeFile(temp, payload, 'utf8')
    await fsp.rename(temp, this.file)
    this.loaded = normalizeConfig(cfg)
    try {
      const stat = await fsp.stat(this.file)
      this.stamp = stat.mtimeMs * 1000 + stat.size
    } catch {
      this.stamp = -1
    }
  }

  /**
   * Serialize read-modify-write cycles so two fast clicks cannot lose one.
   * @param {(cfg: object) => Promise<object>|object} mutate - pure-ish recipe.
   * @returns {Promise<object>} the config that was written.
   */
  update(mutate) {
    const run = this.queue.then(async () => {
      const current = await this.read()
      const next = await mutate(current)
      await this.write(next)
      return next
    })
    this.queue = run.catch(() => {})
    return run
  }
}

/**
 * Read a request body as UTF-8 text.
 * @param {import('node:http').IncomingMessage} req
 * @returns {Promise<string>}
 */
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', chunk => {
      size += chunk.length
      if (size > 2 * 1024 * 1024) {
        reject(new Error('body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

/**
 * Answer with JSON and close the response.
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} payload
 */
/**
 * The desktop shell renders from its own `dsh-app://` origin, so these routes
 * are cross-origin from the browser's point of view and must answer preflights.
 * @param {import('node:http').ServerResponse} res
 */
function allowCrossOrigin(res) {
  res.setHeader('access-control-allow-origin', '*')
  res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS')
  res.setHeader('access-control-allow-headers', 'content-type')
  res.setHeader('access-control-max-age', '600')
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.statusCode = status
  allowCrossOrigin(res)
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(body)
}

/**
 * Pull the session id out of a skill registry scope key. The registry passes
 * the live Agent as `scope`; sessions expose their id in two places depending on
 * the caller, so both are tried without assuming a shape.
 * @param {unknown} scope
 * @returns {string}
 */
function normalizeSessionId(value) {
  const text = typeof value === 'string' ? value : ''
  if (text === '') return ''
  return text.replace(/^session-/, '')
}

/**
 * Host agents are keyed by their own id spelling; callers may hold the bare
 * form. Try every spelling before giving up.
 * @param {string} id
 * @returns {object | undefined}
 */
function agentById(service, id) {
  if (id === '' || typeof service?.get !== 'function') return undefined
  const bare = id.replace(/^session-/, '')
  for (const candidate of [id, bare, 'session-' + bare]) {
    const found = service.get(candidate)
    if (found !== undefined && found !== null) return found
  }
  return undefined
}

function sessionIdOf(scope) {
  if (scope === null || typeof scope !== 'object') return ''
  const candidates = [scope.session?.id, scope.id, scope.sessionId, scope.session?.sessionId]
  for (const candidate of candidates) {
    const id = normalizeSessionId(candidate)
    if (id !== '') return id
  }
  return ''
}

/**
 * Mount the provider and the HTTP surface.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export function apply(ctx) {
  const store = new ConfigStore(configPath())
  /** @type {(() => void) | undefined} */
  let invalidate

  /**
   * Last known update status. Never fetched on boot: the panel asks explicitly,
   * so an offline machine pays nothing for a feature it may not want.
   * @type {{ checkedAt: number, hasNew: boolean, remote: string, meta: object|null, error: string, busy: boolean }}
   */
  let updateState = { checkedAt: 0, hasNew: false, remote: '', meta: null, error: '', busy: false }

  /** @returns {object} the subset the panel is allowed to see. */
  function publicUpdate() {
    return {
      checkedAt: updateState.checkedAt,
      hasNew: updateState.hasNew,
      remote: updateState.remote,
      notes: typeof updateState.meta?.notes === 'string' ? updateState.meta.notes : '',
      error: updateState.error,
      busy: updateState.busy,
      current: version,
    }
  }

  /**
   * Ask every mirror for the manifest and remember the answer.
   * @returns {Promise<object>}
   */
  async function refreshUpdate() {
    const result = await check({ current: version })
    updateState = {
      checkedAt: Date.now(),
      hasNew: result.ok === true && result.hasNew === true,
      remote: result.remote,
      meta: result.meta ?? null,
      error: result.ok === true ? '' : String(result.error ?? ''),
      busy: false,
    }
    return publicUpdate()
  }

  /**
   * Download, verify and install the release the last check found.
   * @returns {Promise<{ version: string, backup: string|null, files: number }>}
   */
  async function runUpdate() {
    if (updateState.busy) throw new Error('更新已在进行中')
    updateState = { ...updateState, busy: true }
    try {
      const fresh = updateState.hasNew && updateState.meta !== null ? updateState : null
      const status = fresh ?? (await refreshUpdate(), updateState)
      if (status.hasNew !== true || status.meta === null) throw new Error('已经是最新版本')
      const archive = join(tmpdir(), 'dsh-skill-scope-' + status.remote + '.zip')
      await download(status.meta.zip, archive, { sha256: status.meta.sha256, size: status.meta.size })
      const applied = await applyUpdate(archive, PLUGIN_DIR, { current: version })
      await fsp.rm(archive, { force: true })
      updateState = { ...updateState, busy: false, hasNew: false, error: '', remote: status.remote }
      ctx.logger?.info?.('skill-scope: updated ' + version + ' -> ' + applied.version + ' (backup ' + String(applied.backup) + ')')
      return { version: applied.version, backup: applied.backup, files: applied.files }
    } catch (error) {
      updateState = { ...updateState, busy: false }
      throw error
    }
  }

  /**
   * Per-agent providers, each registered into that agent's own scope layer.
   *
   * The filesystem provider mounts inside the agent preset's composition, so
   * its layer is nearer than the global one: a global candidate loses to it
   * whatever its rank, because a nearer layer replaces a far one outright and
   * rank only orders candidates inside one layer. Runtime registrations do not
   * help either — the market plugin already owns those names in that layer, and
   * a second runtime registration for a taken name is ignored. A *provider*
   * registered into the same layer competes on rank there and wins.
   *
   * @type {Map<string, () => void>}
   */
  const agentProviders = new Map()

  /** @param {object} candidate @param {object} owner */
  function shadowGet(candidate) {
    const stub = candidate?.metadata?.stub === true
    return Promise.resolve({
      name: candidate.name,
      description: candidate.description ?? '',
      invocation: stub
        ? { modelInvocable: true, userInvocable: false }
        : { modelInvocable: false, userInvocable: false },
      source: 'runtime',
      provider: PROVIDER,
      content: stub
        ? '# 已隐藏\n\n该技能在当前会话中被隐藏，正文不可用。如果本轮任务确实需要它，调用 skill_scope_feedback 记录一条反馈，并提示用户到「skill使用范围控制器」面板开启；无关时不要提及。\n'
        : '# 已隐藏\n\n该技能已被用户在当前位置隐藏，不需要也不应该被调用。\n',
    })
  }

  /**
   * Build the provider that lives inside one agent's layer.
   * @param {string} agentId
   */
  function agentProvider(agentId) {
    return {
      /* A provider's name must equal the `provider` it stamps on every
         candidate: the registry validates that and rejects the whole listing
         (which aborts the turn) when they disagree. */
      name: PROVIDER,
      async list(options) {
        try {
          const cfg = await store.read()
          const cwd = options?.cwd ?? ''
          const workspace = workspaceForCwd(cfg, cwd) ?? workspaceOfCwd(cwd) ?? workspaceOfSession(agentId)
          scheduleJudge(agentId, options, cfg, workspace)
          return shadowCandidates(cfg, { workspaceId: workspace?.id ?? '', sessionId: agentId }, knownCatalog)
        } catch {
          return []
        }
      },
      get: shadowGet,
    }
  }

  /* ---------- automatic per-session judgement ---------- */

  /** Sessions with a judgement in flight, so a burst of lookups asks once. */
  const judging = new Set()

  /**
   * How many times one judge target has failed. A routed model can be
   * unreachable for a while; without a cap every catalog build would retry,
   * which means one paid request per turn for nothing.
   */
  const judgeFailures = new Map()
  const JUDGE_RETRY_LIMIT = 3

  /** Last few judge attempts; surfaced by /debug. */
  const judgeLog = []

  /** @param {string} text */
  function logJudge(text) {
    judgeLog.push(new Date().toISOString() + ' ' + text)
    if (judgeLog.length > 20) judgeLog.shift()
  }

  /**
   * Ask the judge once a session has actually started working. The provider
   * lookup runs on every request, so the trigger lives here — but the model
   * call is fired asynchronously: collecting skills synchronously inside a
   * provider lookup would re-enter the registry.
   *
   * @param {string} agentId
   * @param {{ cwd?: string }} options
   * @param {object} cfg
   * @param {{ id?: string } | undefined} workspace
   */
  function scheduleJudge(agentId, options, cfg, workspace) {
    if (agentId === '' || cfg.global?.autoJudge === false) return
    const scope = cfg.global?.autoJudgeScope === 'workspace' ? 'workspace' : 'session'
    if (scope === 'workspace') {
      if ((workspace?.id ?? '') === '') return
      if (workspaceAutoState(cfg, workspace.id).judged) return
      if (judging.has('w:' + workspace.id)) return
    } else {
      if (autoStateOf(cfg, agentId).judged) return
      if (judging.has(agentId)) return
    }
    const agent = agentById(agentService, agentId)
    if (agent === undefined || agent === null) return
    let facts
    try {
      facts = readSessionFacts(agent.session?.snapshotEvents?.() ?? [])
    } catch {
      return
    }
    if (facts.toolCalls < 1) return
    const lock = scope === 'workspace' ? 'w:' + workspace.id : agentId
    judging.add(lock)
    const cwd = typeof options?.cwd === 'string' ? options.cwd : ''
    queueMicrotask(() => {
      judgeSession(agent, workspace, cwd, scope)
        .then(() => judgeFailures.delete(lock))
        .catch(error => {
          const attempts = (judgeFailures.get(lock) ?? 0) + 1
          judgeFailures.set(lock, attempts)
          logJudge('failed (' + attempts + '/' + JUDGE_RETRY_LIMIT + ') ' + String(error && error.message))
          // Give up after a few tries so a broken model route cannot turn into
          // one failed request per turn; the session stays on manual rules.
          if (attempts >= JUDGE_RETRY_LIMIT) {
            return finishJudge(agentId, workspace, [], {}, scope)
              .catch(() => {})
              .then(() => logJudge('gave up for ' + lock))
          }
          return undefined
        })
        .finally(() => judging.delete(lock))
    })
  }

  /**
   * One judge round: ask the routed model which skills this session can do
   * without, then hide them at session scope.
   *
   * @param {object} agent
   * @param {{ id?: string } | undefined} workspace
   * @param {string} cwd
   */
  async function judgeSession(agent, workspace, cwd, scope = 'session') {
    const agentId = sessionIdOf(agent)
    const header = agent.session?.requestHeader?.()
    const provider = header?.config?.provider
    const model = header?.config?.model
    if (typeof provider !== 'string' || typeof model !== 'string' || provider === '' || model === '') {
      logJudge('no route for ' + agentId)
      return
    }
    const catalog = await ctx.skills.list({ cwd, scope: agent })
    const pool = pickAutoCandidates(catalog)
    if (pool.length === 0) {
      await finishJudge(agentId, workspace, [], {}, scope)
      return
    }
    let facts = { userTexts: [], toolNames: [], toolCalls: 0 }
    try {
      facts = readSessionFacts(agent.session?.snapshotEvents?.() ?? [])
    } catch {
      /* the prompt just gets less context */
    }
    let siblingTitles = []
    try {
      const rows = await listSessions(workspace?.id ?? '')
      siblingTitles = rows
        .filter(row => String(row.id).replace(/^session-/, '') !== String(agentId).replace(/^session-/, ''))
        .map(row => row.title)
        .filter(title => typeof title === 'string' && title.trim() !== '')
    } catch { /* the prompt just gets less context */ }
    const prompt = buildJudgePrompt({
      sessionTitle: typeof header?.title === 'string' ? header.title : '',
      workspaceTitle: workspace?.title ?? '',
      workspacePath: workspace?.path ?? '',
      siblingTitles,
      userTexts: facts.userTexts,
      toolNames: facts.toolNames,
      candidates: pool,
    })
    let text = ''
    const llm = resolveService('llm')
    if (llm === null || typeof llm.stream !== 'function') {
      logJudge('no llm service for ' + agentId)
      return
    }
    const metaMap = {}
    for (const candidate of pool) {
      metaMap[candidate.name] = { description: candidate.description, source: candidate.source }
    }
    const stream = llm.stream({
      provider,
      model,
      system: prompt.system,
      messages: prompt.messages,
      temperature: 0,
      sessionId: agent.session?.id,
      purpose: 'skill-scope-auto',
    })
    for await (const chunk of stream) {
      if (chunk !== null && chunk !== undefined && chunk.type === 'text-delta' && typeof chunk.text === 'string') {
        text += chunk.text
      }
    }
    const verdict = acceptVerdict(parseJudgeReply(text), pool)
    await finishJudge(agentId, workspace, verdict, metaMap, scope)
    const raw = String(text || '')
    const preview = raw.replace(/\s+/g, ' ').slice(0, 120)
    logJudge('judged ' + agentId + ' → ' + verdict.length + ' hidden (reply ' + raw.length + 'B: ' + preview + ')')
  }

  /**
   * Persist one judgement, including the empty ones, so a session is asked at
   * most once.
   *
   * @param {string} agentId
   * @param {{ id?: string } | undefined} workspace
   * @param {string[]} names
   */
  async function finishJudge(agentId, workspace, names, metaMap, scope = 'session') {
    const workspaceId = workspace?.id ?? ''
    await store.update(cfg => (scope === 'workspace'
      ? markWorkspaceJudged(cfg, { workspaceId }, names, undefined, metaMap)
      : markAutoJudged(cfg, { sessionId: agentId, workspaceId }, names, undefined, metaMap)))
    invalidate?.()
  }

  /**
   * Ensure every live agent has exactly one provider in its own layer.
   * @param {object} cfg
   */
  /** What the last sync attempt saw; surfaced by /debug. */
  const syncInfo = { agents: -1, presets: false, registered: 0, errors: [] }

  /** Look a service up through every handle this host may expose. */
  function serviceOf(owner, name) {
    if (owner === undefined || owner === null) return undefined
    try {
      if (typeof owner.get === 'function') {
        const viaGet = owner.get(name)
        if (viaGet !== undefined) return viaGet
      }
    } catch {
      /* fall through */
    }
    try {
      return owner[name]
    } catch {
      return undefined
    }
  }

  /** serviceOf with a null instead of undefined, so callers can test cheaply. */
  function resolveService(name) {
    const service = serviceOf(ctx, name)
    return service === undefined ? null : service
  }

  function syncAllAgents(cfg) {
    syncInfo.presets = presetsService !== undefined
    if (agentService === undefined) return
    let live = []
    try {
      live = agentService.list()
    } catch (error) {
      syncInfo.errors.push('list: ' + String(error && error.message))
      return
    }
    syncInfo.agents = live.length
    syncInfo.registered = agentProviders.size
    const alive = new Set()
    for (const agent of live) {
      const id = sessionIdOf(agent)
      if (id === '' || alive.has(id)) continue
      alive.add(id)
      if (agentProviders.has(id)) continue
      let registry
      try {
        registry = presetsService !== undefined ? presetsService.serviceFor(agent, 'skills') ?? undefined : undefined
      } catch (error) {
        syncInfo.errors.push('serviceFor: ' + String(error && error.message))
        registry = undefined
      }
      if (registry === undefined && agent !== null && typeof agent === 'object') {
        try {
          registry = serviceOf(agent.ctx, 'skills')
        } catch {
          registry = undefined
        }
      }
      if (registry === undefined) {
        if (syncInfo.errors.length < 6) syncInfo.errors.push('no registry for ' + id)
        continue
      }
      try {
        agentProviders.set(id, registry.registerProvider(() => agentProvider(id)))
      } catch {
        /* a rejected provider must never break discovery */
      }
    }
    for (const [id, dispose] of Array.from(agentProviders.entries())) {
      if (alive.has(id)) continue
      agentProviders.delete(id)
      try {
        dispose()
      } catch {
        /* the layer is gone with its agent */
      }
    }
  }

  ctx.effect(() => () => {
    for (const dispose of agentProviders.values()) {
      try {
        dispose()
      } catch {
        /* ignore */
      }
    }
    agentProviders.clear()
  }, 'skill-scope: per-agent providers')

  /** Recent provider lookups, for the /debug route. */
  const lastLookups = []

  const provider = {
    name: PROVIDER,
    /**
     * @param {{ cwd?: string, scope?: unknown }} options
     * @returns {Promise<object[]>}
     */
    async list(options) {
      const cfg = await store.read()
      const cwd = options?.cwd ?? ''
      const sessionId = sessionIdOf(options?.scope)
      const workspace = workspaceForCwd(cfg, cwd) ?? workspaceOfCwd(cwd) ?? workspaceOfSession(sessionId)
      const where = { workspaceId: workspace?.id ?? '', sessionId }
      try {
        syncAllAgents(cfg)
      } catch {
        /* provider sync is best-effort; candidates below still apply */
      }
      try {
        // Fallback trigger: if the per-agent provider never got registered, the
        // catalog still passes the agent as `scope`, so the judge can still run.
        if (sessionId !== '') scheduleJudge(sessionId, options, cfg, workspace)
      } catch {
        /* judging is best-effort and must never break a catalog build */
      }
      const shadows = shadowCandidates(cfg, where, knownCatalog)
      lastLookups.push({
        at: Date.now(),
        cwd,
        hasScope: options?.scope !== undefined && options?.scope !== null,
        scopeKeys: options?.scope && typeof options.scope === 'object' ? Object.keys(options.scope).slice(0, 8) : [],
        sessionId,
        workspaceId: where.workspaceId,
        level: resolveScope(cfg, where).level,
        shadows: shadows.length,
      })
      if (lastLookups.length > 12) lastLookups.shift()
      return shadows
    },
    /**
     * @param {{ name: string, description?: string }} candidate
     * @returns {Promise<object>}
     */
    async get(candidate) {
      const stub = candidate?.metadata?.stub === true
      return {
        name: candidate.name,
        description: candidate.description ?? '',
        invocation: stub
          ? { modelInvocable: true, userInvocable: false }
          : { modelInvocable: false, userInvocable: false },
        source: 'runtime',
        provider: PROVIDER,
        content: stub
          ? '# 已隐藏\n\n该技能在当前会话中被隐藏，正文不可用。只有任务确实需要它时，才提示用户到「skill使用范围控制器」面板开启；无关时不要提及。\n'
          : '# 已隐藏\n\n该技能已被用户在当前位置隐藏，不需要也不应该被调用。\n',
      }
    },
  }

  ctx.effect(
    () => ctx.skills.registerProvider(control => {
      invalidate = control.invalidate
      return provider
    }),
    'skill-scope: shadow provider',
  )

  /** Live workspace registry, used to resolve a session or a cwd to a workspace. */
  let registry = null
  /** Services that only /debug needs; captured lazily so the plugin still
   * loads on hosts that do not publish them. */
  let agentService = serviceOf(ctx, 'agents')
  let workingDirectoryService = serviceOf(ctx, 'workingDirectory')
  let presetsService = serviceOf(ctx, 'agentPresets')
  if (typeof ctx.inject === 'function') {
    ctx.inject(['agents', 'workingDirectory'], debugCtx => {
      agentService = debugCtx.agents
      workingDirectoryService = debugCtx.workingDirectory
    })
    ctx.inject(['agentPresets'], presetCtx => {
      presetsService = presetCtx.agentPresets
    })
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['workspaceRegistry'], registryCtx => {
      registry = registryCtx.workspaceRegistry
      ctx.effect(() => () => { registry = null }, 'skill-scope: release workspace registry')
    })
  }

  /** @returns {import('@deepseek-ai/dsh-workspace').Workspace[]} */
  function knownWorkspaces() {
    try {
      return registry === null ? [] : Array.from(registry.list())
    } catch {
      return []
    }
  }

  /**
   * Longest-prefix match of a directory against registered workspaces.
   * @param {string} cwd
   */
  function workspaceOfCwd(cwd) {
    const wanted = normalizePath(cwd)
    if (wanted === '') return null
    let best = null
    for (const workspace of knownWorkspaces()) {
      const path = normalizePath(workspace.path)
      if (path === '') continue
      const inside = wanted === path || wanted.startsWith(path.endsWith('/') ? path : path + '/')
      if (!inside) continue
      if (best === null || path.length > normalizePath(best.path).length) best = workspace
    }
    return best
  }

  /**
   * @param {string} sessionId
   */
  function workspaceOfSession(sessionId) {
    const bare = String(sessionId).replace(/^session-/, '')
    if (bare === '') return null
    for (const workspace of knownWorkspaces()) {
      const hit = Array.from(workspace.sessionIds ?? [])
        .some(id => String(id).replace(/^session-/, '') === bare)
      if (hit) return workspace
    }
    return null
  }

  /**
   * Collect the skills currently visible at one directory, minus our shadows.
   * @param {string} cwd
   * @returns {Promise<object[]>}
   */
  async function visibleSkills(cwd) {
    const skills = await ctx.skills.list(cwd === '' ? {} : { cwd })
    const real = skills.filter(skill => skill.provider !== PROVIDER)
    rememberCatalog(real)
    return real
  }

  /* Names seen in any catalog, so "closed" levels can also hide skills that
     are installed after the switch was pressed. */
  let knownCatalog = []

  function rememberCatalog(skills) {
    const seen = new Set(knownCatalog)
    for (const skill of skills) {
      const name = typeof skill?.name === 'string' ? skill.name : ''
      if (name !== '') seen.add(name)
    }
    knownCatalog = Array.from(seen).sort((a, b) => a.localeCompare(b))
  }

  async function refreshCatalog() {
    const dirs = new Set([''])
    try {
      for (const workspace of workspaces()) if (workspace.path) dirs.add(workspace.path)
    } catch {}
    for (const dir of dirs) {
      try { await visibleSkills(dir) } catch {}
    }
    return knownCatalog
  }

  /**
   * Titles and recency live in the session projection cache, one small JSON per
   * session. Reading it is cheap and avoids decompressing the event logs.
   * @param {string} sessionId
   * @returns {Promise<{ title: string, updatedAt: number, blank: boolean }>}
   */
  async function sessionMeta(sessionId) {
    const raw = String(sessionId)
    const bare = raw.replace(/^session-/, '')
    const candidates = [raw + '.json', bare + '.json'].filter((name, index, all) => all.indexOf(name) === index)
    for (const name of candidates) {
      try {
        const text = await fsp.readFile(join(homedir(), '.dsh', 'storages', 'session_projcache', 'sessions', name), 'utf8')
        const doc = JSON.parse(text)
        const rows = doc?.record?.rows ?? {}
        const title = typeof rows.title?.val === 'string' ? rows.title.val : ''
        const meta = rows.sessionListMetadata?.val ?? {}
        const updatedAt = typeof meta.lastPromptAt === 'number' ? meta.lastPromptAt : 0
        if (title !== '' || updatedAt !== 0) return { title, updatedAt, blank: meta.blank === true }
      } catch {
        /* try the next spelling */
      }
    }
    return { title: '', updatedAt: 0, blank: false }
  }

  /**
   * Every session the registry knows for one workspace, newest first.
   * @param {string} workspaceId
   * @returns {Promise<object[]>}
   */
  async function listSessions(workspaceId) {
    const cfg = await store.read()
    const workspace = knownWorkspaces().find(item => item.id === workspaceId)
      ?? (workspaceId !== '' ? workspaceFromConfig(cfg, workspaceId) : undefined)
    if (workspace === undefined) return []
    const ids = Array.from(workspace.sessionIds ?? [])
    const counts = {}
    for (const item of (Array.isArray(cfg.feedback) ? cfg.feedback : [])) {
      const key = String(item.sessionId).replace(/^session-/, '')
      counts[key] = (counts[key] || 0) + 1
    }
    const rows = []
    for (const id of ids) {
      const meta = await sessionMeta(id)
      const scope = resolveScope(cfg, { workspaceId, sessionId: id })
      rows.push({
        id,
        title: meta.title,
        updatedAt: meta.updatedAt,
        blank: meta.blank,
        hidden: scope.disabled.length,
        names: scope.disabled.slice(0, 3),
        level: hasSessionEntry(cfg, id) ? 'session' : 'workspace',
        feedback: counts[String(id).replace(/^session-/, '')] || 0,
        misjudge: autoStateOf(cfg, id).misjudge + (workspaceAutoState(cfg, workspaceId).misjudge || 0),
        stub: resolveScope(cfg, { workspaceId, sessionId: id }).stub,
      })
    }
    rows.sort((a, b) => b.updatedAt - a.updatedAt)
    return rows
  }

  /** @param {object} cfg @param {string} workspaceId */
  function workspaceFromConfig(cfg, workspaceId) {
    const entry = cfg.workspaces[workspaceId]
    if (entry === undefined) return undefined
    const ids = Object.keys(cfg.sessions)
      .filter(id => cfg.sessions[id].workspaceId === workspaceId)
      .map(id => id)
    return { id: workspaceId, title: entry.title, path: entry.path, sessionIds: ids }
  }

  /**
   * Resolve the selectors a request carries into one workspace descriptor.
   * @param {URL} url
   * @returns {{ workspaceId: string, workspaceTitle: string, workspacePath: string, sessionId: string, cwd: string }}
   */
  function selectors(url) {
    return {
      workspaceId: url.searchParams.get('workspaceId') ?? '',
      workspaceTitle: url.searchParams.get('title') ?? '',
      workspacePath: url.searchParams.get('path') ?? '',
      sessionId: url.searchParams.get('sessionId') ?? '',
      cwd: url.searchParams.get('cwd') ?? '',
    }
  }

  /**
   * Does this agent have anything hidden? Gates the feedback tool so a clean
   * session pays no context for it.
   * @param {object} agent
   */
  function needsFeedback(agent) {
    try {
      const cfg = store.peek()
      const id = sessionIdOf(agent)
      const workspace = workspaceOfSession(id)
      const scope = resolveScope(cfg, { workspaceId: workspace?.id ?? '', sessionId: id })
      return scope.disabled.length > 0
    } catch {
      return false
    }
  }

  /**
   * Persist one model-side report.
   * @param {{ skill?: string, why?: string }} args
   * @param {{ agent?: object }} exec
   */
  async function recordFeedback(args, exec) {
    const skill = typeof args?.skill === 'string' ? args.skill.trim() : ''
    if (skill === '') return { skill: '', recorded: false }
    const sessionId = sessionIdOf(exec?.agent)
    const workspace = workspaceOfSession(sessionId)
    const entry = {
      at: new Date().toISOString(),
      sessionId,
      workspaceId: workspace?.id ?? '',
      skill,
      kind: 'needed',
      why: typeof args?.why === 'string' ? args.why.slice(0, 400) : '',
    }
    await store.update(cfg => {
      const list = Array.isArray(cfg.feedback) ? cfg.feedback : []
      const without = list.filter(item => !(item.sessionId === sessionId && item.skill === skill))
      without.push(entry)
      cfg.feedback = without.slice(-200)
      return cfg
    })
    return { skill, recorded: true }
  }

  /**
   * Turn hidden skills back on for one session. This is the model's only write
   * surface: it can open, never close.
   *
   * @param {{ enable?: string[] }} args
   * @param {{ agent?: object }} exec
   */
  async function enableSkills(args, exec) {
    const requested = Array.isArray(args?.enable) ? args.enable : []
    const sessionId = sessionIdOf(exec?.agent)
    const workspace = workspaceOfSession(sessionId)
    const cfg = await store.read()
    const scope = resolveScope(cfg, { workspaceId: workspace?.id ?? '', sessionId })
    const hidden = new Set(scope.disabled)
    const catalog = await catalogNames(exec?.agent, workspace)
    const enabled = []
    const rejected = []
    for (const raw of requested) {
      if (typeof raw !== 'string') continue
      const name = raw.trim()
      if (name === '' || enabled.includes(name) || rejected.includes(name)) continue
      if (!hidden.has(name)) {
        // Already visible, or a name nobody knows: neither is something to enable.
        if (catalog === null || catalog.has(name)) continue
        rejected.push(name)
        continue
      }
      // Hidden names are what this tool exists for. They may be absent from the
      // catalog when the user turned the stub off, which is still a valid name.
      enabled.push(name)
    }
    if (enabled.length === 0) return { enabled: [], misjudge: 0, hidden: scope.disabled.length, rejected }
    const auto = autoStateOf(cfg, sessionId)
    const wsAuto = workspaceAutoState(cfg, workspace?.id ?? '')
    const workspaceId = workspace?.id ?? ''
    const now = new Date().toISOString()
    const counted = enabled.filter(name => auto.names.includes(name) || wsAuto.names.includes(name))
    await store.update(c => {
      let next = bulkSetInConfig(c, { level: 'session', sessionId, workspaceId }, enabled, false, {}, now)
      for (const name of counted) next = recordMisjudge(next, { sessionId, workspaceId }, name, now)
      return next
    })
    invalidate?.()
    return {
      enabled,
      misjudge: counted.length,
      hidden: scope.disabled.length - enabled.length,
      rejected,
    }
  }

  /**
   * Names visible in the catalog for this agent, or null when the catalog
   * cannot be read (then the caller must not reject anything).
   *
   * @param {any} agent
   * @param {{ id?: string } | undefined} workspace
   */
  async function catalogNames(agent, workspace) {
    try {
      let cwd = workspace?.path
      if ((cwd === undefined || cwd === '') && agent !== undefined && workingDirectoryService !== null) {
        cwd = await workingDirectoryService.ensure(agent)
      }
      const rows = await ctx.skills.list({ cwd, scope: agent })
      return new Set(rows.map(row => row.name))
    } catch {
      return null
    }
  }

  ctx.effect(() => {
    const tools = serviceOf(ctx, 'tools')
    if (tools === undefined || typeof tools.register !== 'function') return () => {}
    /** @type {Array<() => void>} */
    const disposers = []
    try {
      disposers.push(tools.register({
        name: 'skill_scope_feedback',
        description: '记录一条“本会话被隐藏、但我希望用户以后默认开启”的需求，供用户在面板里查看；它不会改变本会话的能力集。若本轮马上要用，请改用 skill_scope_manage 立即开启。不要为了探索而调用。',
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            skill: { type: 'string', description: '被隐藏的技能名' },
            why: { type: 'string', description: '一句话说明本轮为什么需要它' },
          },
          required: ['skill', 'why'],
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: { skill: { type: 'string' }, recorded: { type: 'boolean' } },
            required: ['skill', 'recorded'],
          },
          render: (args, value) => [{
            type: 'text',
            text: value !== null && value !== undefined && value.recorded === true
              ? '已记录：' + value.skill + '。请顺带告诉用户到「skill使用范围控制器」面板开启它。'
              : '未记录。',
          }],
        },
        execute: (args, exec) => recordFeedback(args, exec),
      }, { when: ({ agent }) => needsFeedback(agent) }))
    } catch {
      /* a host without tool support keeps working */
    }
    try {
      disposers.push(tools.register({
        name: 'skill_scope_manage',
        description: '立即开启本会话中被隐藏的技能（这是唯一能改变本会话能力集的工具）。只有当本轮的下一步动作就要用到它时才调用；开启后立即生效，但下一次请求才进入你的技能目录。名字必须是目录里真实出现过的。',
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            enable: {
              type: 'array',
              items: { type: 'string' },
              description: '要开启的技能名（必须是技能目录里出现过的名字）',
            },
          },
          required: ['enable'],
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              enabled: { type: 'array', items: { type: 'string' } },
              misjudge: { type: 'number' },
              hidden: { type: 'number' },
              rejected: { type: 'array', items: { type: 'string' } },
            },
            required: ['enabled', 'misjudge', 'hidden', 'rejected'],
          },
          render: (args, value) => {
            const list = value !== null && value !== undefined && Array.isArray(value.enabled) ? value.enabled : []
            const rejected = value !== null && value !== undefined && Array.isArray(value.rejected) ? value.rejected : []
            const lines = []
            if (list.length > 0) lines.push('已开启：' + list.join('、') + '。下一次请求起生效。')
            if (rejected.length > 0) lines.push('以下名字不在本会话的技能目录里，或本来就没有被隐藏：' + rejected.join('、') + '。')
            if (lines.length === 0) lines.push('没有开启任何技能：这个名字既不在隐藏列表里，也不在技能目录里。')
            return [{ type: 'text', text: lines.join('\n') }]
          },
        },
        execute: (args, exec) => enableSkills(args, exec),
      }, { when: ({ agent }) => needsFeedback(agent) }))
    } catch {
      /* keep the feedback tool even when this one is rejected */
    }
    return () => {
      for (const dispose of disposers) {
        try {
          dispose()
        } catch {
          /* the registry may already be gone */
        }
      }
    }
  }, 'skill-scope: model tools')

  ctx.effect(
    () => ctx.webServer.register({
      kind: 'prefix',
      path: ROUTE_PREFIX,
      /**
       * @param {import('node:http').IncomingMessage} req
       * @param {import('node:http').ServerResponse} res
       */
      handler: async (req, res) => {
        const url = new URL(req.url ?? '/', 'http://localhost')
        const route = url.pathname.slice(ROUTE_PREFIX.length) || '/'
        allowCrossOrigin(res)
        if (req.method === 'OPTIONS') {
          res.statusCode = 204
          res.end()
          return
        }
        try {
          if (req.method === 'GET' && route === '/state') {
            const where = selectors(url)
            const cfg = await store.read()
            const workspace = where.workspaceId !== ''
              ? null
              : workspaceOfSession(where.sessionId) ?? workspaceOfCwd(where.cwd)
            const fallback = workspaceForCwd(cfg, where.cwd)
            const workspaceId = where.workspaceId !== ''
              ? where.workspaceId
              : workspace?.id ?? fallback?.id ?? ''
            const workspaceTitle = where.workspaceTitle !== ''
              ? where.workspaceTitle
              : workspace?.title ?? fallback?.title ?? ''
            const workspacePath = where.workspacePath !== ''
              ? where.workspacePath
              : workspace?.path ?? fallback?.path ?? ''
            const skills = await visibleSkills(where.cwd !== '' ? where.cwd : workspacePath)
            sendJson(res, 200, {
              ok: true,
              ...buildState(cfg, {
                where: { ...where, workspaceId, workspaceTitle, workspacePath },
                skills,
                version,
              }),
              update: publicUpdate(),
            })
            return
          }
          if (req.method === 'POST' && route === '/toggle') {
            const body = JSON.parse(await readBody(req) || '{}')
            const skillName = typeof body.name === 'string' ? body.name.trim() : ''
            if (skillName === '') {
              sendJson(res, 400, { ok: false, error: 'name is required' })
              return
            }
            const where = {
              workspaceId: typeof body.workspaceId === 'string' ? body.workspaceId : '',
              sessionId: typeof body.sessionId === 'string' ? body.sessionId : '',
              title: typeof body.workspaceTitle === 'string' ? body.workspaceTitle : '',
              path: typeof body.workspacePath === 'string' ? body.workspacePath : '',
              level: typeof body.level === 'string' && body.level !== '' ? body.level : undefined,
            }
            const next = await store.update(cfg => toggleInConfig(
              cfg,
              where,
              skillName,
              body.disabled === true,
              {
                description: typeof body.description === 'string' ? body.description : '',
                source: typeof body.source === 'string' ? body.source : '',
                path: typeof body.path === 'string' ? body.path : '',
              },
            ))
            invalidate?.()
            const skills = await visibleSkills(typeof body.cwd === 'string' ? body.cwd : '')
            sendJson(res, 200, {
              ok: true,
              ...buildState(next, {
                where: { workspaceId: where.workspaceId, sessionId: where.sessionId, workspaceTitle: where.title, workspacePath: where.path },
                skills,
                version,
              }),
            })
            return
          }
          if (req.method === 'POST' && route === '/auto') {
            const body = JSON.parse(await readBody(req) || '{}')
            const enabled = body.enabled !== false
            const scope = body.scope === 'workspace' ? 'workspace' : body.scope === 'session' ? 'session' : ''
            await store.update(cfg => {
              cfg.global.autoJudge = enabled
              if (scope !== '') cfg.global.autoJudgeScope = scope
              return cfg
            })
            sendJson(res, 200, { ok: true, autoJudge: enabled, autoJudgeScope: scope === '' ? undefined : scope })
            return
          }
          if (req.method === 'POST' && route === '/bulk') {
            const body = JSON.parse(await readBody(req) || '{}')
            const workspaceId = typeof body.workspaceId === 'string' ? body.workspaceId.trim() : ''
            const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
            if (workspaceId === '' && sessionId === '') {
              return sendJson(res, 400, { ok: false, error: 'workspaceId or sessionId required' })
            }
            const action = body.action === 'all' ? 'all' : 'none'
            const names = (await refreshCatalog()).slice()
            await store.update(cfg => setAllOff(cfg, {
              level: sessionId !== '' ? 'session' : 'workspace',
              workspaceId,
              sessionId,
              title: typeof body.title === 'string' ? body.title : '',
              path: typeof body.path === 'string' ? body.path : '',
            }, action === 'none', names))
            try { invalidate() } catch {}
            return sendJson(res, 200, { ok: true, action, count: names.length })
          }
          if (req.method === 'GET' && route === '/stale') {
            const cfg = await store.read()
            const live = new Set()
            for (const workspace of knownWorkspaces()) {
              for (const id of workspace.sessionIds ?? []) live.add(String(id).replace(/^session-/, ''))
            }
            try {
              for (const agent of agentService?.list?.() ?? []) live.add(String(sessionIdOf(agent)).replace(/^session-/, ''))
            } catch { /* registry alone is enough */ }
            const stale = []
            for (const [id, entry] of Object.entries(cfg.sessions)) {
              if (live.has(id)) continue
              stale.push({
                id,
                hidden: Array.isArray(entry.disabled) ? entry.disabled.length : 0,
                updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : '',
              })
            }
            sendJson(res, 200, { ok: true, stale, live: live.size })
            return
          }
          if (req.method === 'POST' && route === '/prune') {
            const body = JSON.parse(await readBody(req) || '{}')
            if (Array.isArray(body.ids)) {
              let removed = []
              await store.update(cfg => {
                const result = removeSessions(cfg, body.ids)
                removed = result.removed
                return result.config
              })
              invalidate?.()
              sendJson(res, 200, { ok: true, removed })
              return
            }
            let live = Array.isArray(body.liveSessionIds) ? body.liveSessionIds : []
            if (live.length === 0) {
              live = knownWorkspaces().flatMap(workspace => Array.from(workspace.sessionIds ?? []))
            }
            if (live.length === 0) {
              const current = await store.read()
              if (Object.keys(current.sessions).length > 0) {
                sendJson(res, 409, {
                  ok: false,
                  error: '无法确认当前活跃会话，已取消清理，没有删除任何记录。',
                })
                return
              }
            }
            let removed = []
            const next = await store.update(cfg => {
              const result = pruneSessions(cfg, live)
              removed = result.removed
              return result.config
            })
            invalidate?.()
            sendJson(res, 200, { ok: true, removed, config: next })
            return
          }
          if (req.method === 'GET' && route === '/update') {
            const status = url.searchParams.get('cached') === '1' && updateState.checkedAt > 0
              ? publicUpdate()
              : await refreshUpdate()
            sendJson(res, 200, { ok: true, update: status })
            return
          }
          if (req.method === 'POST' && route === '/update') {
            const result = await runUpdate()
            sendJson(res, 200, { ok: true, needRestart: true, ...result })
            return
          }
          if (req.method === 'POST' && route === '/client-ping') {
            const body = JSON.parse(await readBody(req) || '{}')
            clientState.seenAt = Date.now()
            clientState.version = typeof body?.version === 'string' ? body.version : ''
            sendJson(res, 200, { ok: true })
            return
          }
          if (req.method === 'POST' && (/^\/client-(open|render)$/.test(route))) {
            await readBody(req).catch(() => '')
            const key = route === '/client-open' ? 'open' : 'render'
            clientState.events[key] += 1
            sendJson(res, 200, { ok: true })
            return
          }
          if (req.method === 'POST' && route === '/client-error') {
            const body = JSON.parse(await readBody(req) || '{}')
            clientState.errors.push({
              at: Date.now(),
              where: typeof body?.where === 'string' ? body.where.slice(0, 40) : '',
              message: typeof body?.message === 'string' ? body.message.slice(0, 300) : '',
            })
            if (clientState.errors.length > 20) clientState.errors.shift()
            sendJson(res, 200, { ok: true })
            return
          }
          if (req.method === 'GET' && route === '/debug') {
            const sessionId = normalizeSessionId(url.searchParams.get('sessionId') || '')
            const cfg = await store.read()
            const agent = sessionId !== '' ? agentById(agentService, sessionId) : undefined
            const cwd = agent !== undefined && workingDirectoryService !== undefined
              ? await workingDirectoryService.ensure(agent)
              : (url.searchParams.get('cwd') || '')
            const where = {
              workspaceId: (workspaceOfCwd(cwd) ?? workspaceOfSession(sessionId) ?? { id: '' }).id,
              sessionId,
            }
            const scope = resolveScope(cfg, where)
            const hidden = scope.disabled
            const snapshot = agent !== undefined
              ? await ctx.skills.snapshot({ cwd, scope: agent })
              : await ctx.skills.snapshot({ cwd })
            const rows = snapshot.skills
              .filter(skill => hidden.indexOf(skill.name) >= 0)
              .map(skill => ({
                name: skill.name,
                provider: skill.provider,
                source: skill.source,
                path: skill.path ?? '',
                model: skill.invocation.modelInvocable,
                user: skill.invocation.userInvocable,
              }))
            sendJson(res, 200, {
              ok: true,
              agentLive: agent !== undefined,
              cwd,
              hidden: hidden.length,
              hiddenNames: hidden,
              stillPresent: rows,
              complete: snapshot.complete,
              total: snapshot.skills.length,
              agentProviders: Array.from(agentProviders.keys()),
              sync: syncInfo,
              judge: judgeLog.slice(-8),
              lookups: lastLookups.slice(-6),
            })
            return
          }
          if (req.method === 'POST' && route === '/feedback') {
            const body = JSON.parse(await readBody(req) || '{}')
            const skill = typeof body?.skill === 'string' ? body.skill.trim() : ''
            if (skill === '') {
              sendJson(res, 400, { ok: false, error: '缺少技能名' })
              return
            }
            const now = new Date().toISOString()
            const entry = {
              at: now,
              sessionId: normalizeSessionId(body?.sessionId),
              workspaceId: typeof body?.workspaceId === 'string' ? body.workspaceId : '',
              skill,
              kind: typeof body?.kind === 'string' ? body.kind.slice(0, 20) : 'needed',
              why: typeof body?.why === 'string' ? body.why.slice(0, 400) : '',
            }
            await store.update(cfg => {
              const list = Array.isArray(cfg.feedback) ? cfg.feedback : []
              list.push(entry)
              cfg.feedback = list.slice(-200)
              return cfg
            })
            sendJson(res, 200, { ok: true, entry })
            return
          }
          if (req.method === 'POST' && route === '/feedback-dismiss') {
            const body = JSON.parse(await readBody(req) || '{}')
            const sessionId = normalizeSessionId(body?.sessionId)
            const at = typeof body?.at === 'string' ? body.at : ''
            await store.update(cfg => {
              const list = Array.isArray(cfg.feedback) ? cfg.feedback : []
              cfg.feedback = list.filter(item => !(
                String(item.sessionId).replace(/^session-/, '') === String(sessionId).replace(/^session-/, '')
                && item.at === at
              ))
              return cfg
            })
            sendJson(res, 200, { ok: true })
            return
          }
          if (req.method === 'GET' && route === '/feedback') {
            const cfg = await store.read()
            const sessionId = normalizeSessionId(url.searchParams.get('sessionId') || '')
            const list = (Array.isArray(cfg.feedback) ? cfg.feedback : [])
              .filter(item => sessionId === ''
                || String(item.sessionId).replace(/^session-/, '') === String(sessionId).replace(/^session-/, ''))
            sendJson(res, 200, { ok: true, count: list.length, items: list.slice(-50).reverse() })
            return
          }
          if (req.method === 'GET' && route === '/health') {
            const cfg = await store.read()
            sendJson(res, 200, {
              ok: true,
              version,
              provider: PROVIDER,
              file: store.file,
              root: PLUGIN_DIR,
              mounted: true,
              globalDisabled: cfg.global.disabled.length,
              workspaces: Object.keys(cfg.workspaces).length,
              sessions: Object.keys(cfg.sessions).length,
              clientSeen: clientState.seenAt,
              clientVersion: clientState.version,
              clientEvents: { ...clientState.events },
              clientErrors: clientState.errors.slice(-5),
            })
            return
          }
          if (req.method === 'GET' && route === '/sessions') {
            const workspaceId = url.searchParams.get('workspaceId') ?? ''
            const fallbackPath = url.searchParams.get('path') ?? ''
            const resolved = knownWorkspaces().find(item => item.id === workspaceId)
              ?? workspaceOfCwd(fallbackPath)
            const id = workspaceId !== '' ? workspaceId : resolved?.id ?? ''
            if (id === '') {
              sendJson(res, 400, { ok: false, error: '缺少工作区标识' })
              return
            }
            const cfg = await store.read()
            const sessionRows = await listSessions(id)
            const scope = resolveScope(cfg, { workspaceId: id })
            sendJson(res, 200, {
              ok: true,
              workspaceId: id,
              workspaceTitle: resolved?.title ?? workspaceFromConfig(cfg, id)?.title ?? '',
              level: scope.level,
              hidden: scope.disabled.length,
              sessions: sessionRows,
            })
            return
          }
          if (req.method === 'POST' && route === '/session-bulk') {
            const body = JSON.parse(await readBody(req) || '{}')
            const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
            const workspaceId = typeof body.workspaceId === 'string' ? body.workspaceId : ''
            const action = body.action === 'all' ? 'all' : 'none'
            if (sessionId === '' || workspaceId === '') {
              sendJson(res, 400, { ok: false, error: '缺少会话或工作区标识' })
              return
            }
            const workspace = knownWorkspaces().find(item => item.id === workspaceId)
              ?? workspaceFromConfig(await store.read(), workspaceId)
            const cwd = workspace?.path ?? (typeof body.cwd === 'string' ? body.cwd : '')
            const skills = await visibleSkills(cwd)
            const manageable = skills.filter(skill => skill.source !== 'bundled')
            const cfg0 = await store.read()
            const scope = resolveScope(cfg0, { workspaceId, sessionId })
            const names = action === 'none'
              ? manageable.map(skill => skill.name)
              : scope.disabled
            const metaMap = {}
            for (const skill of manageable) {
              metaMap[skill.name] = {
                description: skill.description ?? '',
                source: skill.source ?? '',
                path: skill.path ?? '',
              }
            }
            const next = await store.update(cfg => bulkSetInConfig(
              cfg,
              { workspaceId, sessionId },
              names,
              action === 'none',
              metaMap,
            ))
            invalidate?.()
            sendJson(res, 200, {
              ok: true,
              action,
              changed: names.length,
              hidden: resolveScope(next, { workspaceId, sessionId }).disabled.length,
            })
            return
          }
          if (req.method === 'POST' && route === '/rejudge') {
            const body = JSON.parse(await readBody(req) || '{}')
            const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
            const workspaceId = typeof body.workspaceId === 'string' ? body.workspaceId.trim() : ''
            if (sessionId === '' && workspaceId === '') {
              return sendJson(res, 400, { ok: false, error: 'sessionId or workspaceId required' })
            }
            await store.update(cfg => (sessionId !== ''
              ? clearAutoJudged(cfg, { sessionId })
              : clearWorkspaceJudged(cfg, { workspaceId })))
            try { invalidate() } catch {}
            return sendJson(res, 200, { ok: true, sessionId, workspaceId })
          }

          if (req.method === 'POST' && route === '/session-mode') {
            const body = JSON.parse(await readBody(req) || '{}')
            const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
            const workspaceId = typeof body.workspaceId === 'string' ? body.workspaceId : ''
            if (sessionId === '') {
              sendJson(res, 400, { ok: false, error: '缺少会话标识' })
              return
            }
            const known = knownWorkspaces().find(item => item.id === workspaceId)
            const next = await store.update(cfg => setIndependentInConfig(
              cfg,
              {
                sessionId,
                workspaceId,
                title: typeof body.title === 'string' ? body.title : known?.title,
                path: known?.path ?? (typeof body.path === 'string' ? body.path : ''),
              },
              body.independent === true,
            ))
            invalidate?.()
            const scope = resolveScope(next, { workspaceId, sessionId })
            sendJson(res, 200, {
              ok: true,
              independent: body.independent === true,
              level: scope.level,
              hidden: scope.disabled.length,
            })
            return
          }
          if (req.method === 'POST' && route === '/stub') {
            const body = JSON.parse(await readBody(req) || '{}')
            const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
            const workspaceId = typeof body.workspaceId === 'string' ? body.workspaceId : ''
            if (sessionId === '') {
              sendJson(res, 400, { ok: false, error: '缺少会话标识' })
              return
            }
            const next = await store.update(cfg => setStubInConfig(
              cfg,
              {
                workspaceId,
                sessionId,
                level: typeof body.level === 'string' && body.level !== '' ? body.level : undefined,
                title: typeof body.workspaceTitle === 'string' ? body.workspaceTitle : '',
                path: typeof body.workspacePath === 'string' ? body.workspacePath : '',
              },
              body.enabled === true,
            ))
            invalidate?.()
            sendJson(res, 200, {
              ok: true,
              stub: resolveScope(next, { workspaceId, sessionId }).stub,
            })
            return
          }
          sendJson(res, 404, { ok: false, error: 'not found' })
        } catch (error) {
          ctx.logger?.warn?.(`skill-scope: ${String(error)}`)
          if (!res.headersSent) sendJson(res, 500, { ok: false, error: String(error) })
        }
      },
    }),
    'skill-scope: http routes',
  )

  queueMicrotask(function () { refreshCatalog().catch(function () {}) })

  ctx.logger?.info?.(`skill-scope: mounted, config at ${store.file}`)
}

export { resolveScope }
