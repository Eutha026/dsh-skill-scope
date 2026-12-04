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
import {
  CONFIG_VERSION,
  PROVIDER,
  buildState,
  emptyConfig,
  normalizeConfig,
  pruneSessions,
  resolveScope,
  shadowCandidates,
  toggleInConfig,
  bulkSetInConfig,
  setStubInConfig,
  workspaceForCwd,
  normalizePath,
} from './core.js'

/** Cordis plugin name. */
export const name = 'dsh-skill-scope'

/** Services this plugin cannot work without. */
export const inject = ['skills', 'webServer']

/** Bumped by the release script; the panel shows it. */
export const version = '0.2.1'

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
function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.statusCode = status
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
function sessionIdOf(scope) {
  if (scope === null || typeof scope !== 'object') return ''
  const candidate = scope.session?.id ?? scope.id
  return typeof candidate === 'string' ? candidate : ''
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

  const provider = {
    name: PROVIDER,
    /**
     * @param {{ cwd?: string, scope?: unknown }} options
     * @returns {Promise<object[]>}
     */
    async list(options) {
      const cfg = await store.read()
      const workspace = workspaceForCwd(cfg, options?.cwd ?? '')
      return shadowCandidates(cfg, {
        workspaceId: workspace?.id ?? '',
        sessionId: sessionIdOf(options?.scope),
      })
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
          ? '# 已隐藏\n\n该技能在当前会话中被隐藏，正文不可用。只有任务确实需要它时，才提示用户到「技能使用范围」面板开启；无关时不要提及。\n'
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
    return skills.filter(skill => skill.provider !== PROVIDER)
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
        level: cfg.sessions[id] === undefined ? 'workspace' : 'session',
        stub: cfg.sessions[id]?.stub === true,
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
          if (req.method === 'POST' && route === '/prune') {
            const body = JSON.parse(await readBody(req) || '{}')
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
              { workspaceId, sessionId, title: typeof body.workspaceTitle === 'string' ? body.workspaceTitle : '', path: typeof body.workspacePath === 'string' ? body.workspacePath : '' },
              body.enabled === true,
            ))
            invalidate?.()
            sendJson(res, 200, {
              ok: true,
              stub: resolveScope(next, { workspaceId, sessionId }).stub === true,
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

  ctx.logger?.info?.(`skill-scope: mounted, config at ${store.file}`)
}

export { resolveScope }
