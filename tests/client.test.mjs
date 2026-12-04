/**
 * Client-half smoke test: loads the CEP-style bundle under a fake ModuleLoader
 * and verifies it registers the workspace menu row and the settings overlay.
 *
 * Run: node tests/client.test.mjs
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

let passed = 0
const failures = []
function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log('  ok  ' + name)
  } catch (error) {
    failures.push(name)
    console.log('  FAIL ' + name + ' :: ' + (error && error.message))
  }
}

/** Minimal React stub: enough for module load and hook calls. */
const react = {
  createElement(type, props, ...children) {
    return { type, props: props || {}, children }
  },
  useState(initial) {
    this.__slot = (this.__slot || 0) + 1
    return [typeof initial === 'function' ? initial() : initial, function () {}]
  },
  useEffect() {},
  default: null,
}
react.default = react

const styles = []
const appends = []
globalThis.document = {
  getElementById: () => null,
  createElement: () => ({ id: '', textContent: '' }),
  head: { appendChild: node => appends.push(node) },
}
globalThis.window = {}

let loaded
globalThis.window.__ModuleLoader__ = {
  load(definition) {
    loaded = definition
  },
}

const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
// Evaluate the bundle the way the web shell does: one global, one factory arg.
new Function('window', 'document', source)(globalThis.window, globalThis.document)

console.log('[1] bundle contract')
check('bundle id matches the package name', () => {
  assert.equal(loaded.id, 'dsh-skill-scope')
})
const moduleExports = loaded.factory(specifier => {
  assert.equal(specifier, 'react')
  return react
})
check('exports apply and inject', () => {
  assert.equal(typeof moduleExports.apply, 'function')
  assert.deepEqual(moduleExports.inject, ['contextMenus', 'slots'])
})

console.log('[2] registrations')
const menus = []
const slots = []
const injected = []
const ctx = {
  effect(fn) { return fn() },
  contextMenus: { register: contribution => { menus.push(contribution); return () => {} } },
  slots: {
    inject(name, factory) {
      injected.push(name)
      const produced = factory()
      // A slot injector may be a generator that yields registrations.
      if (produced && typeof produced.next === 'function') {
        let step = produced.next()
        while (step.done !== true) step = produced.next()
        return () => {}
      }
      return produced
    },
    register: (definition, component) => { slots.push({ definition, component }); return () => {} },
  },
}
moduleExports.apply(ctx)

check('stylesheet is injected exactly once by apply', () => {
  assert.equal(appends.length, 1)
  assert.ok(appends[0].textContent.includes('.ss-backdrop'))
})
check('workspace and session menu contributions at order 200', () => {
  assert.equal(menus.length, 2)
  var workspaceMenu = menus.find(entry => entry.target === 'workspace')
  var sessionMenu = menus.find(entry => entry.target === 'session')
  assert.equal(workspaceMenu.id, 'dsh-skill-scope.open')
  assert.equal(workspaceMenu.order, 200)
  assert.equal(sessionMenu.id, 'dsh-skill-scope.open-session')
  assert.equal(sessionMenu.order, 200)
  assert.equal(sessionMenu.resolve({ sessionId: 's1', displayTitle: 'S' })[0].label, '管理技能使用情况')
})
check('menu resolves to the documented label', () => {
  const actions = menus.find(entry => entry.target === 'workspace').resolve({ workspaceId: 'w1', path: 'D:/w', displayTitle: 'W' })
  assert.equal(actions.length, 1)
  assert.equal(actions[0].label, '管理技能使用情况')
  assert.equal(typeof actions[0].run, 'function')
  actions[0].run()
})
check('overlay is injected into shell.overlay', () => {
  assert.deepEqual(injected, ['shell.overlay'])
  assert.equal(slots.length, 1)
  assert.equal(slots[0].definition.name, 'shell.overlay')
  assert.equal(slots[0].definition.id, 'dsh-skill-scope.panel')
  assert.equal(typeof slots[0].component, 'function')
})

console.log('')
if (failures.length > 0) {
  console.log('FAILED ' + failures.length)
  process.exitCode = 1
} else {
  console.log('ALL PASS (' + passed + ')')
}
