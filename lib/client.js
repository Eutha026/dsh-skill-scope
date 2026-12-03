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
    var React = require('react')
    var R = React && React.createElement ? React : React.default
    var h = R.createElement

    var VERSION = '0.1.4'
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
      store = { open: open, target: open ? target : null }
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
        '.ss-card{width:min(760px,100%);max-height:82vh;display:flex;flex-direction:column;background:#1e1f22;color:#e6e8eb;border:1px solid #33363b;border-radius:12px;box-shadow:0 24px 60px rgba(0,0,0,.5);font:13px/1.5 system-ui,"Microsoft YaHei",sans-serif;overflow:hidden}',
        '.ss-head{display:flex;align-items:flex-start;gap:12px;padding:14px 16px;border-bottom:1px solid #2e3136;background:#232428}',
        '.ss-title{font-size:15px;font-weight:600}',
        '.ss-sub{color:#8b929c;font-size:12px;margin-top:2px;word-break:break-all}',
        '.ss-x{margin-left:auto;background:transparent;border:0;color:#9aa2ad;font-size:18px;cursor:pointer;line-height:1;padding:2px 4px;border-radius:6px}',
        '.ss-x:hover{background:#33363b;color:#fff}',
        '.ss-tabs{display:flex;gap:6px;padding:10px 16px;border-bottom:1px solid #2e3136;background:#202124}',
        '.ss-tab{background:#26282c;border:1px solid #34373c;color:#b9c0c9;border-radius:999px;padding:4px 12px;font-size:12px;cursor:pointer}',
        '.ss-tab.on{background:#2f6feb;border-color:#2f6feb;color:#fff}',
        '.ss-tab:disabled{opacity:.5;cursor:default}',
        '.ss-note{padding:8px 16px;color:#8b929c;font-size:12px;border-bottom:1px solid #26282c}',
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
      return fetch('/dsh-skill-scope' + route, init).then(function (response) {
        return response.json().then(function (data) {
          if (!response.ok || data.ok === false) throw new Error(data.error || ('HTTP ' + response.status))
          return data
        })
      })
    }

    function queryOf(target) {
      return new URLSearchParams({
        workspaceId: target.workspaceId || '',
        sessionId: target.sessionId || '',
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
      var levelState = React.useState('workspace')
      var level = levelState[0]
      var setLevel = levelState[1]
      var statusState = React.useState('')
      var status = statusState[0]
      var setStatus = statusState[1]
      var busyUpdState = React.useState(false)
      var busyUpd = busyUpdState[0]
      var setBusyUpd = busyUpdState[1]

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
        call('/state?' + queryOf(view.target)).then(function (next) {
          if (!alive) return
          setData(next)
          setLevel(levelOf(next, view.target))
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

      if (!view.open) return null

      function reload(nextLevel) {
        return call('/state?' + queryOf(view.target)).then(function (next) {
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

      return h('div', { className: 'ss-backdrop', onMouseDown: function (event) {
        if (event.target === event.currentTarget) setOpen(false)
      } },
      h('div', { className: 'ss-card', role: 'dialog', 'aria-label': '技能使用范围' },
        h('div', { className: 'ss-head' },
          h('div', null,
            h('div', { className: 'ss-title' }, '技能使用范围'),
            h('div', { className: 'ss-sub' }, (view.target.displayTitle || '工作区')
              + (view.target.path ? ' · ' + view.target.path : '')
              + (view.target.sessionId ? ' · 单个会话' : '')),
          ),
          h('button', { className: 'ss-x', title: '关闭', onClick: function () { setOpen(false) } }, '×'),
        ),
        h('div', { className: 'ss-tabs' },
          view.target.sessionId
            ? h('button', {
              className: 'ss-tab' + (level === 'session' ? ' on' : ''),
              onClick: function () { setLevel('session') },
            }, '仅本会话')
            : null,
          h('button', {
            className: 'ss-tab' + (level === 'workspace' ? ' on' : ''),
            disabled: !(view.target.workspaceId || (data && data.workspaceId)),
            onClick: function () { setLevel('workspace') },
          }, '本工作区'),
          h('button', {
            className: 'ss-tab' + (level === 'global' ? ' on' : ''),
            onClick: function () { setLevel('global') },
          }, '全局默认'),
        ),
        h('div', { className: 'ss-note' }, level === 'session'
          ? '只影响当前这一个会话，工作区的其他会话不受影响。改动立即生效。'
          : level === 'workspace'
            ? '只影响这一个工作区；新工作区默认沿用全局设置。改动立即生效，下一次模型请求就开始按新规则执行。'
            : '影响所有没有单独设置过的工作区与会话。改动立即生效。'),
        h('div', { className: 'ss-search' },
          h('input', {
            value: filter,
            placeholder: '筛选技能名或描述…',
            onChange: function (event) { setFilter(event.target.value) },
          }),
          h('span', { className: 'ss-count' }, data === null ? '读取中…' : (shown.length + ' / ' + items.length + ' 个')),
        ),
        h('div', { className: 'ss-list' },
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

    function apply(ctx) {
      ensureStyle()

      ctx.effect(function () {
        return ctx.contextMenus.register({
          id: 'dsh-skill-scope.open',
          target: 'workspace',
          order: 200,
          resolve: function (target) {
            return [{
              id: 'open',
              label: '管理技能使用情况',
              run: function () {
                setOpen(true, {
                  workspaceId: target.workspaceId,
                  path: target.path,
                  displayTitle: target.displayTitle,
                })
              },
            }]
          },
        })
      }, 'skill-scope: workspace menu')

      ctx.effect(function () {
        return ctx.contextMenus.register({
          id: 'dsh-skill-scope.open-session',
          target: 'session',
          order: 200,
          resolve: function (target) {
            return [{
              id: 'open',
              label: '管理技能使用情况',
              run: function () {
                setOpen(true, {
                  workspaceId: '',
                  sessionId: target.sessionId,
                  path: '',
                  displayTitle: target.displayTitle,
                })
              },
            }]
          },
        })
      }, 'skill-scope: session menu')

      ctx.effect(function () {
        return ctx.slots.inject('shell.overlay', function () {
          return ctx.slots.register({
            name: 'shell.overlay',
            id: 'dsh-skill-scope.panel',
            registrant: 'dsh-skill-scope',
          }, ScopePanel)
        })
      }, 'skill-scope: settings overlay')
    }

    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
})
