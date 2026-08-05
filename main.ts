import { createInterface } from 'node:readline/promises'

import WebSocket from 'ws'

import type { Block } from './core/block.ts'
import { alive } from './core/image.ts'
import type { TapeReader } from './core/ports.ts'
import { quoteText } from './core/aci/window.ts'

/**
 * A terminal chat over the port. The CLI is a client like any other display:
 * it watches the tape through the core's port and appends through it —
 * never a second writer on the tape file (one core per tape).
 *
 * Interpretation comes from the core's own pure readers (alive, quoteText)
 * over a local TapeReader — one reader library for machine and displays
 * alike, or a projection drifts into lying about the tape.
 */
type Tool = { name: string; description: string; kind: string }

const PORT = Number(process.env.BERRY_PORT ?? 7777)
const URL = process.env.BERRY_URL ?? `ws://localhost:${PORT}`

const dim = (s: string) => `\x1b[2m${s}\x1b[0m`
const short = (v: unknown, n: number) =>
  String(typeof v === 'string' ? v : JSON.stringify(v))
    .replace(/\s+/g, ' ')
    .slice(0, n)

const blocks: Block[] = []
let tools: Tool[] = []
let names: Record<string, string> = {}
let heads: Record<string, string> = {}
let model = ''

let onIdle: (() => void) | undefined
let onState: (() => void) | undefined

const ws = new WebSocket(URL)
ws.on('error', () => {
  console.error(`no machine at ${URL} — start one: npm run dev (or npm run server)`)
  process.exit(1)
})
ws.on('close', () => {
  console.error(dim('the machine went away'))
  process.exit(1)
})

ws.on('message', (raw) => {
  const msg = JSON.parse(String(raw))
  if (msg.type === 'state') {
    model = msg.model
    tools = msg.tools
    names = msg.names ?? {}
    heads = msg.heads ?? {}
    if (msg.history) blocks.splice(0, blocks.length, ...msg.history)
    onState?.()
  } else if (msg.type === 'block') {
    blocks.push(msg.block)
    print(msg.block)
  } else if (msg.type === 'error') {
    console.error(`\x1b[31m${msg.message}\x1b[0m`)
    onIdle?.()
  } else if (msg.type === 'idle') onIdle?.()
})

/** The core's readers over the local replay — never a second interpreter. */
const reader: TapeReader = {
  get blocks() {
    return blocks
  },
  names: new Map(),
  heads: new Map(),
  get: (hash) => blocks.find((x) => x.hash === hash),
  *trajectory(from) {
    let cur = from ? this.get(from) : undefined
    while (cur) {
      yield cur
      cur = cur.parents[0] ? this.get(cur.parents[0]) : undefined
    }
  },
  text: (at) => {
    const b = blocks.find((x) => x.hash === at)
    return typeof b?.payload === 'string' ? b.payload : undefined
  },
}
const quoted = (b: Block): string => quoteText(reader, b) ?? `→ ${b.parents?.[1] ?? '?'}`

function print(b: Block) {
  // The machine's own abort trace is worth the eyes, unlike the seed plumbing.
  if (b.type === 'user' && b.by === 'core') {
    console.log(`\x1b[31m  ✗ ${short(b.payload, 140)}\x1b[0m`)
    return
  }
  if (b.by === 'core') return // the seed is systool level — never shown
  if (b.type === 'user' && b.payload && typeof b.payload === 'object' && b.payload.head) {
    // A quoting message: the envelope rides the block, the content is the
    // merged line's tip — materialized here, the projection's own duty.
    console.log(`\n${dim(`[${b.by}] `)}${String(b.payload.head)} ${short(quoted(b), 400)}\n`)
  } else if (b.type === 'assistant') {
    const byline = b.by === 'berry' ? '' : dim(`[${b.by}] `)
    console.log(`\n${byline}${String(b.payload).trim()}\n`)
  } else if (b.type === 'call')
    console.log(dim(`  → ${b.payload.name}(${short(b.payload.args, 60)})`))
  else if (b.type === 'result')
    console.log(dim(`  ← ${short(b.payload.output ?? quoted(b), 100)}`))
  else if (b.type === 'set') {
    const { key, value, at } = b.payload ?? {}
    const live = alive(b)
    console.log(
      dim(`  ${live ? '⊕' : '⊖ cleared'} ${key}${live && value == null && at ? ` → ${at}` : ''}`),
    )
  } else if (b.type === 'ref') console.log(dim(`  ⊗ ${b.payload.name} → ${b.payload.at}`))
}

await new Promise<void>((resolve) => (onState = resolve))
onState = undefined

console.log(
  `\x1b[1mberry\x1b[0m — a language computer  ` +
    dim(`[${model}]  ${blocks.length} blocks replayed, ${tools.length} tools in the table`) +
    `\n` +
    dim(`.tools  .names  .tape  .exit`) +
    `\n`,
)

const rl = createInterface({ input: process.stdin, output: process.stdout })

for (;;) {
  const line = (await rl.question('\x1b[1m> \x1b[0m')).trim()
  if (!line) continue

  if (line === '.exit') break
  if (line === '.tools') {
    // Userland first — installed or built alike; the systools are the
    // machine's grammar, one dim row of names. A missing gesture shows by
    // its absence from the row.
    const userland = tools.filter((t) => t.kind !== 'systool')
    const sys = tools.filter((t) => t.kind === 'systool')
    const rows = userland.map((t) => `  ${t.name} — ${t.description} [${t.kind}]`)
    if (sys.length) rows.push(dim(`  ${sys.length} systools: ${sys.map((t) => t.name).join(' · ')}`))
    console.log(rows.length ? rows.join('\n') : '  (none — ask the machine to build some)')
    continue
  }
  if (line === '.names') {
    const rows = [
      ...Object.entries(names).map(([k, v]) => `  ${k} → ${v}`),
      ...Object.entries(heads).map(([k, v]) => `  ${k} → ${v}  ${dim('(line head)')}`),
    ]
    console.log(rows.length ? rows.join('\n') : '  (none)')
    continue
  }
  if (line === '.tape') {
    console.log(
      blocks
        .slice(-20)
        .map(
          (b) =>
            `  ${b.hash} ${b.type.padEnd(9)} ${b.by.padEnd(10)} ${short(b.payload, 90)}`,
        )
        .join('\n'),
    )
    continue
  }

  const turn = new Promise<void>((resolve) => (onIdle = resolve))
  ws.send(JSON.stringify({ type: 'say', text: line }))
  await turn
  onIdle = undefined
}

rl.close()
ws.close()
process.exit(0)
