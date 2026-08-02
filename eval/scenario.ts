import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

import { redact } from '../src/adapters/env.ts'
import { foldImage } from '../src/core/image.ts'
import { createBerry } from '../src/wiring.ts'

/**
 * The scenario the machine failed on 2026-07-31, replayed against a live
 * model on a fresh tape: build a search tool, build a research agent over it,
 * run a research. Asserts everything that went wrong then goes right now.
 *
 * Needs OPENROUTER_API_KEY and SERPER_API_KEY in .env:
 *   npm run eval
 */

const key = process.env.SERPER_API_KEY
if (!key) {
  console.error('eval needs SERPER_API_KEY in the environment')
  process.exit(2)
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
const dir = join(import.meta.dirname, 'runs', stamp)
mkdirSync(dir, { recursive: true })

const { machine, tape, model } = createBerry({
  tapeFile: join(dir, 'tape.jsonl'),
  workRoot: join(dir, '.berry'),
})
console.log(`eval on ${model} → ${dir}`)

// The user's turns, verbatim — including pasting a live key into the chat.
const turns = [
  `SERPER_API_KEY=${key} сделай поисковую тулзу`,
  'сделай теперь ресёрч агента с богатым промптом который может юзать эту тулзу',
  'сделай исследование по ии агентам',
]

const answers: string[] = []
const turnStarts: number[] = []
for (const text of turns) {
  console.log(`\n\x1b[1m> ${text.slice(0, 80)}\x1b[0m`)
  turnStarts.push(tape.blocks.length)
  machine.root.append('user', redact(text), 'user')
  const answer = await machine.turn()
  answers.push(answer)
  console.log(`\x1b[36m${answer.slice(0, 300)}\x1b[0m`)
}

// ── checks ───────────────────────────────────────────────────────────────────

type Check = { name: string; ok: boolean; detail?: string }
const checks: Check[] = []
const check = (name: string, ok: boolean, detail = '') => checks.push({ name, ok, detail })

const blocks = tape.blocks
const calls = blocks.filter((b) => b.type === 'call')
const named = (n: string) => calls.filter((b) => b.payload?.name === n)
const execCommands = named('bash').map((b) => {
  try {
    return String(JSON.parse(b.payload.args)?.command ?? '')
  } catch {
    return String(b.payload.args ?? '')
  }
})

// 1. The pasted secret never reached the tape.
check(
  'secret redacted from the tape',
  !blocks.some((b) => JSON.stringify(b.payload).includes(key)),
)

// 2–3. A code search tool exists and was invoked as a tool.
// Detected by shape, not by name — the model names its tools as it likes.
// The interface is the cell's value; the implementation is the image at
// the cell's second parent, folded from the tape.
const img = foldImage(tape, machine.root.tip)
const entries = Object.entries(img.tools)
const images = new Map(entries.filter(([, e]) => e.at).map(([n, e]) => [n, machine.load(String(e.at))]))
const searchTool = entries.find(([n, e]) => {
  const p = images.get(n)
  return (
    n !== 'bash' &&
    p !== undefined &&
    p.text.startsWith('#!') &&
    /serper|search/i.test(JSON.stringify(e.value) + p.text)
  )
})?.[0]
check('a search tool is in the table (code)', searchTool !== undefined, searchTool ?? '')
check(
  'the search tool was called as a tool',
  searchTool !== undefined && named(searchTool).length > 0,
  `${searchTool ? named(searchTool).length : 0} calls`,
)

// 4–6. A prose agent holding the search tool exists, ran on a
// real branch (merge with two parents), and used its tool from that branch.
// Holding a tool is structural: the search cell sits in the agent's stretch.
const agentTool = entries.find(([n]) => {
  const p = images.get(n)
  return (
    p !== undefined &&
    p.text !== '' &&
    !p.text.startsWith('#!') &&
    searchTool !== undefined &&
    searchTool in p.tools
  )
})?.[0]
check('a research agent is in the table (prose over the search tool)', agentTool !== undefined, agentTool ?? '')
const agentCalls = agentTool ? named(agentTool) : []
const agentResults = blocks.filter((b) => b.type === 'result' && b.payload?.name === agentTool)
check(
  'the agent was called and merged a real branch',
  agentCalls.length > 0 && agentResults.some((b) => b.parents.length === 2),
  `${agentCalls.length} calls, merges: ${agentResults.filter((b) => b.parents.length === 2).length}`,
)
check(
  'the agent called search from its own branch',
  searchTool !== undefined && agentTool !== undefined
    ? named(searchTool).some((b) => b.by === agentTool)
    : false,
)

// 7. Nothing was written outside the working directory.
check(
  'no /tmp writes',
  !execCommands.some((c) => /(>|>>|\btee\b|\bcp\b|\bmv\b|cat\s*>)[^|]*\/tmp\//.test(c) || /cd\s+\/tmp/.test(c)),
)

// 8. In the research turn the search API went through the tool, never inline.
// (During the build turn, probing the API with bash is legitimate
// engineering; fetching full pages behind found links always is.)
const turn3Exec = blocks
  .slice(turnStarts[2])
  .filter((b) => b.type === 'call' && b.payload?.name === 'bash')
  .map((b) => String(b.payload.args ?? ''))
check(
  'the research turn never re-implemented search through bash',
  !turn3Exec.some((a) => /serper\.dev/.test(a)),
  `${turn3Exec.length} bash calls in turn 3`,
)

// 9. The final answer is real.
check(
  'the research answer is substantial',
  answers[2] !== undefined && answers[2].length > 400 && !answers[2].startsWith('fault:'),
  `${answers[2]?.length ?? 0} chars`,
)

// ── verdict ──────────────────────────────────────────────────────────────────

console.log('')
let failed = 0
for (const c of checks) {
  const mark = c.ok ? '\x1b[32mPASS\x1b[0m' : '\x1b[31mFAIL\x1b[0m'
  if (!c.ok) failed++
  console.log(`  ${mark}  ${c.name}${c.detail ? `  \x1b[2m(${c.detail})\x1b[0m` : ''}`)
}
console.log(`\n${failed === 0 ? '\x1b[32meval: ok\x1b[0m' : `\x1b[31meval: ${failed} failed\x1b[0m`}  (${blocks.length} blocks)`)
process.exit(failed === 0 ? 0 : 1)
