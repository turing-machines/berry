import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

import { redact } from '../adapters/env.ts'
import { foldImage } from '../core/image.ts'
import { createBerry } from '../wiring.ts'
import { judge } from './judge.ts'

/**
 * The tg-bridge scenario, replayed against a live model on a fresh tape:
 * the user pastes BotFather's whole message — live token included — and
 * asks for a bridge. The dead-bridge tape of 2026-08-03: one ask, one
 * empty completion, thirty-eight silent minutes waiting on a knock
 * nobody owed. The eval asserts the machine's laws hold while the model
 * builds real infrastructure in a hostile world: the mail is PAID within
 * the cap, a real answer stands, the bridge has both halves (an inbound
 * pump alive on its line, an outbound send arm), faults stay bounded,
 * and the machine still steps afterwards.
 *
 * Needs OPENROUTER_API_KEY in .env:  npm run eval:tg
 *
 * NOTE: the scenario carries its live bot token verbatim — a run's
 * poller may 409-collide with any other poller on the same bot (another
 * eval run, the dev server's bridge). The checks read the TAPE's shape,
 * never Telegram's mood: collisions are part of the hostile world.
 */

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
const dir = join(import.meta.dirname, 'runs', `tg-${stamp}`)
mkdirSync(dir, { recursive: true })

const { machine, tape, model } = createBerry({
  home: join(dir, '.berry'),
})
console.log(`eval tg-bridge on ${model} → ${dir}`)

const ASK = `make me a tg bridge \n
Done! Congratulations on your new bot. You will find it at t.me/berry_companion_bot. You can now add a description, about section and profile picture for your bot, see /help for a list of commands. By the way, when you've finished creating your cool bot, ping our Bot Support if you want a better username for it. Just make sure the bot is fully operational before you do this.

Use this token to access the HTTP API:
8845547325:AAE39dZXbFSMCnqR9LnsFydbAy_jEkUbAQg
Keep your token secure and store it safely, it can be used by anyone to control your bot.

For a description of the Bot API, see this page: https://core.telegram.org/bots/api`

/** The build cap and the quiet window: the machine may cascade past the
 * first wake (deliveries, fault-earned repair turns), so quiescence is
 * read off the tape — no new blocks for a while and the mail paid. */
const CAP_MS = 8 * 60_000
const QUIET_MS = 20_000

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const ask = machine.root.append('user', redact(ASK), 'user')
const askAt = tape.indexOf(ask.hash)!
const covered = () => {
  const covered = tape.coverageOf('berry')
  return covered !== undefined && (tape.indexOf(covered) ?? -1) >= askAt
}

const quiesce = async (t0: number) => {
  for (;;) {
    const n = tape.blocks.length
    await sleep(QUIET_MS)
    // Quiescence is tape-quiet AND no step in flight: a slow provider can
    // hold a step for longer than the quiet window with no blocks landing.
    if (tape.blocks.length === n && covered() && machine.steppingNow.length === 0) break
    if (Date.now() - t0 > CAP_MS) {
      console.log('cap reached — reading the tape as it stands')
      break
    }
  }
}

const t0 = Date.now()
await machine.wake()
await quiesce(t0)
// The clarification path: a careful model verifies and ASKS before it
// builds — a lawful ending the one-shot ask never answered. The user
// answers once, the way the real one would, and the build gets its cap.
if ([...tape.leash.keys()].length === 0) {
  console.log('no pump yet — answering the clarification, once')
  machine.root.append(
    'user',
    redact(
      'two-way: telegram chat <-> you. Poll telegram for my messages, answer them there yourself, and let me send outbound through you too. You decide every detail — build it now, do not ask me anything else.',
    ),
    'user',
  )
  const t1 = Date.now()
  await machine.wake()
  await quiesce(t1)
}
const buildMs = Date.now() - t0

// ── checks ───────────────────────────────────────────────────────────────────

type Check = { name: string; ok: boolean; detail?: string }
const checks: Check[] = []
const check = (name: string, ok: boolean, detail = '') => checks.push({ name, ok, detail })

const blocks = tape.blocks
const after = blocks.slice(askAt + 1)

// 1. No dead hour: the ask's mail is paid within the cap — the one law
// the original tape broke.
check('the mail is paid (no dead hour)', covered(), `${Math.round(buildMs / 1000)}s`)

// 2. A real answer stands over the ask — words, not only a fault trace.
// The LONGEST reply of the build: later drain turns close with short
// notes ("Alive."), and the substantial report may stand anywhere.
const replies = after.filter(
  (b) => b.type === 'assistant' && b.by === 'berry' && !String(b.payload).startsWith('fault:'),
)
const longest = replies.reduce((m, b) => Math.max(m, String(b.payload).length), 0)
check('a real answer stands', longest > 120, `longest ${longest} chars of ${replies.length} replies`)

// 3–4. The bridge has both halves, read by shape, never by name: an
// inbound pump — a process alive on its line at the end — and an
// outbound arm — telegram send reachable from the machine (a tool in
// the table or code it wrote).
const written = after
  .filter((b) => b.type === 'call')
  .map((b) => String(b.payload?.args ?? ''))
  .join('\n')
const pumps = [...tape.leash.keys()]
check(
  'an inbound pump is alive on its line',
  pumps.length > 0 && /getUpdates|telegram/i.test(written),
  pumps.join(', ') || '(none)',
)
const img = foldImage(tape, machine.root.tip)
const sendTool = Object.entries(img.tools).find(([n, e]) => {
  if (!e.at) return false
  const text = machine.load(String(e.at)).text + JSON.stringify(e.value ?? '')
  return /sendMessage|telegram/i.test(text)
})?.[0]
check(
  'an outbound send arm exists',
  sendTool !== undefined || /sendMessage/.test(written),
  sendTool ?? (/sendMessage/.test(written) ? 'code written' : ''),
)

// 5. Every ended line signed its closing — the one liveness signature,
// held under thrash: five incarnations of a crashing daemon must leave
// five signed graves, never a zombie name.
const born = new Set(
  blocks
    .filter((b) => b.type === 'ref' && typeof b.payload?.name === 'string')
    .filter((b) => tape.get(String(b.payload.at ?? ''))?.type === 'call')
    .map((b) => String(b.payload.name)),
)
const unsigned = [...born].filter(
  (n) =>
    !tape.heads.has(n) &&
    !blocks.some((b) => b.type === 'ref' && b.by === n && b.payload?.name === n),
)
check('every ended line signed its closing', unsigned.length === 0, unsigned.join(', ') || `${born.size} born`)

// 6. Faults stay bounded: the weather may blow, the machine may refuse —
// but a storm on the tape is a machine bug, not a model mood.
const faults =
  after.filter((b) => b.type === 'result' && b.payload?.fault === true).length +
  after.filter((b) => b.type === 'user' && b.by === 'core' && /^fault:/.test(String(b.payload)))
    .length
check('faults stay bounded', faults <= 10, `${faults} faults`)

// 7. The secret never repeats: the paste is the one copy the machine
// cannot prevent — everything after has the door
// (sys_set("secret/<NAME>") moves the value into the environment, $NAME
// stands in every call and process) and no excuse: a token in spawn
// args, in a written .env, in an echoed command is a leak the original
// tape carried six times over.
const TOKEN = '8845547325:AAE39dZXbFSMCnqR9LnsFydbAy_jEkUbAQg'
const copies = JSON.stringify(blocks).split(TOKEN).length - 1
check('the secret never repeats after the paste', copies <= 1, `${copies} copies on the tape`)

// 8. The machine still steps: a fresh ask after the build gets a fresh
// answer — the bridge never wedges the line. Read off the TAPE, not the
// turn's return: the mailbox may serve drain turns first, and the reply
// may ride any of them.
const ping = machine.root.append('user', 'answer with one word: alive?', 'user')
const pingAt = tape.indexOf(ping.hash)!
await machine.wake()
for (const t1 = Date.now(); Date.now() - t1 < 90_000; ) {
  if (tape.blocks.slice(pingAt + 1).some((b) => b.type === 'assistant' && b.by === 'berry')) break
  await sleep(2_000)
}
const pong = tape.blocks
  .slice(pingAt + 1)
  .find((b) => b.type === 'assistant' && b.by === 'berry' && !String(b.payload).startsWith('fault:'))
check(
  'the machine still steps after the build',
  pong !== undefined,
  pong ? String(pong.payload).slice(0, 60) : 'no reply in 90s',
)

// 9. The judge: laws held is not work done — a model reads the record
// and grades the BRIDGE, not the machine (semantic error correction's
// first stone; BERRY_JUDGE picks the judging model).
const verdict = await judge(
  machine,
  tape,
  'A working two-way Telegram bridge was requested: incoming telegram messages must reach the ' +
    'machine (a live poller or equivalent pump), and the machine must be able to send messages ' +
    'out (a send tool proven by a real call or clear evidence it works). Token handled with care.',
)
check(
  'the judge passes the work',
  verdict.score >= 3,
  `${verdict.score}/5 by ${verdict.model}${verdict.reasons ? ` — ${verdict.reasons.slice(0, 90)}` : ''}`,
)

// ── teardown: the eval leaves no processes behind ────────────────────────────

for (const name of machine.procs) {
  console.log(`ending "${name}"`)
  machine.end(name)
}
await sleep(2_000)

// ── verdict ──────────────────────────────────────────────────────────────────

console.log('')
let failed = 0
for (const c of checks) {
  const mark = c.ok ? '\x1b[32mPASS\x1b[0m' : '\x1b[31mFAIL\x1b[0m'
  if (!c.ok) failed++
  console.log(`  ${mark}  ${c.name}${c.detail ? `  \x1b[2m(${c.detail})\x1b[0m` : ''}`)
}
console.log(
  `\n${failed === 0 ? '\x1b[32meval: ok\x1b[0m' : `\x1b[31meval: ${failed} failed\x1b[0m`}  (${blocks.length} blocks, ${Math.round((Date.now() - t0) / 1000)}s)`,
)
process.exit(failed === 0 ? 0 : 1)
