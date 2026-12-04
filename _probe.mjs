process.env.DSH_SKILL_SCOPE_HOME = 'C:/Users/yanzh/.dsh/skill-scope'
const plugin = await import('./lib/index.js')
const reg = []
const ctx = {
  inject(deps, f) {
    console.log('inject', JSON.stringify(deps))
    f({ workspaceRegistry: { list: () => [] } })
  },
  effect(fn) { const d = fn(); console.log('effect ran, disposer', typeof d); return d },
  skills: { registerProvider(create) { const p = create({ invalidate() {} }); console.log('provider', p.name); return () => {} } },
  webServer: { register(def) { console.log('route', def.kind, def.path); return () => {} } },
  logger: { info: (...a) => console.log('info', ...a), warn: (...a) => console.log('warn', ...a) },
}
plugin.apply(ctx)
console.log('apply ok')
