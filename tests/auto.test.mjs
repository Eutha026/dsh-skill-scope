/**
 * Pure-logic tests for the automatic judgement helpers (no model, no host).
 * Run: node tests/auto.test.mjs
 */
import assert from 'node:assert/strict'
import {
  AUTO_MAX,
  acceptVerdict,
  buildJudgePrompt,
  parseJudgeReply,
  pickAutoCandidates,
  readSessionFacts,
} from '../lib/auto.js'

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

const SKILLS = [
  { name: 'zeta', description: 'Zed', source: 'user-dsh' },
  { name: 'alpha', description: 'A'.repeat(300), source: 'user-dsh' },
  { name: 'gamma', description: 'Bundled', source: 'bundled' },
  { name: 'alpha', description: 'duplicate', source: 'user-dsh' },
  { name: 'stub', description: 'hidden', source: 'runtime', provider: 'skill-scope' },
  { name: '', description: 'nameless', source: 'user-dsh' },
  null,
]

console.log('[1] candidates')
test('bundled skills, stubs and duplicates are dropped', () => {
  const pool = pickAutoCandidates(SKILLS)
  assert.deepEqual(pool.map(item => item.name), ['alpha', 'zeta'])
})

test('long descriptions are trimmed', () => {
  const pool = pickAutoCandidates(SKILLS)
  const alpha = pool.find(item => item.name === 'alpha')
  assert.ok(alpha.description.length <= 112, 'description should be clipped')
  assert.ok(alpha.description.endsWith('…'))
})

test('DSH plumbing and everyday tools are never candidates', () => {
  const picked = pickAutoCandidates([
    { name: 'dsh-doc', description: 'D' },
    { name: 'dsh-plugin-studio', description: 'P' },
    { name: 'github', description: 'G' },
    { name: 'office-xlsx', description: 'O' },
    { name: 'image-tracer', description: 'I' },
  ])
  assert.deepEqual(picked.map(item => item.name), ['image-tracer'])
})

console.log('[2] prompt')
test('the prompt lists every candidate and asks for JSON only', () => {
  const prompt = buildJudgePrompt({
    sessionTitle: '描摹矢量图',
    workspaceTitle: '主工作区',
    workspacePath: 'D:/work',
    siblingTitles: ['更好的旋转面板'],
    userTexts: ['把这几个图标矢量化', '再导出 SVG'],
    toolNames: ['read', 'write'],
    candidates: [{ name: 'alpha', description: 'A' }, { name: 'zeta', description: 'Z' }],
  })
  assert.match(prompt.system, /JSON 数组/)
  assert.match(prompt.system, new RegExp(String(AUTO_MAX)))
  const text = prompt.messages[0].content[0].text
  assert.match(text, /本会话标题：描摹矢量图/)
  assert.match(text, /工作区：主工作区（D:\/work）/)
  assert.match(text, /更好的旋转面板/)
  assert.match(prompt.system, /整个工作区/)
  assert.match(text, /已调用的工具：read, write/)
  assert.match(text, /alpha — A/)
  assert.match(text, /zeta — Z/)
})

test('empty context still yields a usable prompt', () => {
  const prompt = buildJudgePrompt({ candidates: [] })
  assert.equal(prompt.messages[0].content[0].type, 'text')
  assert.ok(prompt.messages[0].content[0].text.includes('请输出要关闭的技能名数组'))
})

console.log('[3] reply parsing')
test('plain arrays parse', () => {
  assert.deepEqual(parseJudgeReply('["alpha","zeta"]'), ['alpha', 'zeta'])
})

test('code fences and prose are tolerated', () => {
  assert.deepEqual(parseJudgeReply('判断如下：\n```json\n["alpha"]\n```\n以上。'), ['alpha'])
})

test('garbage yields an empty list', () => {
  assert.deepEqual(parseJudgeReply('我无法判断'), [])
  assert.deepEqual(parseJudgeReply('[]'), [])
  assert.deepEqual(parseJudgeReply('[not json]'), [])
  assert.deepEqual(parseJudgeReply(''), [])
})

test('duplicates and non-strings are dropped', () => {
  assert.deepEqual(parseJudgeReply('["alpha", "alpha", 3, null, "zeta"]'), ['alpha', 'zeta'])
})

console.log('[4] verdict narrowing')
test('unknown names are ignored and the cap holds', () => {
  const pool = Array.from({ length: 30 }, (_, index) => ({ name: 's' + index }))
  const verdict = pool.map(item => item.name).concat(['ghost'])
  const accepted = acceptVerdict(verdict, pool)
  assert.equal(accepted.length, AUTO_MAX)
  assert.equal(accepted.includes('ghost'), false)
})

console.log('[5] session facts')
test('tool calls and first/last user texts are read', () => {
  const facts = readSessionFacts([
    { type: 'user/message', data: { content: [{ type: 'text', text: 'first' }] } },
    { type: 'tool/call', data: { name: 'read' } },
    { type: 'assistant/message', data: {} },
    { type: 'tool/call', data: { name: 'write' } },
    { type: 'tool/call', data: { name: 'read' } },
    { type: 'user/message', data: { content: [{ type: 'text', text: 'last' }] } },
  ])
  assert.equal(facts.toolCalls, 3)
  assert.deepEqual(facts.toolNames, ['read', 'write'])
  assert.deepEqual(facts.userTexts, ['first', 'last'])
})

test('an empty log means "not started yet"', () => {
  const facts = readSessionFacts([])
  assert.equal(facts.toolCalls, 0)
  assert.deepEqual(facts.userTexts, [])
})

console.log('')
if (failures.length > 0) {
  console.log('FAILED ' + failures.length + ' / ' + (passed + failures.length))
  process.exitCode = 1
} else {
  console.log('ALL PASS (' + passed + ')')
}
