/**
 * Pure helpers behind the automatic per-session judgement.
 *
 * The host decides *when* to judge; this module only decides what to ask and
 * how to read the answer, so both halves stay testable without a model.
 *
 * @module dsh-skill-scope/auto
 */

/** Upper bound on how many skills one judgement may hide. */
export const AUTO_MAX = 15

/**
 * Skills the judge must never touch: DSH's own plumbing (dsh-*) plus the
 * everyday engineering tools. Hiding these breaks the workflow far more often
 * than it saves tokens.
 */
export const PROTECTED = new Set([
  'github',
  'code-review',
  'token-efficient-dev',
  'skillcreator',
  'office',
  'office-docx',
  'office-pptx',
  'office-xlsx',
  'find-skills',
])

/** @param {string} name */
export function isProtected(name) {
  const text = String(name ?? '')
  return text.startsWith('dsh-') || PROTECTED.has(text)
}

/** How many skills the judge is shown at most (the pool, not the verdict). */
export const AUTO_POOL = 70

/** How much of one skill description the judge sees. */
const DESC_LIMIT = 110

/**
 * Pick the skills worth showing to the judge: everything manageable, without
 * the plugin's own bundled skills (they are never hidden) and without the
 * stubs the plugin itself injects.
 *
 * @param {object[]} skills - live catalog entries.
 * @returns {{ name: string, description: string }[]} sorted, capped pool.
 */
export function pickAutoCandidates(skills) {
  const seen = new Set()
  const out = []
  for (const skill of skills ?? []) {
    if (skill === null || typeof skill !== 'object') continue
    if (skill.source === 'bundled') continue
    if (skill.provider === 'skill-scope') continue
    const name = typeof skill.name === 'string' ? skill.name.trim() : ''
    if (name === '' || seen.has(name)) continue
    if (isProtected(name)) continue
    seen.add(name)
    const raw = typeof skill.description === 'string' ? skill.description : ''
    const description = raw.length > DESC_LIMIT ? raw.slice(0, DESC_LIMIT) + '…' : raw
    out.push({ name, description })
  }
  out.sort((a, b) => a.name.localeCompare(b.name))
  return out.slice(0, AUTO_POOL)
}

/**
 * Build the one-shot prompt. Kept deliberately terse: this call happens once
 * per session, but it still costs tokens.
 *
 * @param {object} input
 * @param {string} [input.sessionTitle]
 * @param {string[]} [input.userTexts] - the first and latest user messages.
 * @param {string[]} [input.toolNames] - tools the session already called.
 * @param {{ name: string, description: string }[]} input.candidates
 * @returns {{ system: string, messages: object[] }}
 */
export function buildJudgePrompt({ sessionTitle = '', workspaceTitle = '', workspacePath = '', siblingTitles = [], userTexts = [], toolNames = [], candidates = [] } = {}) {
  const system = [
    '你是工作区技能路由判断器。判断依据是工作区名、同工作区其它会话的标题、本会话标题与',
    '用户消息、已调用过的工具，以及技能清单。**工作区开关默认对所有会话生效，个别会话可单独设置**，',
    '所以判断时要把整个工作区的用途放在心上，而不是只看眼前这一条会话。',
    '',
    '规则：',
    '1. 只输出一个 JSON 数组，不要解释，不要 markdown 代码块。',
    '2. 元素必须是清单里出现过的 name 原文，不要改写、不要编造。',
    '3. 只关“明显用不上”的：与本会话主题无关，且从工具与消息里看不出会被用到。',
    '4. 拿不准的不关；只有当整个工作区都看不出会用到时才关，一般工作区可关 3–10 个。',
    '5. 工作区里只要有一条会话在做某类工作（例如有会话在写 Illustrator 脚本），该类技能就必须保留。',
    '6. 通用工程类技能（如 code-review、github、office、token-efficient-dev）只有明显无关时才关。',
    '7. 最多 ' + AUTO_MAX + ' 个；若没有可关的，输出 []。',
  ].join('\n')

  const lines = []
  if (workspaceTitle !== '' || workspacePath !== '') {
    lines.push('工作区：' + (workspaceTitle || workspacePath) + (workspacePath && workspaceTitle ? '（' + workspacePath + '）' : ''))
  }
  if (siblingTitles.length > 0) {
    lines.push('同工作区的其它会话：')
    for (const title of siblingTitles.slice(0, 8)) {
      const one = String(title ?? '').replace(/\s+/g, ' ').trim()
      if (one !== '') lines.push('- ' + (one.length > 80 ? one.slice(0, 80) + '…' : one))
    }
  }
  if (sessionTitle !== '') lines.push('本会话标题：' + sessionTitle)
  if (userTexts.length > 0) {
    lines.push('用户消息：')
    for (const text of userTexts) {
      const one = String(text ?? '').replace(/\s+/g, ' ').trim()
      if (one === '') continue
      lines.push('- ' + (one.length > 400 ? one.slice(0, 400) + '…' : one))
    }
  }
  if (toolNames.length > 0) lines.push('已调用的工具：' + toolNames.join(', '))
  lines.push('')
  lines.push('技能清单（name — 描述）：')
  for (const item of candidates) {
    lines.push(item.name + ' — ' + item.description)
  }
  lines.push('')
  lines.push('请输出要关闭的技能名数组。')

  return {
    system,
    messages: [{ role: 'user', content: [{ type: 'text', text: lines.join('\n') }] }],
  }
}

/**
 * Read the verdict out of a model reply. Tolerates code fences and surrounding
 * prose; anything unparsable yields an empty list (the host then records the
 * judgement as "nothing hidden", which is the safe outcome).
 *
 * @param {string} text
 * @returns {string[]} unique skill names in the order the model gave them.
 */
export function parseJudgeReply(text) {
  const raw = typeof text === 'string' ? text : ''
  if (raw.trim() === '') return []
  const start = raw.indexOf('[')
  const end = raw.lastIndexOf(']')
  if (start === -1 || end === -1 || end <= start) return []
  let parsed
  try {
    parsed = JSON.parse(raw.slice(start, end + 1))
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  const seen = new Set()
  const out = []
  for (const item of parsed) {
    if (typeof item !== 'string') continue
    const name = item.trim()
    if (name === '' || seen.has(name)) continue
    seen.add(name)
    out.push(name)
  }
  return out
}

/**
 * Narrow a verdict to names the catalog actually offered, keeping the model's
 * order and the per-session cap.
 *
 * @param {string[]} verdict
 * @param {{ name: string }[]} pool
 * @param {number} [limit]
 * @returns {string[]}
 */
export function acceptVerdict(verdict, pool, limit = AUTO_MAX) {
  const allowed = new Set((pool ?? []).map(item => item.name))
  const out = []
  for (const name of verdict ?? []) {
    if (!allowed.has(name) || out.includes(name)) continue
    out.push(name)
    if (out.length >= limit) break
  }
  return out
}

/**
 * Collect the few facts the judge needs from a session's event log.
 *
 * @param {object[]} events - `session.snapshotEvents()` output.
 * @returns {{ toolNames: string[], userTexts: string[], toolCalls: number }}
 */
export function readSessionFacts(events) {
  const toolNames = []
  const userTexts = []
  let toolCalls = 0
  for (const event of events ?? []) {
    if (event === null || typeof event !== 'object') continue
    if (event.type === 'tool/call') {
      toolCalls += 1
      const name = event.data?.name ?? event.data?.toolName ?? event.name
      if (typeof name === 'string' && name !== '' && !toolNames.includes(name)) toolNames.push(name)
      continue
    }
    if (event.type === 'user/message') {
      const text = textOf(event.data?.content ?? event.data?.message?.content)
      if (text !== '') userTexts.push(text)
    }
  }
  return {
    toolNames: toolNames.slice(0, 24),
    userTexts: userTexts.length === 0 ? [] : [userTexts[0], userTexts[userTexts.length - 1]],
    toolCalls,
  }
}

/**
 * Flatten a message content array into plain text.
 * @param {unknown} content
 * @returns {string}
 */
function textOf(content) {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text)
    }
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim()
}
