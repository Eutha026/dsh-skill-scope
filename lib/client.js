/**
 * dsh-skill-scope — client half.
 *
 * One workspace context-menu row opens a modal that lists every skill the
 * current workspace can see and flips it between "available" and "hidden".
 * The host half owns the truth; this half only renders it and posts edits.
 */
window.__ModuleLoader__.load({
  id: 'dsh-skill-scope',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    var ReactModule = require('react')
    // The loader may hand back the namespace itself or an interop wrapper.
    var React = ReactModule && ReactModule.createElement
      ? ReactModule
      : (ReactModule && ReactModule.default ? ReactModule.default : ReactModule)
    var R = React && React.createElement ? React : React.default
    var h = R.createElement

    var VERSION = '0.9.6'

    function beacon(route, payload) {
      try {
        httpFetch(apiBase() + '/dsh-skill-scope' + route, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload || {}),
        }).catch(function () {})
      } catch (error) {}
    }
    function safe(label, fn, fallback) {
      try { return fn() } catch (error) {
        beacon('/client-error', { where: label, message: String((error && error.message) || error) })
        return fallback
      }
    }

    /**
     * The panel may be served from a shell protocol (desktop) rather than the
     * host origin, so resolve the host base once and prefix every request.
     */
    /** The shell may hand us a fetch that already targets its Host origin. */
    function httpFetch(url, init) {
      try {
        var transport = window.__DSH_TRANSPORT__
        if (transport && typeof transport.fetch === 'function') return transport.fetch(url, init)
      } catch (error) {}
      return fetch(url, init)
    }

    function apiBase() {
      try {
        var transport = window.__DSH_TRANSPORT__
        var stream = transport && transport.streamBaseUrl
        if (typeof stream === 'string' && stream !== '') {
          return new URL('.', stream).href.replace(/\/$/, '')
        }
      } catch (error) {}
      try {
        if (/^https?:$/.test(location.protocol)) return location.origin
      } catch (error) {}
      return ''
    }

    var STYLE_ID = 'dsh-skill-scope-style'

    /** Module-level dialog state; the overlay component subscribes to it. */
    var store = { open: false, target: null }
    var listeners = new Set()

    function emit() {
      listeners.forEach(function (fn) {
        try { fn() } catch (error) { /* a broken subscriber must not block others */ }
      })
    }

    function setOpen(open, target) {
      store = { open: open, target: open ? target : null, pending: store.pending }
      emit()
    }

    function subscribe(fn) {
      listeners.add(fn)
      return function () { listeners.delete(fn) }
    }

    /** Inject the stylesheet once per page. */
    function ensureStyle() {
      if (document.getElementById(STYLE_ID) !== null) return
      var style = document.createElement('style')
      style.id = STYLE_ID
      style.textContent = [
        '.ss-backdrop{position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:9000;display:flex;align-items:center;justify-content:center;padding:24px}',
        '.ss-card{width:min(760px,100%);height:min(680px,82vh);max-height:82vh;display:flex;flex-direction:column;background:#1e1f22;color:#e6e8eb;border:1px solid #33363b;border-radius:12px;box-shadow:0 24px 60px rgba(0,0,0,.5);font:13px/1.5 system-ui,"Microsoft YaHei",sans-serif;overflow:hidden}',
        '.ss-head{display:flex;align-items:flex-start;gap:12px;padding:14px 16px;border-bottom:1px solid #2e3136;background:#232428}',
        '.ss-title{font-size:15px;font-weight:600}',
        '.ss-sub{color:#8b929c;font-size:12px;margin-top:2px;word-break:break-all}',
        '.ss-x{margin-left:auto;background:transparent;border:0;color:#9aa2ad;font-size:18px;cursor:pointer;line-height:1;padding:2px 4px;border-radius:6px}',
        '.ss-x:hover{background:#33363b;color:#fff}',
        '.ss-tabs{display:flex;gap:6px;padding:10px 16px;border-bottom:1px solid #2e3136;background:#202124}',
        '.ss-tab{background:#26282c;border:1px solid #34373c;color:#b9c0c9;border-radius:999px;padding:4px 12px;font-size:12px;cursor:pointer}',
        '.ss-tab.on{background:#2f6feb;border-color:#2f6feb;color:#fff}',
        '.ss-tab:disabled{opacity:.5;cursor:default}',
        '.ss-search{margin:10px 16px;display:flex;gap:8px}',
        '.ss-search input{flex:1;background:#17181b;border:1px solid #33363b;border-radius:8px;color:#e6e8eb;padding:6px 10px;font:inherit;outline:none}',
        '.ss-search input:focus{border-color:#2f6feb}',
        '.ss-count{color:#8b929c;font-size:12px;align-self:center;white-space:nowrap}',
        '.ss-list{flex:1 1 auto;overflow:auto;padding:0 8px 8px}',
        '.ss-row{display:flex;gap:10px;padding:8px 8px;border-radius:8px;align-items:flex-start}',
        '.ss-row:hover{background:#26282c}',
        '.ss-row input{margin-top:3px;width:15px;height:15px;accent-color:#2f6feb;flex:0 0 auto;cursor:pointer}',
        '.ss-body{min-width:0;flex:1 1 auto}',
        '.ss-name{font-weight:600;display:flex;gap:8px;align-items:center;flex-wrap:wrap}',
        '.ss-pill{font-size:10px;font-weight:500;color:#9aa2ad;border:1px solid #3a3d43;border-radius:999px;padding:0 6px;line-height:16px}',
        '.ss-pill.hidden{color:#ffb454;border-color:#6b5124}',
        '.ss-desc{color:#8b929c;font-size:12px;line-height:1.45;margin-top:2px;overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;max-height:2.9em}',
        '.ss-row.off .ss-name{color:#7d848e;text-decoration:line-through;text-decoration-color:#565b63}',
        '.ss-inline{display:flex;align-items:center;gap:6px;font-size:11px;color:#c9ced6;cursor:pointer}',
        '.ss-inline input{width:14px;height:14px;accent-color:#2f6feb}',
        '.ss-judgesep{color:#6f757d}',
        '.ss-back{margin-left:auto;font-size:11px;padding:3px 8px;border-radius:6px;border:1px solid #34383e;background:#24262a;color:#c9ced6;cursor:pointer}',
        '.ss-back:hover{border-color:#4a4f57}',
        '.ss-judgerow{display:flex;align-items:center;gap:10px;margin:8px 16px;color:#9aa0a8;font-size:11px;line-height:1.5}',
        '.ss-mini{background:#24262a;border:1px solid #33363c;color:#c9ced6;border-radius:5px;padding:2px 8px;font-size:11px;cursor:pointer}',
        '.ss-mini:hover{border-color:#4a7fd4;color:#fff}',
        '.ss-scopenote{white-space:nowrap}',
        '.ss-scopebtn{background:#24262a;border:1px solid #34373c;color:#c9ced6;font-size:11px;padding:2px 9px;border-radius:11px;cursor:pointer}',
        '.ss-scopebtn.on{background:#3b6ea5;border-color:#4b83c0;color:#fff}',
        '.ss-stale{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:10px 8px 4px;padding:7px 10px;border:1px dashed #4a4f57;border-radius:6px;font-size:11px;color:#9aa0a8}',
        '.ss-stale button{padding:3px 10px;font-size:11px}',
        '.ss-sess{display:flex;align-items:center;gap:8px;padding:9px 12px;border:1px solid #2c2f34;border-radius:8px;background:#1b1c1f;margin:0 0 7px}',
        '.ss-sess .t{flex:1 1 auto;min-width:0;overflow:hidden;cursor:pointer}',
        '.ss-sess .t b{display:block;font-size:12.5px;color:#e8eaed;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
        '.ss-sess .t span{display:block;font-size:10.5px;color:#7d848e;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
        '.ss-sess .t:hover b{color:#5aa9e6;text-decoration:underline}',
        '.ss-sess button{flex:0 0 auto;white-space:nowrap;font-size:11px;padding:3px 7px;border-radius:6px;border:1px solid #34383e;background:#24262a;color:#c9ced6;cursor:pointer}',
        '.ss-sess button:hover{border-color:#4a4f57}',
        '.ss-sess.off .t,.ss-sess.off button,.ss-sess.off .stub{opacity:.42}',
        '.ss-sess.off .t b{color:#9aa1aa}',
        '.ss-fb{margin:0 8px 8px;padding:7px 9px;border:1px solid #3a3d2f;border-radius:8px;background:#22241c}',
        '.ss-fbhead{font-size:11px;color:#c8b66a;margin-bottom:5px}',
        '.ss-fbrow{display:flex;align-items:center;gap:7px;padding:3px 0;font-size:11.5px;color:#cfd3d8}',
        '.ss-fbrow b{color:#e8eaed;font-weight:600}',
        '.ss-fbwhy{flex:1 1 auto;min-width:0;color:#9aa1aa;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
        '.ss-fbrow button{font-size:10.5px;padding:2px 7px;border-radius:5px;border:1px solid #454a3c;background:#2a2c22;color:#cfd3d8;cursor:pointer}',
        '.ss-sw{display:flex;align-items:center;gap:5px;font-size:10.5px;color:#8a9099;cursor:pointer;white-space:nowrap}',
        '.ss-sw input{display:none}',
        '.ss-sw i{position:relative;width:24px;height:13px;border-radius:7px;background:#3a3d43;transition:background .15s}',
        '.ss-sw i::after{content:"";position:absolute;left:1.5px;top:1.5px;width:10px;height:10px;border-radius:50%;background:#9aa1aa;transition:transform .15s,background .15s}',
        '.ss-sw input:checked + i{background:#2f6cae}',
        '.ss-sw input:checked + i::after{transform:translateX(11px);background:#e9f2ff}',
        '.ss-empty{padding:28px 16px;text-align:center;color:#7d848e}',
        '.ss-foot{display:flex;align-items:center;gap:10px;padding:8px 16px;border-top:1px solid #2e3136;background:#202124;color:#7d848e;font-size:11px}',
        '.ss-foot .grow{flex:1 1 auto}',
        '.ss-status{color:#9aa2ad;max-width:280px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
        '.ss-upd{background:#26282c;border:1px solid #3a3d43;color:#c9ced6;border-radius:6px;padding:2px 9px;font:inherit;cursor:pointer}',
        '.ss-upd:hover:not(:disabled){border-color:#4a4e55;color:#fff}',
        '.ss-upd.on{background:#2f6feb;border-color:#2f6feb;color:#fff}',
        '.ss-upd:disabled{opacity:.55;cursor:default}',
        '.ss-err{color:#ff8b8b}',
      ].join('\n')
      document.head.appendChild(style)
    }

    /**
     * Call one host route.
     * @param {string} route - path below /dsh-skill-scope.
     * @param {object} [body] - when present the call becomes a POST.
     * @returns {Promise<object>}
     */
    function call(route, body) {
      var init = body === undefined
        ? { method: 'GET', credentials: 'same-origin' }
        : { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
      return httpFetch(apiBase() + '/dsh-skill-scope' + route, init).then(function (response) {
        return response.json().then(function (data) {
          if (!response.ok || data.ok === false) throw new Error(data.error || ('HTTP ' + response.status))
          return data
        })
      })
    }

    function queryOf(target, includeSession) {
      return new URLSearchParams({
        workspaceId: target.workspaceId || '',
        sessionId: includeSession ? (target.sessionId || '') : '',
        title: target.displayTitle || '',
        path: target.path || '',
        cwd: target.path || '',
      }).toString()
    }

    function levelOf(next, target) {
      if (target && target.sessionId) return 'session'
      if ((target && target.workspaceId) || (next && next.workspaceId)) return 'workspace'
      return 'global'
    }

    function ScopePanel() {
      var openState = React.useState({ open: store.open, target: store.target })
      var view = openState[0]
      var setView = openState[1]
      var dataState = React.useState(null)
      var data = dataState[0]
      var setData = dataState[1]
      var errState = React.useState('')
      var error = errState[0]
      var setError = errState[1]
      var busyState = React.useState('')
      var busy = busyState[0]
      var setBusy = busyState[1]
      var filterState = React.useState('')
      var filter = filterState[0]
      var setFilter = filterState[1]
      var sFilterState = React.useState('')
      var sFilter = sFilterState[0]
      var setSFilter = sFilterState[1]
      var levelState = React.useState('workspace')
      var level = levelState[0]
      var setLevel = levelState[1]
      var statusState = React.useState('')
      var status = statusState[0]
      var setStatus = statusState[1]
      var busyUpdState = React.useState(false)
      var busyUpd = busyUpdState[0]
      var setBusyUpd = busyUpdState[1]
      var sessState = React.useState(null)
      var sessions = sessState[0]
      var setSessions = sessState[1]
      var sessErrState = React.useState('')
      var sessErr = sessErrState[0]
      var setSessErr = sessErrState[1]
      var fbState = React.useState([])
      var feedback = fbState[0]
      var staleState = React.useState([])
      var stale = staleState[0]
      var setStale = staleState[1]
      var setFeedback = fbState[1]
      /* A panel opened from a session stays inside that session: the session
         list belongs to the workspace entry point. */
      var fromSession = !!(view.target && view.target.sessionId)

      React.useEffect(function () {
        if (view.open) beacon('/client-render', { open: true })
      }, [view.open])

      React.useEffect(function () {
        return subscribe(function () {
          setView({ open: store.open, target: store.target })
        })
      }, [])

      React.useEffect(function () {
        if (!view.open || view.target === null) return
        var alive = true
        setError('')
        setData(null)
        setLevel('workspace')
        setFilter('')
        var loadKey = (view.target.workspaceId || '') + '|' + (view.target.sessionId || '')
        var firstLoad = store.loadedKey !== loadKey
        store.loadedKey = loadKey
        call('/state?' + queryOf(view.target, !!view.target.sessionId)).then(function (next) {
          if (!alive) return
          setData(next)
          if (store.pending !== null && store.pending !== undefined) {
            setLevel(store.pending)
            store.pending = null
          } else if (firstLoad) {
            setLevel(levelOf(next, view.target))
          }
        }).catch(function (failure) {
          if (alive) setError(String(failure.message || failure))
        })
        return function () { alive = false }
      }, [view.open, view.target])

      React.useEffect(function () {
        if (!view.open) return undefined
        function onKey(event) {
          if (event.key === 'Escape') { setOpen(false); }
        }
        window.addEventListener('keydown', onKey)
        return function () { window.removeEventListener('keydown', onKey) }
      }, [view.open])

      React.useEffect(function () {
        if (!view.open || view.target === null || view.target.sessionId === undefined) {
          setFeedback([])
          return undefined
        }
        var alive = true
        call('/feedback?sessionId=' + encodeURIComponent(view.target.sessionId)).then(function (next) {
          if (alive) setFeedback(Array.isArray(next.items) ? next.items : [])
        }).catch(function () {
          if (alive) setFeedback([])
        })
        return function () { alive = false }
      }, [view.open, view.target, data])

      React.useEffect(function () {
        if (!view.open || view.target === null || level !== 'list' || fromSession) return
        var alive = true
        loadSessions().catch(function (failure) {
          if (alive) setSessErr(String(failure.message || failure))
        })
        call('/stale').then(function (next) {
          if (alive) setStale(Array.isArray(next.stale) ? next.stale : [])
        }).catch(function () {
          if (alive) setStale([])
        })
        return function () { alive = false }
      }, [level, view.open, view.target])

      if (!view.open) return null

      function goTo(nextLevel) {
        if (nextLevel !== 'session' && view.target && view.target.sessionId) {
          store.pending = nextLevel
          setOpen(true, {
            workspaceId: view.target.workspaceId,
            path: view.target.path,
            displayTitle: view.target.displayTitle,
          })
          return
        }
        store.pending = null
        setLevel(nextLevel)
      }

      function reload(nextLevel) {
        var includeSession = nextLevel === 'session'
          || (nextLevel === undefined && !!view.target.sessionId)
        return call('/state?' + queryOf(view.target, includeSession)).then(function (next) {
          setData(next)
          if (nextLevel !== undefined) setLevel(nextLevel)
        })
      }

      function toggle(skill) {
        if (busy !== '') return
        setBusy(skill.name)
        call('/toggle', {
          name: skill.name,
          disabled: !skill.disabled,
          level: level,
          sessionId: view.target.sessionId || '',
          workspaceId: view.target.workspaceId || (data && data.workspaceId) || '',
          workspaceTitle: (data && data.workspaceTitle) || view.target.displayTitle || '',
          workspacePath: (data && data.workspacePath) || view.target.path || '',
          cwd: (data && data.workspacePath) || view.target.path || '',
          description: skill.description || '',
          source: skill.source || '',
          path: skill.path || '',
        }).then(function (next) {
          setData(next)
          setError('')
        }).catch(function (failure) {
          setError(String(failure.message || failure))
        }).then(function () { setBusy('') })
      }

      var items = []
      if (data !== null) {
        data.skills.forEach(function (skill) { items.push({ ...skill, disabled: false }) })
        data.disabled.forEach(function (skill) { items.push({ ...skill, disabled: true }) })
      }
      items.sort(function (a, b) { return a.name.localeCompare(b.name) })
      var needle = filter.trim().toLowerCase()
      var shown = needle === ''
        ? items
        : items.filter(function (skill) {
          return skill.name.toLowerCase().indexOf(needle) >= 0
            || (skill.description || '').toLowerCase().indexOf(needle) >= 0
        })
      var hiddenCount = data === null ? 0 : data.disabled.length
      var sessNeedle = sFilter.trim().toLowerCase()
      var shownSessions = sessions === null
        ? []
        : (sessNeedle === ''
          ? sessions.sessions
          : sessions.sessions.filter(function (row) {
            return (row.title || '').toLowerCase().indexOf(sessNeedle) >= 0
              || String(row.id).toLowerCase().indexOf(sessNeedle) >= 0
          }))

      function loadSessions() {
        return call('/sessions?workspaceId=' + encodeURIComponent(view.target.workspaceId || '')
          + '&path=' + encodeURIComponent(view.target.path || '')).then(function (next) {
          setSessions(next)
          setSessErr('')
          return next
        })
      }

      function enableFeedback(item) {
        if (busy !== '') return
        setBusy('fb:' + item.skill)
        call('/toggle', {
          name: item.skill,
          disabled: false,
          level: 'session',
          sessionId: view.target.sessionId || '',
          workspaceId: view.target.workspaceId || '',
        }).then(function () {
          return call('/feedback-dismiss', {
            sessionId: item.sessionId,
            at: item.at,
          }).catch(function () {})
        }).then(function () {
          return reload()
        }).catch(function (failure) {
          setError(String(failure.message || failure))
        }).then(function () { setBusy('') })
      }

      function dismissFeedback(item) {
        if (busy !== '') return
        setBusy('fb:' + item.skill)
        call('/feedback-dismiss', { sessionId: item.sessionId, at: item.at })
          .then(function () { return reload() })
          .catch(function (failure) { setError(String(failure.message || failure)) })
          .then(function () { setBusy('') })
      }

      function bulkSet(sessionId, action) {
        if (busy !== '') return
        setBusy('bulk:' + sessionId)
        call('/bulk', {
          sessionId: sessionId,
          workspaceId: view.target.workspaceId || '',
          action: action,
          title: view.target.displayTitle || '',
          path: view.target.path || '',
        }).then(function () {
          return loadSessions()
        }).catch(function (failure) {
          setSessErr(String(failure.message || failure))
        }).then(function () {
          setBusy('')
        })
      }

      /**
       * Close or reopen everything at one level. A closed level keeps hiding
       * skills that are installed later, until it is reopened.
       * @param {'all'|'none'} action
       */
      function bulkZone(action) {
        const workspaceId = view.target.workspaceId || ''
        if (workspaceId === '') return
        setBusy('bulk')
        call('/bulk', {
          workspaceId: workspaceId,
          action: action,
          title: view.target.displayTitle || '',
          path: view.target.path || '',
        }).then(function (next) {
          setStatus(next.action === 'none'
            ? '已全部关闭（含以后新装的技能），共 ' + next.count + ' 个'
            : '已全部开启')
          return reload()
        }).catch(function (failure) {
          setStatus('批量操作失败：' + String(failure.message || failure))
        }).then(function () { setBusy('') })
      }

      function setMode(sessionId, title, independent) {
        if (busy !== '') return
        setBusy('mode:' + sessionId)
        call('/session-mode', {
          sessionId: sessionId,
          workspaceId: view.target.workspaceId || '',
          title: title,
          independent: independent,
        }).then(function () {
          return loadSessions()
        }).catch(function (failure) {
          setSessErr(String(failure.message || failure))
        }).then(function () {
          setBusy('')
        })
      }

      function rejudge(sessionId, workspaceId) {
        if (!sessionId && !workspaceId) return
        call('/rejudge', { sessionId: sessionId, workspaceId: workspaceId }).then(function (res) {
          status(res && res.ok ? '已重置，下一次请求会重新判断' : '重置失败')
          reload()
        }).catch(function (err) { status('重置失败：' + err.message) })
      }


      function cleanStale() {
        if (stale.length === 0 || busy !== '') return
        setBusy('clean')
        call('/prune', { ids: stale.map(function (row) { return row.id }) }).then(function (next) {
          setStale([])
          return reload().then(function () { return next })
        }).catch(function (failure) {
          setSessErr(String(failure.message || failure))
        }).then(function () {
          setBusy('')
        })
      }

      function setAutoJudge(enabled, scope) {
        if (busy !== '') return
        setBusy('auto')
        var body = { enabled: enabled }
        if (scope === 'session' || scope === 'workspace') body.scope = scope
        call('/auto', body).then(function () {
          return reload('global')
        }).catch(function (failure) {
          setError(String(failure.message || failure))
        }).then(function () {
          setBusy('')
        })
      }

      function namesOf(row) {
        const names = Array.isArray(row.names) ? row.names : []
        const base = names.join('、')
        if (row.hidden <= names.length) return base
        return base + ' 等 ' + row.hidden + ' 个'
      }

      function openSession(row) {
        store.pending = null
        setOpen(true, {
          workspaceId: view.target.workspaceId,
          path: view.target.path,
          displayTitle: row.title || row.id,
          sessionId: row.id,
        })
        setLevel('session')
      }

      function checkNow() {
        if (busyUpd) return
        setBusyUpd(true)
        setStatus('检查中…')
        call('/update').then(function (next) {
          setData(function (previous) {
            return previous === null ? previous : { ...previous, update: next.update }
          })
          setStatus(next.update.hasNew ? '发现新版本 v' + next.update.remote : '已经是最新版本')
        }).catch(function (failure) {
          setStatus('检查失败：' + String(failure.message || failure))
        }).then(function () { setBusyUpd(false) })
      }

      function installNow() {
        if (busyUpd) return
        setBusyUpd(true)
        setStatus('正在下载、校验并替换…')
        call('/update', {}).then(function (next) {
          setStatus('已更新到 v' + next.version + '，重启 DSH 后生效')
        }).catch(function (failure) {
          setStatus('更新失败：' + String(failure.message || failure))
        }).then(function () { setBusyUpd(false) })
      }

      function bulkButtons() {
        return [
          h('button', {
            key: 'bulk-all',
            className: 'ss-mini',
            disabled: busy !== '',
            title: '把整个工作区全部开启（含以后新装的技能）',
            onClick: function () { bulkZone('all') },
          }, '全开'),
          h('button', {
            key: 'bulk-none',
            className: 'ss-mini',
            disabled: busy !== '',
            title: '把整个工作区全部关闭，以后新装的技能也默认关闭',
            onClick: function () { bulkZone('none') },
          }, '全关'),
        ]
      }

      function judgeRow() {
        if (data === null) return null
        var judgeBusy = busy !== ''
        if (level === 'list') {
          return h('div', { className: 'ss-judgerow' },
            h('span', null, '这些会话默认跟随本工作区'),
            bulkButtons(),
          )
        }
        if (level === 'global') {
          var scope = data.autoJudgeScope === 'workspace' ? 'workspace' : 'session'
          return h('div', { className: 'ss-judgerow' },
            h('label', { className: 'ss-inline' },
              h('input', {
                type: 'checkbox',
                checked: data.autoJudge !== false,
                disabled: judgeBusy,
                onChange: function (event) { setAutoJudge(event.target.checked, scope) },
              }),
              h('span', null, '自动判断'),
            ),
            h('span', { className: 'ss-judgesep' }, '判到'),
            h('button', {
              className: 'ss-scopebtn' + (scope === 'session' ? ' on' : ''),
              disabled: judgeBusy,
              title: '每个会话各判一次',
              onClick: function () { setAutoJudge(true, 'session') },
            }, '本会话'),
            h('button', {
              className: 'ss-scopebtn' + (scope === 'workspace' ? ' on' : ''),
              disabled: judgeBusy,
              title: '每个工作区判一次，该区所有会话共享',
              onClick: function () { setAutoJudge(true, 'workspace') },
            }, '本工作区'),
          )
        }
        if (level === 'workspace') {
          var ws = data.workspaceAuto || {}
          return h('div', { className: 'ss-judgerow' },
            h('span', null, '自动判断：' + (ws.judged
              ? '已判过，隐藏了 ' + ((ws.names || []).length) + ' 个'
              : '还没判（本工作区出现第一次工具调用后自动判）')),
            h('button', {
              className: 'ss-mini',
              disabled: judgeBusy,
              title: '忘掉这次判定，下一次请求重新判断',
              onClick: function () { rejudge('', view.target.workspaceId || (data && data.workspaceId) || '') },
            }, '重新判断'),
            bulkButtons(),
          )
        }
        if (level === 'session') {
          var own = data.auto || {}
          return h('div', { className: 'ss-judgerow' },
            h('span', null, '自动判断：' + (own.judged
              ? '已判过，隐藏了 ' + ((own.names || []).length) + ' 个'
              : '还没判（本会话出现第一次工具调用后自动判）')),
            h('button', {
              className: 'ss-mini',
              disabled: judgeBusy,
              title: '忘掉这次判定，下一次请求重新判断',
              onClick: function () { rejudge(view.target.sessionId || '', view.target.workspaceId || '') },
            }, '重新判断'),
          )
        }
        return null
      }

      return h('div', { className: 'ss-backdrop', onMouseDown: function (event) {
        if (event.target === event.currentTarget) setOpen(false)
      } },
      h('div', { className: 'ss-card', role: 'dialog', 'aria-label': 'skill使用范围控制器' },
        h('div', { className: 'ss-head' },
          h('div', null,
            h('div', { className: 'ss-title' }, 'skill使用范围控制器'),
            h('div', { className: 'ss-sub' }, (view.target.displayTitle || '工作区')
              + (view.target.path ? ' · ' + view.target.path : '')
              + (view.target.sessionId ? ' · 单个会话' : '')),
          ),
          h('button', { className: 'ss-x', title: '关闭', onClick: function () { setOpen(false) } }, '×'),
        ),
        h('div', { className: 'ss-tabs' },
          h('button', {
            className: 'ss-tab' + (level === 'global' ? ' on' : ''),
            onClick: function () { goTo('global') },
          }, '全局默认'),
          h('button', {
            className: 'ss-tab' + (level === 'workspace' ? ' on' : ''),
            disabled: !(view.target.workspaceId || (data && data.workspaceId)),
            onClick: function () { goTo('workspace') },
          }, '本工作区'),
          view.target.sessionId
            ? h('button', {
              className: 'ss-tab' + (level === 'session' ? ' on' : ''),
              onClick: function () { setLevel('session') },
            }, '仅本会话')
            : null,
          fromSession ? null : h('button', {
            className: 'ss-tab' + (level === 'list' ? ' on' : ''),
            disabled: !(view.target.workspaceId || (data && data.workspaceId)),
            onClick: function () { goTo('list') },
          }, '区内会话'),
          level === 'session'
            ? h('button', { className: 'ss-back', onClick: function () { goTo('list') } }, '← 返回区内会话')
            : null,
        ),
        judgeRow(),
        h('div', { className: 'ss-search' },
          h('input', {
            value: level === 'list' ? sFilter : filter,
            placeholder: level === 'list' ? '筛选会话标题或 id…' : '筛选技能名或描述…',
            onChange: function (event) {
              if (level === 'list') setSFilter(event.target.value)
              else setFilter(event.target.value)
            },
          }),
          h('span', { className: 'ss-count' }, level === 'list'
            ? (sessions === null ? '读取中…' : (shownSessions.length + ' / ' + sessions.sessions.length + ' 个'))
            : (data === null ? '读取中…' : (shown.length + ' / ' + items.length + ' 个'))),
        ),
        level === 'list'
          ? h('div', { className: 'ss-list' },
            sessErr !== '' ? h('div', { className: 'ss-empty ss-err' }, sessErr) : null,
            sessions === null && sessErr === '' ? h('div', { className: 'ss-empty' }, '正在读取会话…') : null,
            sessions !== null && sessions.sessions.length === 0 ? h('div', { className: 'ss-empty' }, '这个工作区还没有会话') : null,
            sessions === null ? null : shownSessions.map(function (row) {
              const own = row.level === 'session'
              return h('div', { className: 'ss-sess' + (own ? '' : ' off'), key: row.id },
                h('div', { className: 't', onClick: function () { openSession(row) } },
                  h('b', null, row.title || '（未命名会话）'),
                  h('span', null, row.id.slice(0, 18) + '… · '
                    + (row.hidden === 0 ? '不隐藏技能' : '隐藏 ' + namesOf(row))
                    + (row.misjudge > 0 ? ' · ' + row.misjudge + ' 次自动误判' : '')
                    + (row.feedback > 0 ? ' · ' + row.feedback + ' 条反馈' : '')),
                ),
                h('label', {
                  className: 'ss-sw',
                  title: own ? '单独设置：点一下改回跟随工作区' : '跟随工作区：点一下改为单独设置',
                },
                  h('input', {
                    type: 'checkbox',
                    checked: own,
                    onChange: function (event) { setMode(row.id, row.title || '', event.target.checked) },
                  }),
                  h('i', null),
                  h('em', null, '单独设置'),
                ),
                h('button', {
                  disabled: busy !== '' || !own,
                  onClick: function () { bulkSet(row.id, 'all') },
                }, '全开'),
                h('button', {
                  disabled: busy !== '' || !own,
                  onClick: function () { bulkSet(row.id, 'none') },
                }, '全关'),
              )
            }),
            stale.length === 0 ? null : h('div', { className: 'ss-stale' },
              h('span', null, stale.length + ' 条记录对应的会话已不存在（' +
                stale.reduce(function (sum, row) { return sum + row.hidden }, 0) + ' 项隐藏设置）'),
              h('button', { disabled: busy !== '', onClick: cleanStale }, busy === 'clean' ? '清理中…' : '清理'),
            ),
          )
          : null,
        level === 'list' || feedback.length === 0 ? null : h('div', { className: 'ss-fb' },
          h('div', { className: 'ss-fbhead' }, '模型反馈（' + feedback.length + '）'),
          feedback.map(function (item) {
            return h('div', { className: 'ss-fbrow', key: item.at + item.skill },
              h('b', null, item.skill),
              h('span', { className: 'ss-fbwhy' }, item.why || '（未说明原因）'),
              h('button', {
                disabled: busy !== '',
                onClick: function () { enableFeedback(item) },
              }, '开启'),
              h('button', {
                disabled: busy !== '',
                onClick: function () { dismissFeedback(item) },
              }, '忽略'),
            )
          }),
        ),
        level === 'list' ? null : h('div', { className: 'ss-list' },
          error !== '' ? h('div', { className: 'ss-empty ss-err' }, error) : null,
          data === null && error === '' ? h('div', { className: 'ss-empty' }, '正在读取技能列表…') : null,
          data !== null && shown.length === 0 ? h('div', { className: 'ss-empty' }, '没有匹配的技能') : null,
          shown.map(function (skill) {
            return h('label', { className: 'ss-row' + (skill.disabled ? ' off' : ''), key: skill.name },
              h('input', {
                type: 'checkbox',
                checked: !skill.disabled,
                disabled: busy !== '',
                onChange: function () { toggle(skill) },
              }),
              h('div', { className: 'ss-body' },
                h('div', { className: 'ss-name' },
                  skill.name,
                  skill.source ? h('span', { className: 'ss-pill' }, skill.source) : null,
                  skill.disabled ? h('span', { className: 'ss-pill hidden' }, '已隐藏') : null,
                  skill.disabled && skill.known === false ? h('span', { className: 'ss-pill' }, '已不存在') : null,
                ),
                h('div', { className: 'ss-desc' }, skill.description || '（无描述）'),
              ),
            )
          }),
        ),
        h('div', { className: 'ss-foot' },
          h('span', null, 'v' + (data && data.version ? data.version : VERSION)),
          h('span', null, hiddenCount > 0 ? '本项目前隐藏了 ' + hiddenCount + ' 个技能' : '本项目前没有隐藏任何技能'),
          h('span', { className: 'grow' }),
          status !== '' ? h('span', { className: 'ss-status' }, status) : null,
          data !== null && data.update && data.update.hasNew
            ? h('button', { className: 'ss-upd on', disabled: busyUpd, onClick: installNow }, busyUpd ? '更新中…' : '更新到 v' + data.update.remote)
            : h('button', { className: 'ss-upd', disabled: busyUpd, onClick: checkNow }, busyUpd ? '检查中…' : '检查更新'),
          h('span', null, 'By Eutha & 大肥鱼施工队'),
        ),
      ))
    }

    var inject = ['contextMenus', 'slots']

    // Three stacked rules — same visual weight as the built-in menu icons.
    function ManageIcon() {
      return h('svg', {
        width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round',
        'aria-hidden': 'true',
      },
        h('path', { d: 'M2.75 4.25h10.5' }),
        h('path', { d: 'M2.75 8h10.5' }),
        h('path', { d: 'M2.75 11.75h10.5' }),
      )
    }

    function apply(ctx) {
      beacon('/client-ping', { version: VERSION })
      ensureStyle()

      ctx.effect(function () {
        return safe('menu', function () { return ctx.contextMenus.register({
          id: 'dsh-skill-scope.open',
          target: 'workspace',
          order: 200,
          resolve: function (target) {
            return [{
              id: 'open',
              label: '管理技能使用情况',
              icon: { key: 'dsh-skill-scope.manage' },
              run: function () {
                beacon('/client-open', { from: 'workspace' })
                setOpen(true, {
                  workspaceId: target.workspaceId,
                  path: target.path,
                  displayTitle: target.displayTitle,
                })
              },
            }]
          },
        })
      }) }, 'skill-scope: workspace menu')

      ctx.effect(function () {
        return ctx.slots.inject('contextMenu.icon', function* () {
          yield ctx.slots.register({ name: 'contextMenu.icon', key: 'dsh-skill-scope.manage' }, ManageIcon)
        })
      }, 'skill-scope: menu icon')

      ctx.slots.inject('shell.overlay', function* () {
        yield ctx.slots.register({
          name: 'shell.overlay',
          id: 'dsh-skill-scope.panel',
          registrant: 'dsh-skill-scope',
          inject: function () { return {} },
        }, ScopePanel)
      })
    }

    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
})
