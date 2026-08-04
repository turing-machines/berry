import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { FsBlobStore } from '../adapters/blobs.ts'
import { clockDevice } from '../adapters/clock.ts'
import { DeviceBus } from '../adapters/devices.ts'
import { cachedEmbed } from '../indexer/cache.ts'
import { trigramEmbed, type Embed } from '../indexer/embed.ts'
import { startIndexer } from '../indexer/serve.ts'
import { nodeDefer } from '../adapters/defer.ts'
import { Secrets, redact } from '../adapters/env.ts'
import { JsonlStore } from '../adapters/jsonl-store.ts'
import { FsRegisterStore } from '../adapters/registers.ts'
import { sha256 } from '../adapters/sha256.ts'
import { resetTape } from '../adapters/reset.ts'
import { STOCK_SEED, materializeSeed, readSeed } from '../adapters/seed.ts'
import { ShellPeripheral } from '../adapters/shell.ts'
import { toBase64, utf8Encode } from '../core/bytes.ts'
import { SYSTOOLS, boot } from '../core/genesis.ts'
import { SYSTOOL_NAMES } from '../core/systools.ts'
import { foldImage, imageAt } from '../core/image.ts'
import { BUDGETS, closes, messages, spoken } from '../core/view.ts'
import { Machine } from '../core/machine.ts'
import type { Args, Model, Context, Peripheral, StepOutput } from '../core/ports.ts'
import { Branch, Tape } from '../core/tape.ts'

/**
 * The machine run offline: a scripted processor instead of a provider.
 * Proves the call convention — call sites on the caller's line, callees on
 * forked branches stepping in parallel, results merging back with the callee
 * tip as second parent — and the ONE kind of agent: a named line the machine
 * steps, born by a spawn (the root by the reset vector), living in turns
 * earned by unseen input on its line, delivering each turn's reply as a
 * quoting message, dying only by the sys_kill act. A reply without calls ends
 * a turn, never a life.
 */

const script = (steps: StepOutput[]) => {
  let i = 0
  return () => {
    assert.ok(i < steps.length, 'script exhausted')
    return steps[i++]!
  }
}

const call = (id: string, tool: string, args: unknown) => ({
  id,
  tool,
  args: JSON.stringify(args),
})

/** Wait for a fact to land on the tape — daemons settle on their own clock. */
const until = async (cond: () => boolean, what: string, ms = 8_000) => {
  const t0 = Date.now()
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting: ${what}`)
    await new Promise((r) => setTimeout(r, 25))
  }
}

/** Drive a pipe the way a caller does: open, collect, resolve at the exit. */
const exec = (p: Peripheral, tool: string, text: string, args: Args) =>
  new Promise<string>((resolve, reject) => {
    let out = ''
    p.open(tool, text, args, {
      chunk: (t) => (out += t),
      exit: (e) =>
        e.code === 0
          ? resolve(out || '(no output)')
          : reject(new Error(`${e.cause ?? `exit code ${e.code}`}${out ? `\n${out}` : ''}`)),
    })
  })

/**
 * What a result answered: its inline output, or — a clean merge — the
 * quoted callee tip, through the same readers every projection runs.
 */
const answered = (t: Tape, result: { payload: any; parents: string[] }): string =>
  result.payload.output !== undefined
    ? String(result.payload.output)
    : (spoken(t, result.parents[1]!) ?? '')

const ECHO_TEXT = '#!/bin/sh\nsleep 0.4\necho "out:$A"'
const POET_TEXT = 'You are a poet. Your opening message is JSON args: write a verse about its "topic".'

const mainScript = script([
  // What runs is text on the tape: say it, name it.
  { text: ECHO_TEXT, calls: [call('r0', 'sys_ref', { name: 'text/echo' })] },
  // A script said the way models say scripts: prose around a fenced body.
  {
    text: 'Here is the tool, fenced in chat clothes:\n\n```sh\n#!/bin/sh\necho "fenced:$A"\n```\nhandy.',
    calls: [call('r8', 'sys_ref', { name: 'text/fenced' })],
  },
  // The poet is a stretch: the cells it may call — systool cells by copying,
  // echo by its tools cell — then system/poet with its text (never
  // system/berry: that key is the root's own law). The tools cell points "at"
  // the stretch head; no implementation rides the value.
  {
    text: '',
    calls: [
      call('m1', 'sys_set', {
        key: 'tools/echo',
        value: { description: 'echo a value, slowly', params: { a: 'the value' } },
        at: 'text/echo',
      }),
      call('m2', 'sys_set', {
        key: 'tools/sys_ref',
        value: { description: 'bind a durable name', params: { name: 'the name' } },
      }),
      call('m3', 'sys_set', {
        key: 'tools/sys_set',
        value: { description: 'set a key of the image', params: { key: 'k', value: 'v' } },
      }),
      call('m4', 'sys_set', { key: 'system/poet', value: POET_TEXT }),
      call('m5', 'sys_set', {
        key: 'tools/poet',
        value: { description: 'write a verse', params: { topic: 'the theme' } },
        at: 'system/poet',
      }),
      // The bare link: "at" alone — callable, declaring nothing.
      call('m6', 'sys_set', { key: 'tools/echo2', at: 'text/echo' }),
      call('m7', 'sys_set', { key: 'tools/fenced', at: 'text/fenced' }),
    ],
  },
  {
    text: 'branching out',
    calls: [
      call('e1', 'echo', { a: '1' }),
      call('e2', 'echo', { a: '2' }),
      call('e3', 'echo2', { a: '3' }),
      call('f1', 'fenced', { a: '9' }),
      call('p1', 'poet', { topic: 'sea' }),
    ],
  },
  { text: '', calls: [call('r1', 'sys_ref', { name: 'answer' })] },
  {
    text: '',
    calls: [
      // sys_in moves bytes; ref binds the name — one mechanism per concept.
      // Systools run in emission order, and a bare ref names the data just
      // brought in, so the pairs interleave.
      call('b1', 'sys_in', { from: 'note.txt' }),
      call('n1', 'sys_ref', { name: 'note' }),
      call('b2', 'sys_in', { from: 'src.bin' }),
      call('n2', 'sys_ref', { name: 'bin' }),
      call('b3', 'sys_in', { from: 'leak.txt' }),
      call('n3', 'sys_ref', { name: 'leak' }),
      // The file prior made whole: a script written to a file crosses to
      // the tape with sys_in and runs from its data block.
      call('b4', 'sys_in', { from: 'tool.sh' }),
      call('n4', 'sys_ref', { name: 'text/disk' }),
      call('b5', 'sys_in', { from: 'long.txt' }),
      call('n5', 'sys_ref', { name: 'long' }),
      // An empty sys_in is total, but the smell is named at the cause.
      call('b6', 'sys_in', { from: 'empty.txt' }),
    ],
  },
  {
    text: '',
    calls: [
      call('g1', 'sys_read', { at: 'note' }),
      call('g2', 'sys_out', { at: 'bin', to: 'out.bin' }),
      call('g3', 'sys_read', { at: 'leak' }),
      // A bare-link cell key is an address: the thin system/berry cell has
      // no value, only an address — it must resolve, not play dead.
      call('g4', 'sys_read', { at: 'system/berry' }),
      // The far tail of a long blob: past the block budget, still a page.
      call('g5', 'sys_read', { at: 'long', from: 7600 }),
      // A deep read that pages: the hint must carry depth along.
      call('g6', 'sys_read', { at: 'long', depth: 2 }),
    ],
  },
  // Providers force "value" to be an object, so a clearing arrives as {}.
  {
    text: '',
    calls: [
      call('m9', 'sys_set', { key: 'tools/echo', value: {} }),
      call('m8', 'sys_set', { key: 'tools/disk', at: 'text/disk' }),
    ],
  },
  { text: '', calls: [call('d1', 'disk', { a: '7' })] },
  // Late binding: say a new text under the SAME name — the tool follows.
  { text: '#!/bin/sh\necho "new:$A"', calls: [call('r2', 'sys_ref', { name: 'text/echo' })] },
  { text: '', calls: [call('e4', 'echo2', { a: '4' })] },
  // The uniform fold: a prompt SAID after cells is an agent WITH those
  // cells — the head's block type never decides whether it has hands.
  { text: 'You are a scribe. Answer with exactly one word: scribe-ok', calls: [call('r3', 'sys_ref', { name: 'text/scribe' })] },
  // Cells laid AFTER the text but BEFORE the declaration equip too:
  // either order is true — the declaration is what seals the table.
  {
    text: '',
    calls: [
      call('m11', 'sys_set', { key: 'tools/late', at: 'text/echo' }),
      call('m10', 'sys_set', { key: 'tools/scribe', at: 'text/scribe' }),
    ],
  },
  { text: '', calls: [call('sc1', 'scribe', {})] },
  { text: 'done', calls: [] },
  // The repair wake: a surface fault is unseen input, so a wake earns a
  // turn that SEES the faulted result in its window — and "berry" is a
  // head, not a bindable name: the hijack is refused at the gesture.
  { text: '', calls: [call('r9', 'sys_ref', { name: 'berry' })] },
  { text: 'the button is broken — noted', calls: [] },
  // A ref-only agent, NO tools cell — and the equip cells laid AFTER the
  // text: only the REF-binding seal can reach them, a head-anchored fold
  // cannot. The ref is the birth certificate, same as a declaration. The
  // sys_kill cell is the courier's own hand on its own death.
  {
    text: 'You are a courier. Answer with exactly one word: delivered',
    calls: [
      call('m12', 'sys_set', { key: 'tools/echo3', at: 'text/echo' }),
      call('m13', 'sys_set', { key: 'tools/sys_kill', value: { description: 'end your own line' } }),
    ],
  },
  { text: '', calls: [call('r4', 'sys_ref', { name: 'agent/courier' })] },
  // The detached call: spawn returns at once. Prose is an AGENT — a line
  // the machine steps; code is a PROCESS on its own line, closed by its exit.
  {
    text: '',
    calls: [
      call('sp1', 'sys_spawn', { at: 'poet', args: { topic: 'stars' }, name: 'star-poet' }),
      call('sp2', 'sys_spawn', { at: 'bash', args: { command: 'echo bg-ok' }, name: 'bg-proc' }),
      call('sp3', 'sys_spawn', { at: 'poet', args: { topic: 'silence' }, name: 'quiet-poet', deliver: 'none' }),
      call('sp4', 'sys_spawn', { at: 'agent/courier', name: 'courier', deliver: 'none' }),
    ],
  },
  { text: 'spawned', calls: [] },
])

// After the spawn the root goes content-driven: the witness lands an input,
// the reactive law earns the turn, and the newest user text picks the steps.
// Deliveries (they open with the envelope's bracket) are acknowledged; each
// named phase runs its own small script.
const phases = new Map<string, StepOutput[]>([
  [
    'send more',
    [
      {
        text: 'more please',
        calls: [call('a1', 'sys_ref', { name: 'again' }), call('a2', 'sys_out', { at: 'again', to: 'star-poet' })],
      },
      { text: 'sent', calls: [] },
    ],
  ],
  [
    'inspect lines',
    [
      { text: '', calls: [call('g7', 'sys_read', { at: 'quiet-poet' }), call('g8', 'sys_read', { at: 'star-poet' })] },
      { text: 'inspected', calls: [] },
    ],
  ],
  [
    'end the poet',
    [
      { text: '', calls: [call('en1', 'sys_kill', { name: 'star-poet' })] },
      { text: 'ended', calls: [] },
    ],
  ],
  [
    'poet again',
    [
      {
        text: '',
        calls: [
          call('sp5', 'sys_spawn', { at: 'poet', args: { topic: 'return' }, name: 'star-poet' }),
          call('sp6', 'sys_spawn', { at: 'poet', args: { topic: 'twin' }, name: 'star-poet' }),
          call('sp7', 'sys_spawn', { at: 'poet', args: { topic: 'twin' }, name: 'user' }),
        ],
      },
      { text: 'respawned', calls: [] },
    ],
  ],
])

const courierScript = script([
  // The courier answers and ends its OWN line in the same turn: the bare
  // sys_kill is the act — the reply above is the line's last word.
  { text: 'delivered', calls: [call('ce1', 'sys_kill', {})] },
  { text: '', calls: [] },
])

const poetScript = script([
  // The callee sets a tool on its own branch: it must not leak to the caller.
  // A bare ref before it produced anything: plumbing (its own call block)
  // is never the referent — a loud fault, not a bind.
  {
    text: '',
    calls: [
      call('s1', 'sys_set', { key: 'tools/secret', value: { description: 'x' } }),
      call('s2', 'sys_ref', { name: 'premature' }),
    ],
  },
  { text: 'a verse about the sea', calls: [] },
])

let sawBytes = false
let sawFaultInView = false
let postSpawn = false
let lastContext: Context | undefined
const model: Model = {
  id: 'scripted',
  // The scripted processor declares sight: a brought-in text file must reach a
  // later step as bytes, not just a header.
  modalities: ['text/'],
  async complete(input: Context): Promise<StepOutput> {
    lastContext = input
    for (const it of input.messages) {
      if (it.role === 'data' && it.bytes && it.media === 'text/plain') sawBytes = true
      // The repair turn is not blind: a surface call's faulted result is
      // conversation on the line, in the machine's own window.
      if (it.role === 'result' && /surface-callable/.test(it.output)) sawFaultInView = true
    }
    // The idempotence test below amends system/berry to 'my own law' — still the root.
    if (input.system.includes('You are berry') || input.system.includes('my own law')) {
      const newestUser = [...input.messages].reverse().find((it) => it.role === 'user')
      const text = newestUser && 'text' in newestUser ? newestUser.text : ''
      if (postSpawn) {
        const q = phases.get(text)
        if (q?.length) return q.shift()!
        // A delivery wears its envelope: the reply arrived as a message.
        if (text.startsWith('[')) return { text: 'the verse arrived', calls: [] }
        if (text === 'ground check') return { text: 'grounded', calls: [] }
        return { text: 'noted', calls: [] }
      }
      const out = mainScript()
      if (out.text === 'spawned') postSpawn = true
      return out
    }
    if (input.system.startsWith('You are a courier')) {
      // Spawned by durable name, bound by ref alone: the ref seals the
      // span — the cells laid before it equip the agent, nothing leaks.
      const names = input.tools.map((t) => t.name)
      assert.ok(names.includes('echo3') && names.includes('sys_kill'), 'the ref-binding seals the span: the cells equip the courier')
      assert.ok(!names.includes('sys_read') && !names.includes('poet'), 'nothing outside the span leaks in')
      return courierScript()
    }
    if (input.system.startsWith('You are a scribe')) {
      // The span behind a said head is the table: everything set since
      // the previous outside input — with clearings honored (echo died).
      const names = input.tools.map((t) => t.name)
      for (const n of ['poet', 'echo2', 'fenced', 'disk', 'sys_ref', 'sys_set', 'late'])
        assert.ok(names.includes(n), `the span equips the said-head agent with ${n}`)
      assert.ok(!names.includes('echo'), 'a cleared key stays cleared inside the span')
      return { text: 'scribe-ok', calls: [] }
    }
    if (input.system.startsWith('You are a poet')) {
      // A spawned poet's SECOND turn: the root's quote landed on its line —
      // a resident answers its new input, it does not replay its birth.
      if (input.messages.some((m) => m.role === 'user' && 'text' in m && m.text.includes('more please')))
        return { text: 'a second verse about stars', calls: [] }
      // The callee's table is its image's stretch plus the fixpoint —
      // never the caller's wider image, never genesis cells below the seed.
      const names = input.tools.map((t) => t.name)
      for (const n of ['echo', 'sys_set', 'sys_ref'])
        assert.ok(names.includes(n), `the stretch equips the callee with ${n}`)
      assert.ok(
        !names.includes('sys_read') && !names.includes('sys_spawn') && !names.includes('bash'),
        'cells below the stretch never leak into the callee',
      )
      // Args are the opening message, not substituted into the text.
      const opening = input.messages.find((it) => it.role === 'user')
      const args = JSON.parse(opening && 'text' in opening ? opening.text : '{}')
      if (args.topic === 'stars') return { text: 'a verse about stars', calls: [] }
      if (args.topic === 'silence') return { text: 'a verse about silence', calls: [] }
      if (args.topic === 'return') return { text: 'the return verse', calls: [] }
      if (args.topic === 'twin') return { text: 'the twin verse', calls: [] }
      assert.ok(names.includes('poet'), 'recursion is a given — the machine provides the fixpoint')
      return poetScript()
    }
    throw new Error(`unexpected system prompt: ${input.system.slice(0, 60)}`)
  },
}

// ── a fresh machine ──────────────────────────────────────────────────────────

const dir = mkdtempSync(join(tmpdir(), 'berry-smoke-'))
const file = join(dir, 'tape.jsonl')

// Files on the peripheral, for the put/export DMA roundtrip.
const work = join(dir, '.berry', 'work')
mkdirSync(work, { recursive: true })
const srcBytes = Buffer.from(Array.from({ length: 512 }, (_, i) => i % 256))
writeFileSync(join(work, 'src.bin'), srcBytes)
writeFileSync(join(work, 'note.txt'), 'hello, tape')
writeFileSync(join(work, 'tool.sh'), '#!/bin/sh\necho "disk:$A"')
// Far past the block budget, with a marker at the very end: every page of
// a long blob must exist, or the tail would be unreachable by any gesture.
writeFileSync(join(work, 'long.txt'), 'x'.repeat(9000) + 'THE-TAIL-MARKER')
writeFileSync(join(work, 'empty.txt'), '')

// A secret in the environment, leaked into a file: bytes must survive the
// DMA bit-exact, but the value must never surface as tape text.
const SECRET = 'sk-smoke-supersecret-42'
process.env.SMOKE_API_KEY = SECRET
writeFileSync(join(work, 'leak.txt'), `token=${SECRET}\n`)

const tape = new Tape(
  new JsonlStore(file),
  sha256,
  new FsRegisterStore(file + '.regs'),
  new FsBlobStore(file + '.blobs'),
)
const machine = new Machine({
  tape,
  model,
  peripheral: new ShellPeripheral(join(dir, '.berry')),
  redact,
  defer: nodeDefer,
})

// The seed: creating the machine lays the stock files into its home as
// plain files; boot lands whatever lies there — put, ref, set.
const seed = readSeed(
  materializeSeed(STOCK_SEED, join(dir, '.berry')),
)
const seeded = boot(machine.root, seed)
assert.ok(seeded >= 2, 'genesis seeds the systools and the disk seed')

// The reset vector: the machine merely opened the line at the fixed name;
// the SEED's system cell landing is the birth — readable on the tape, the
// same gesture every spawn performs. No preinstalled agents, no agent
// register: which lines the machine steps is derived from the tape.
assert.ok(tape.heads.has('berry'), 'the root line stands at the reset vector')

// The machine's own gestures are stated twice — the genesis cells and the
// dispatch set — and the two statements are ONE list, pinned: a gesture
// unseeded, or a seeded dead key, ships the moment they drift.
assert.deepEqual(
  Object.keys(SYSTOOLS).sort(),
  [...SYSTOOL_NAMES].sort(),
  'genesis seeds exactly the gestures dispatch knows',
)
assert.ok(
  tape.blocks.some((b) => b.type === 'set' && b.by === 'core' && b.payload?.key === 'system/berry'),
  "the root's birth is a block ON the tape — the seed's system cell",
)
assert.equal(
  JSON.parse(readFileSync(file + '.regs', 'utf8')).agents,
  undefined,
  'no agent table anywhere — steppedness is derived, never stored (SSOT)',
)
const seedText = (key: string) =>
  Buffer.from(seed.find((s) => s.key === key)!.text!.data, 'base64').toString()

machine.root.append('user', 'go', 'user')

const started = Date.now()
const answer = await machine.turn()
const elapsed = Date.now() - started

assert.equal(answer, 'done')
assert.ok(sawBytes, 'a supported data block reaches the step as the media itself')

// An OUTSIDE data block (a user attachment) is conversation too: it must
// enter the owner's window, not be filtered as a foreign act.
machine.root.append('data', { blob: 'f'.repeat(64), size: 3, media: 'image/png', name: 'cat.png' }, 'user')
assert.ok(
  messages(tape, machine.root.tip, BUDGETS).some(
    (it) => it.role === 'data' && /cat\.png/.test(it.text),
  ),
  'a user attachment enters the window',
)

// ── parallelism: two 0.4s code tools and a prompt tool in one batch ─────────
assert.ok(elapsed < 750, `parallel batch took ${elapsed}ms — calls ran sequentially?`)

// ── topology ─────────────────────────────────────────────────────────────────

const calls = tape.blocks.filter((b) => b.type === 'call')
const results = tape.blocks.filter((b) => b.type === 'result')
const byId = (id: string) => ({
  call: calls.find((b) => b.payload.id === id)!,
  result: results.find((b) => b.payload.id === id)!,
})

// All call sites of the batch precede all of its results in file order.
const order = tape.blocks.map((b) => b.hash)
for (const id of ['e1', 'e2', 'p1']) {
  const { call: site, result } = byId(id)
  assert.ok(order.indexOf(site.hash) < order.indexOf(result.hash))
}
const lastSite = Math.max(...['e1', 'e2', 'p1'].map((id) => order.indexOf(byId(id).call.hash)))
const firstResult = Math.min(...['e1', 'e2', 'p1'].map((id) => order.indexOf(byId(id).result.hash)))
assert.ok(lastSite < firstResult, 'batch fanned out before any result landed')

// A code call is a PROCESS on a line forked at the site — the same shape
// every callee gets: the result merges back quoting the line's tip, and
// the inline copy is omitted because the one settled chunk IS the answer.
for (const [id, expected] of [['e1', 'out:1'], ['e2', 'out:2']] as const) {
  const { result } = byId(id)
  assert.equal(result.parents.length, 2, 'a process runs on a branch — no inline exception left')
  assert.equal(result.payload.output, undefined, 'a clean single-chunk exit carries no copy')
  assert.equal(answered(tape, result).trim(), expected)
  assert.equal(
    tape.get(result.parents[1]!)!.type,
    'assistant',
    "the quoted tip is the process's own settled chunk, on its line",
  )
}

// The bare link ran: a cell with "at" alone is a callable tool whose
// declaration is empty — the value is the caller's knowledge, and a
// caller may hold none.
assert.equal(answered(tape, byId('e3').result).trim(), 'out:3')

// The fenced script ran as CODE on the peripheral — the fence body peeled
// out of its chat clothes; a process line steps no model.
assert.equal(answered(tape, byId('f1').result).trim(), 'fenced:9')
{
  const own: string[] = []
  for (const b of tape.chain(byId('f1').result.parents[1]!)) {
    if (b.hash === byId('f1').call.hash) break
    own.push(b.type)
  }
  assert.deepEqual(
    own.sort(),
    ['assistant', 'user'],
    'a fenced script steps no model — its line holds the seed and the stream, nothing nested',
  )
}

// A data block is a legal entry point: put(file, name) + set(at: name) —
// the file prior made whole; the blob's decoded text is what runs.
assert.equal(answered(tape, byId('d1').result).trim(), 'disk:7')

// The stale-tool class is dead by construction: "at" held a NAME, the name
// was re-bound to a new text, and the very next call runs the new text.
assert.equal(answered(tape, byId('e4').result).trim(), 'new:4')

// The said-head agent stepped as prose with the span's table (asserted
// inside the scripted model) and merged back like any callee. The reply
// lives ONCE — on the callee's line; the merged result quotes it through
// its second parent, never copies it (the quote rule).
assert.equal(byId('sc1').result.payload.output, undefined, 'a clean merge carries no inline copy')
assert.equal(String(tape.get(byId('sc1').result.parents[1]!)!.payload), 'scribe-ok')
assert.equal(byId('sc1').result.parents.length, 2, 'a prose head steps on a branch')

// The prompt tool merged a real branch: first parent the caller's line,
// second the callee's tip, and the callee's chain leads back to the call site.
const poet = byId('p1')
assert.equal(poet.result.parents.length, 2)
assert.equal(poet.result.payload.output, undefined, 'the verse is not duplicated into the merge')
assert.equal(String(tape.get(poet.result.parents[1]!)!.payload), 'a verse about the sea')
// …and the WINDOW speaks the quote: the model sees the reply exactly as
// when it was copied — only the tape stopped paying for it.
{
  const win = messages(tape, machine.root.tip, BUDGETS)
  const it = win.find((m) => m.role === 'result' && m.id === 'p1')
  assert.ok(it && it.role === 'result' && it.output === 'a verse about the sea', 'the view materializes the merged reply')
}
const calleeTip = poet.result.parents[1]!
assert.equal(tape.get(calleeTip)!.by, 'poet')
const calleeChain = [...tape.chain(calleeTip)].map((b) => b.hash)
assert.ok(calleeChain.includes(poet.call.hash), 'callee chain reaches its call site')
assert.ok(!calleeChain.includes(poet.result.hash), 'callee chain does not contain the merge')

// ── images: inheritance down, no leak back ───────────────────────────────────

const mainImage = foldImage(tape, machine.root.tip)
assert.ok(mainImage.tools['poet'] && mainImage.tools['bash'])
assert.ok(!mainImage.tools['echo'], 'setting {} clears the key — the provider-shaped null')
assert.ok(!mainImage.tools['secret'], 'a callee cell must die with its branch')

const calleeImage = foldImage(tape, calleeTip)
assert.ok(calleeImage.tools['secret'], 'the callee sees its own cell')
assert.ok(calleeImage.tools['echo'], 'the callee inherits the image at its fork point')

// ── the agent as a fold: interface ≠ implementation ──────────────────────────

const poetEntry = mainImage.tools['poet']!
assert.deepEqual(
  Object.keys(poetEntry.value as object).sort(),
  ['description', 'params'],
  'the interface carries no implementation',
)
assert.ok(poetEntry.at, "the implementation is the set block's second parent — an edge, not a field")
const bareLink = mainImage.tools['echo2']!
assert.equal(bareLink.value, null)
assert.ok(bareLink.at, 'a bare link holds only the edge — and stays in the table')
const poetImage = machine.load(poetEntry.at!)
assert.equal(poetImage.text, POET_TEXT, 'the text folds from the stretch')
assert.ok(
  poetImage.tools['echo'] && poetImage.tools['sys_ref'] && poetImage.tools['sys_set'],
  "the stretch above the head is the image's table",
)
assert.ok(poetImage.tools['echo']!.at, 'a cell in the stretch keeps its own entry point')
assert.ok(!poetImage.tools['bash'], 'the stretch ends where authorship changes — genesis cells stay out')
// echo was cleared on the root after the stretch was laid: the image is
// pinned history — a later clearing tidies the live image, never the stretch.
assert.ok(!mainImage.tools['echo'] && poetImage.tools['echo'], 'the image at the entry point is pinned against later clearings')

// ── refs ─────────────────────────────────────────────────────────────────────

const named = tape.names.get('answer')
assert.ok(named)
assert.equal(String(tape.get(named!)!.payload), 'branching out')

// ── put/export: the DMA roundtrip ───────────────────────────────────────────────

// A text data block: read decodes the blob behind the reference.
assert.ok(byId('g1').result.payload.output.includes('hello, tape'))
const note = tape.get(tape.names.get('note')!)!
assert.equal(note.type, 'data')
assert.equal(note.payload.size, 11)

// The display name of brought-in bytes is the peripheral's own report — the core
// never parses an address; what it names is the peripheral's affair.
assert.equal(note.payload.name, 'note.txt')

// Read shows the edges: parents ride in every block's header, so the
// merge topology — a result's second parent is the callee tip — is
// auditable from inside, by the machine's own gesture.
assert.match(String(byId('g1').result.payload.output), /← [0-9a-f]{64}/)

// A cell key is an address wherever its cell is alive: the thin
// system/berry cell (no value, an address) resolves to its set block —
// the fold and the resolver share one liveness rule.
const lawRead = byId('g4').result
assert.notEqual(lawRead.payload.fault, true, 'a bare-link cell key resolves')
assert.match(String(lawRead.payload.output), /system\/berry/)

// Read reaches ANY length: the tail of a blob far past the block budget
// is still a page — nothing is clipped before paging.
assert.ok(
  String(byId('g5').result.payload.output).includes('THE-TAIL-MARKER'),
  "a long blob's tail is reachable by paging",
)

// The continuation hint carries the whole question — depth, offset — and
// PINS it by hash: a name resolves to a moving head, and page two of a
// moving walk is a different walk.
assert.match(
  String(byId('g6').result.payload.output),
  /sys_read\("[0-9a-f]{64}", \{depth: 2, from: \d+\}\)/,
)
assert.ok(
  String(byId('g6').result.payload.output).includes(String(tape.names.get('long'))),
  'the pinned hint names the block the walk started from',
)

// The reply of a bare-link set states a live cell, never a clearing.
assert.match(String(byId('m8').result.payload.output), /tools\/disk → /)

// An empty sys_in succeeds — an empty file is legal — but names the smell.
assert.match(
  String(byId('b6').result.payload.output),
  /0 bytes in → [0-9a-f]{64} — EMPTY: check the address/,
  'a zero-byte sys_in states what it almost always means',
)

// The premature bare ref faulted; no name ever bound to plumbing.
assert.equal(byId('s2').result.payload.fault, true)
assert.match(String(byId('s2').result.payload.output), /nothing to name yet/)
assert.ok(!tape.names.has('premature'), 'no name binds to a call block')

// Reading a blob that holds a secret: the bytes stay raw in the blob store,
// but the text that becomes a block passes the redactor.
assert.ok(byId('g3').result.payload.output.includes('$SMOKE_API_KEY'), 'secret value replaced by name')
assert.ok(!readFileSync(file, 'utf8').includes(SECRET), 'no secret value anywhere on the tape')
const leak = tape.get(tape.names.get('leak')!)!
assert.ok(readFileSync(join(file + '.blobs', leak.payload.blob), 'utf8').includes(SECRET), 'blob bytes stay bit-exact')

// The window law: a PROJECTION of a secret is the secret — `head -c 8` on
// a live key once laid eight plain chars on the eternal tape, straight
// past a full-value match (the tg-tools tape). Any contiguous window of
// eight or more redacts; a shorter shred is below the floor.
assert.equal(redact(`prefix: ${SECRET.slice(0, 8)}`), 'prefix: [$SMOKE_API_KEY: 8 chars redacted]')
assert.equal(redact(`mid ${SECRET.slice(4, 15)} end`), 'mid [$SMOKE_API_KEY: 11 chars redacted] end')
assert.equal(
  redact(`tail ${SECRET.slice(0, 7)}`),
  `tail ${SECRET.slice(0, 7)}`,
  'below the window floor nothing redacts — too little to steal, too common to scrub',
)
assert.equal(
  redact(SECRET),
  `[$SMOKE_API_KEY: ${SECRET.length} chars redacted]`,
  'the mark reads as redaction, names the working variable, and COUNTS the chars — a bare $NAME sent a model digging, a bare "redacted" read as absence',
)

// A connection URL redacts whole and its password by window — but its
// scheme and host are common words, and innocent text stays untouched.
process.env.SMOKE_DB_URL = 'postgres://admin:sup3r-s3cr3t-pw@localhost:5432/db'
assert.ok(!redact(process.env.SMOKE_DB_URL).includes('sup3r'), 'the whole URL redacts as one')
assert.equal(
  redact('the password sup3r-s3cr3t-pw leaked'),
  'the password [$SMOKE_DB_URL: 15 chars redacted] leaked',
  'the password inside a URL is a secret of its own — windows and all',
)
assert.equal(
  redact('localhost is where postgres listens'),
  'localhost is where postgres listens',
  'a URL secret never scrubs its common words out of innocent text',
)
delete process.env.SMOKE_DB_URL

// Digit-only runs are common words too — ids, timestamps, ports: a
// Telegram token's pre-colon half IS the public bot id, and scrubbing it
// mangled every getMe answer ("id":[$…: 10 chars redacted]) on the
// fresh-boot tape. The moment a run touches the mixed part it redacts
// whole; a value that is ALL digits keeps full window protection.
process.env.SMOKE_TG_TOKEN = '8845547325:AAtest-secret-half-XYZW42'
assert.equal(
  redact('getMe says "id":8845547325 for the bot'),
  'getMe says "id":8845547325 for the bot',
  'the digit-only half of a mixed secret is common words — never scrubbed alone',
)
assert.ok(
  !redact('8845547325:AAtest').includes('AAtest'),
  'a run crossing into the mixed part redacts whole, digits included',
)
assert.ok(
  !redact(process.env.SMOKE_TG_TOKEN).includes('AAtest'),
  'the full token still redacts as one',
)
delete process.env.SMOKE_TG_TOKEN
process.env.SMOKE_PIN_TOKEN = '4111222233334444'
assert.equal(
  redact('card 4111222233334444 leaked'),
  'card [$SMOKE_PIN_TOKEN: 16 chars redacted] leaked',
  'an all-digit secret keeps full window protection — the clause spares only the digit half of a MIXED value',
)
delete process.env.SMOKE_PIN_TOKEN

// A binary data block: export writes it back bit-exact.
const bin = tape.get(tape.names.get('bin')!)!
assert.equal(bin.payload.size, 512)
assert.ok(readFileSync(join(work, 'out.bin')).equals(srcBytes), 'binary roundtrip is bit-exact')

// The tape file carries references, not bytes: blobs live beside it.
assert.ok(/^[0-9a-f]{64}$/.test(bin.payload.blob), 'a data block references its blob by hash')
assert.ok(readFileSync(join(file + '.blobs', bin.payload.blob)).equals(srcBytes))
assert.ok(!readFileSync(file, 'utf8').includes(srcBytes.toString('base64')), 'no base64 in the tape file')

// ── persistence: reload and land on the same machine ─────────────────────────

const reloaded = new Tape(new JsonlStore(file), sha256, new FsRegisterStore(file + '.regs'))
assert.equal(reloaded.heads.get('berry'), machine.root.tip, 'the root resumes from the register file')
assert.deepEqual([...reloaded.names].sort(), [...tape.names].sort())
assert.deepEqual([...reloaded.heads].sort(), [...tape.heads].sort())
assert.deepEqual(
  Object.keys(foldImage(reloaded, reloaded.heads.get('berry')).tools).sort(),
  Object.keys(mainImage.tools).sort(),
)

// ── the frozen address: canonical, domain-tagged, I-JSON-guarded ─────────────

// RFC 8785 key order survives integer-like keys (the ECMAScript re-ordering
// trap): insertion order must not matter, and "10" sorts before "2".
assert.equal(
  sha256({ type: 'user', payload: { '10': 'a', '2': 'b', x: 1 }, by: 'user', parents: [] }),
  sha256({ type: 'user', payload: { x: 1, '2': 'b', '10': 'a' }, by: 'user', parents: [] }),
)
// The conformance vector pinned in docs/block.md §4: any implementation of
// "sha256-jcs" must reproduce this address exactly.
assert.equal(
  sha256({ type: 'user', payload: 'hello', by: 'user', parents: [] }),
  '95e5dcf4b1bc2a5b088ebde80e471211f28f6a4cc846077720825062ff380a89',
)
// The I-JSON write guard: a payload that would hash one way and store another
// is refused at the cause — never discovered at the next load.
assert.throws(() => tape.append('user', { when: new Date() }, 'user', []), /instance/)
assert.throws(() => tape.append('user', { n: NaN }, 'user', []), /JSON number/)

// ── genesis idempotence: load-bearing on every restart ───────────────────────

assert.equal(boot(machine.root, seed), 0, 'a second boot writes nothing')

// The law is content from the disk: a data block bound at text/berry, and
// re-binding the name amends the machine wholesale — the cell never
// changes, and a binding by anyone but the core is never overwritten.
const lawBlock = tape.get(tape.names.get('text/berry')!)!
assert.equal(lawBlock.type, 'data', 'the seed law is a data block — brought in from the disk')
assert.ok(tape.text(lawBlock.hash)!.startsWith('You are berry'), 'the tape speaks the law from its blob')

// A seed file edited on disk is a revision by the core's own hand: boot
// re-puts and re-binds — two blocks, nothing else — and the fold speaks
// the new text through the unchanged cell.
const revised = seed.map((s) =>
  s.key === 'system/berry'
    ? { ...s, text: { ...s.text!, data: Buffer.from('You are berry, revised on disk.').toString('base64') } }
    : s,
)
assert.equal(boot(machine.root, revised), 2, 'an edited seed file re-puts and re-binds — nothing else')
assert.ok(
  [...foldImage(tape, machine.root.tip).system.values()].join('').includes('revised on disk'),
  'the fold speaks the revised seed on the very next step',
)
assert.equal(boot(machine.root, revised), 0, 'the revision is idempotent')

const rebound = tape.append('assistant', 'my rebound law', 'berry', [])
machine.root.append('ref', { name: 'text/berry', at: rebound.hash }, 'berry')
assert.ok(
  [...foldImage(tape, machine.root.tip).system.values()].join('').includes('my rebound law'),
  'the fold speaks the newly bound text on the very next step',
)
assert.equal(boot(machine.root, seed), 0, 'a user-rebound law is never overwritten — even against the stock seed')

machine.root.append('set', { key: 'system/berry', value: 'my own law' }, 'berry')
assert.equal(boot(machine.root, seed), 0, 'what the machine amended is never overwritten')

// ── surface-visible tools: a screen event calls, no model step ───────────────

const pong = tape.append('assistant', '#!/bin/bash\necho pong', 'berry', [])
machine.root.merge(
  'set',
  { key: 'tools/ping', value: { description: 'pong', visibility: ['surface'] } },
  'berry',
  pong.hash,
)
assert.match(await machine.invoke('ping', {}), /pong/, 'the periphery calls a surface tool')
assert.match(
  await machine.invoke('bash', { command: 'true' }),
  /fault:.*surface/,
  'a model-only tool refuses screen events',
)

// The systool gate: even a cell that CLAIMS surface visibility cannot open
// the machine's own gestures to the periphery — the gate lives where
// systool-ness is decided, so no cell value can reopen it.
machine.root.append(
  'set',
  { key: 'tools/sys_read', value: { description: 'x', visibility: ['surface', 'model'] } },
  'berry',
)
assert.match(
  await machine.invoke('sys_read', { at: 'answer' }),
  /fault:.*never surface-callable/,
  'systools refuse the periphery regardless of visibility',
)

// The repair wake: the two faults above are unseen input — one wake earns
// one turn, the machine sees the faulted result, and rebinding "berry" from
// inside that turn is refused: a head is not a name.
await machine.wake()
assert.ok(sawFaultInView, 'the repair turn sees the faulted surface result in its window')
// Staleness ends the free ride: the sys_in'd blocks of the FIRST exchange
// no longer carry bytes in this later one — heads stand, sys_read would
// bring them back. (cat.png opened this exchange but its blob is fake.)
assert.ok(
  !lastContext!.messages.some((it) => it.role === 'data' && it.bytes),
  "a past exchange's bytes leave the eye — heads stay, the reach never shrinks",
)
const hijack = tape.blocks.find((b) => b.type === 'result' && b.payload.id === 'r9')!
assert.equal(hijack.payload.fault, true, 'binding a name over a line head faults')
assert.match(String(hijack.payload.output), /is a line/)
assert.ok(!tape.names.has('berry'), 'no ref block ever bound "berry" — the table stays clean')
const lastRepair = [...tape.chain(machine.root.tip)].find((b) => b.type === 'assistant')!
assert.equal(String(lastRepair.payload), 'the button is broken — noted')

// A wake over a seen line writes nothing — collapse is by construction.
const quiescent = tape.blocks.length
await machine.wake()
assert.equal(tape.blocks.length, quiescent, 'a wake over a seen line is a no-op')

// ── file tools: the edit contract, exercised on the real peripheral ──────────

const aci = new ShellPeripheral(join(dir, 'aci'))
await exec(aci, 'write_file', seedText('tools/write_file'), {
  file: 'a.py',
  content: 'def f():\n    return 1\n\ndef g():\n    return 1\n',
})
assert.match(await exec(aci, 'read_file', seedText('tools/read_file'), { file: 'a.py' }), /1\tdef f/)
await assert.rejects(
  exec(aci, 'edit_file', seedText('tools/edit_file'), { file: 'a.py', old: '    return 1', new: 'x' }),
  /found 2 matches.*lines 2, 5/s,
  'ambiguity names the collisions',
)
assert.match(
  await exec(aci, 'edit_file', seedText('tools/edit_file'), {
    file: 'a.py',
    old: 'def f():\n    return 1',
    new: 'def f():\n    return 2',
  }),
  /replaced 1 occurrence.*2\tdef f|replaced 1 occurrence/s,
  'a unique edit lands and shows a snippet',
)
await assert.rejects(
  exec(aci, 'edit_file', seedText('tools/edit_file'), {
    file: 'a.py',
    old: 'def g():',
    new: 'def g(:',
  }),
  /syntax error.*NOT changed/s,
  'the lint systool rejects without applying',
)
await assert.rejects(
  exec(aci, 'edit_file', seedText('tools/edit_file'), { file: 'a.py', old: 'def h():', new: 'x' }),
  /no match.*Did you mean/s,
  'a miss offers the nearest real lines',
)

// ── the compositor's derivation: screens fall out of the DAG ─────────────────

// The client derives screens purely from parents[]; pin the seams here, on a
// real tape. (Dynamic import: the app project types itself.)
const appScreens = '../app/src/screens.ts'
const { screensOf } = (await import(appScreens)) as {
  screensOf: (blocks: unknown[]) => {
    all: Map<string, { tool: string; name?: string; parent: string; done: boolean }>
    rows: Map<string, Array<{ by: string }>>
  }
}
const scr = screensOf(tape.blocks as unknown[])
const poetScreen = [...scr.all.values()].find((w) => w.tool === 'poet')
assert.ok(poetScreen, 'a prose call is a screen of its own')
assert.equal(poetScreen!.parent, 'berry')
assert.ok(poetScreen!.done, 'the merge completes the screen')
// Every process is a line, and every line has a screen — code included;
// how prominently a display shows a trivial closed one is display policy,
// never a different topology.
const echoScreen = [...scr.all.values()].find((w) => w.tool === 'echo')
assert.ok(echoScreen, 'a code call forks a line — its screen exists like any callee')
assert.ok(echoScreen!.done, 'the merged result completes it')
assert.ok(!scr.rows.get('berry')!.some((b) => b.by === 'poet'), 'branch blocks stay off the root')

// ── sys_spawn: prose is an AGENT, code is a PROCESS ─────────────────────────

machine.root.append('user', 'now spawn', 'user')
await machine.turn()
await machine.settled()

const find = (id: string) => ({
  call: tape.blocks.find((b) => b.type === 'call' && b.payload.id === id)!,
  result: tape.blocks.find((b) => b.type === 'result' && b.payload.id === id)!,
})

// The ack: one parent on the caller's line — a name instead of a result.
const sp1 = find('sp1')
assert.match(String(sp1.result.payload.output), /spawned agent "star-poet"/)
assert.equal(sp1.result.parents.length, 1)
assert.ok(tape.names.get('star-poet'), 'the agent is named at birth — a birth ref')

// The birth manifest: the table an agent is born with is a fact the
// machine STATES at the birth — a missing tool is visible right in the
// ack, never discovered at the first flail.
assert.match(
  String(sp1.result.payload.output),
  /with tools: echo, sys_ref, sys_set/,
  'the ack names the sealed table',
)
assert.match(
  String(find('sp4').result.payload.output),
  /with tools: echo3, sys_kill/,
  'a ref-only agent manifests its sealed span too',
)

// Code detaches as a PROCESS on its own line — the exit delivers and closes.
const sp2 = find('sp2')
assert.match(String(sp2.result.payload.output), /spawned "bg-proc"/)
assert.ok(
  !String(sp2.result.payload.output).includes('with tools'),
  'a code run carries no table — no manifest to state',
)

// THE BIRTH: the agent's line opens with its equipment — the law and the
// granted cells land ON it as cells carrying ADDRESSES, so re-binding a
// name upgrades the agent the way it upgrades any tool — then the opening
// args: the first INPUT, which earned the first turn.
const starLine: typeof tape.blocks = []
for (const b of tape.chain(tape.heads.get('star-poet'))) {
  if (b.hash === sp1.call.hash) break
  starLine.push(b)
}
const sysCell = starLine.find((b) => b.type === 'set' && b.payload?.key === 'system/star-poet')!
assert.ok(sysCell, "the agent's law is a cell on its own line")
assert.equal(sysCell.payload.at, 'system/poet', 'the law cell carries the ADDRESS — re-binding upgrades the agent')
assert.equal(sysCell.parents.length, 2, 'the set-time pin rides the merge')
const echoCell = starLine.find((b) => b.type === 'set' && b.payload?.key === 'tools/echo')!
assert.equal(echoCell.payload.at, 'text/echo', 'a granted cell keeps its entry point')
const openingArgs = starLine.find((b) => b.type === 'user')!
assert.match(String(openingArgs.payload), /"topic": "stars"/, 'the args are the opening message — the first input')

// THE DELIVERY: each turn's final reply lands on the spawner's line as a
// quoting message — the reply lives once, on the line that said it — and
// the agent LIVES ON: a delivery ends a turn, never a life. The envelope
// states the truth the reader cannot see: between turns the line WAITS —
// there is no background work to wait for.
const delivery = tape.blocks.find((b) => b.type === 'user' && b.by === 'star-poet')!
assert.ok(delivery, 'the reply arrives as a message')
assert.equal(delivery.parents.length, 2, "the delivery merges the agent's line")
assert.equal(
  delivery.payload.head,
  '[star-poet — the line WAITS: it acts again only when input lands on it]',
  'the envelope rides the block and states the waiting truth',
)
assert.equal(
  String(tape.get(delivery.parents[1]!)!.payload),
  'a verse about stars',
  'the reply lives once, on the agent line',
)
assert.ok(tape.heads.has('star-poet'), 'a delivered reply closes NOTHING — the agent waits for its next input')
{
  const win = messages(tape, machine.root.tip, BUDGETS)
  const it = win.find((m) => m.role === 'user' && m.text.startsWith('[star-poet'))
  assert.ok(
    it && 'text' in it && it.text.includes('a verse about stars'),
    'the window speaks the delivery quote',
  )
}
const starChain = [...tape.chain(delivery.parents[1]!)].map((b) => b.hash)
assert.ok(starChain.includes(sp1.call.hash), "the agent's line roots at its call site")

// The wake: the owner turned on the deliveries.
const lastSaid = [...tape.chain(machine.root.tip)].find(
  (b) => b.type === 'assistant' && b.by === 'berry',
)!
assert.equal(String(lastSaid.payload), 'the verse arrived')

// The code process delivered and CLOSED: its settled output lives on its
// named line as its own blocks — stdout lives once — the exit's delivery
// quotes the tip, and the line signs its closing before delivering.
const bgDelivery = tape.blocks.find((b) => b.type === 'user' && b.by === 'bg-proc')!
assert.ok(bgDelivery, 'the exit delivers as a message')
assert.equal(bgDelivery.payload.head, '[process bg-proc done]')
assert.match(String(tape.get(bgDelivery.parents[1]!)!.payload), /bg-ok/)
const bgChain = [...tape.chain(bgDelivery.parents[1]!)]
assert.ok(
  bgChain.some((b) => b.type === 'assistant' && b.by === 'bg-proc' && /bg-ok/.test(String(b.payload))),
  "the stream lives on the process's line, as its own blocks",
)
assert.ok(bgChain.map((b) => b.hash).includes(sp2.call.hash), 'the process line roots at its call site')
assert.ok(!tape.heads.has('bg-proc'), 'the exit closes the line — a one-shot process has no life to keep')
assert.match(
  String(tape.get(tape.names.get('bg-proc')!)!.payload),
  /bg-ok/,
  'the closing ref re-binds the name to the finished tip',
)
assert.ok(
  tape.blocks.some((b) => closes(b) === 'bg-proc'),
  'the line signs its own closing — the one signature every reader recognizes',
)
assert.equal(tape.runs.size, 0, 'a delivery on the tape clears its register')

// The silent agent: no delivery — its verse lives on its line, and silence
// ends nothing.
assert.ok(
  !tape.blocks.some((b) => b.type === 'user' && b.by === 'quiet-poet'),
  'deliver "none" stays silent',
)
assert.ok(
  [...tape.chain(tape.heads.get('quiet-poet')!)].some((b) =>
    String(b.payload).includes('a verse about silence'),
  ),
  'the silent agent worked — its verse lives on its line, by name',
)
assert.ok(tape.heads.has('quiet-poet'), 'silence delivers nothing and ends nothing — the agent lives')

// BARE sys_kill: the courier answered and ended its OWN line from its own
// step — death is an act, never a shape.
const ce1 = tape.blocks.find((b) => b.type === 'result' && b.payload?.id === 'ce1')!
assert.match(String(ce1.payload.output), /ending — this turn is line "courier"'s last/)
assert.ok(!tape.heads.has('courier'), 'the agent is gone — by its own act, never by a silent reply')
assert.equal(
  String(tape.get(tape.names.get('courier')!)!.payload),
  'delivered',
  'the closing ref binds the name to the newest reply — content outlives state',
)
assert.ok(
  tape.blocks.some((b) => closes(b) === 'courier'),
  'the line signs its own closing — the one signature every reader recognizes',
)

// ── the resident: a second input earns a second turn — behavior, not a flag ──

machine.root.append('user', 'send more', 'user')
await machine.turn()
await machine.settled()

const a2r = tape.blocks.find((b) => b.type === 'result' && b.payload?.id === 'a2')!
assert.match(String(a2r.payload.output), /bytes → line "star-poet" as a quoting block/)
const nudge = tape.blocks.find((b) => b.type === 'user' && b.by === 'berry' && b.payload?.head === '[berry]')!
assert.ok(nudge, 'sys_out into a living line lands the block as a quote')
assert.equal(
  String(tape.get(nudge.parents[1]!)!.payload),
  'more please',
  'the quote names the block — the words live once',
)
const starDeliveries = tape.blocks.filter((b) => b.type === 'user' && b.by === 'star-poet')
assert.equal(starDeliveries.length, 2, 'the second input earned a second turn and a second delivery')
assert.equal(
  String(tape.get(starDeliveries[1]!.parents[1]!)!.payload),
  'a second verse about stars',
  'the agent answered its NEW input — a resident of its channel, never a one-shot tool',
)
assert.ok(tape.heads.has('star-poet'), 'still alive — silence between turns is waiting, never death')

// ── liveness is readable: sys_read states the law at every look ─────────────

machine.root.append('user', 'inspect lines', 'user')
await machine.turn()
const g7 = tape.blocks.find((b) => b.type === 'result' && b.payload?.id === 'g7')!
assert.match(
  String(g7.payload.output),
  /^\[line "quiet-poet" is LIVE — the machine steps it/,
  'reading a stepped line states its life — and the law: waiting is ending your turn',
)
const g8 = tape.blocks.find((b) => b.type === 'result' && b.payload?.id === 'g8')!
assert.match(String(g8.payload.output), /^\[line "star-poet" is LIVE — the machine steps it/)

// THE SCREEN STATUS LAW (the compositor's seam, pinned on a real tape):
// a spawned agent's screen ends by the closing signature — the core's one
// liveness reader — never by the spawn's ack, never by a delivery.
{
  const scr2 = screensOf(tape.blocks as unknown[])
  const star = [...scr2.all.values()].find((w) => w.name === 'star-poet')
  assert.ok(star, 'the birth ref names the agent screen')
  assert.ok(!star!.done, "a living agent's screen never reads done — deliveries are turns, not closure")
}

// ── death is an act: sys_kill ────────────────────────────────────────────────

machine.root.append('user', 'end the poet', 'user')
await machine.turn()
await machine.settled()

const en1 = tape.blocks.find((b) => b.type === 'result' && b.payload?.id === 'en1')!
assert.match(String(en1.payload.output), /killed "star-poet"/)
assert.ok(!tape.heads.has('star-poet'), 'the head retires — the register file holds only the living')
assert.equal(
  String(tape.get(tape.names.get('star-poet')!)!.payload),
  'a second verse about stars',
  'the closing ref binds the name to the newest reply — content outlives state',
)
assert.ok(tape.blocks.some((b) => closes(b) === 'star-poet'), 'the closing signature is on the tape')
{
  const scr3 = screensOf(tape.blocks as unknown[])
  const star = [...scr3.all.values()].find((w) => w.name === 'star-poet')
  assert.ok(star!.done, 'the closing ref ends the screen — the one liveness reader')
}

// ── the incarnation: a closed name re-binds; only a LIVING name qualifies ───

machine.root.append('user', 'poet again', 'user')
await machine.turn()
await machine.settled()

const sp5 = find('sp5')
assert.notEqual(sp5.result.payload.fault, true, 'reusing a closed name is not a fault')
assert.match(String(sp5.result.payload.output), /spawned agent "star-poet"/)
assert.ok(
  !/star-poet@/.test(String(sp5.result.payload.output)),
  "the respawn IS the name's next incarnation — no suffix",
)
assert.match(
  String(find('sp6').result.payload.output),
  /spawned agent "star-poet@[0-9a-f]{12}"/,
  'a LIVING name is qualified with the site — the ack states the name that stands',
)
assert.match(
  String(find('sp7').result.payload.output),
  /spawned agent "user@[0-9a-f]{12}"/,
  "the port's reserved actors are never a line's name",
)
assert.ok(tape.heads.has('star-poet'), 'the name lives again — same name, next life')

// ── view/floor: the window grounds at a cell; the image never does ──────────

// The machine floors its own window at a named block: the very next turn
// sees the ground as its oldest item — compaction is this cell plus a
// summary, policy over one mechanism.
machine.root.append('set', { key: 'view/floor', at: 'answer' }, 'berry')
machine.root.append('user', 'ground check', 'user')
await machine.wake()
const ground = tape.get(tape.names.get('answer')!)!
const first = lastContext!.messages[0]!
assert.ok(
  first.role === 'assistant' && first.text === 'branching out',
  'the floor block is the window ground — inclusive',
)
assert.ok(
  !lastContext!.messages.some((it) => it.role === 'user' && it.text === 'go'),
  'below the floor is unseen',
)
assert.ok(
  lastContext!.tools.some((t) => t.name === 'poet'),
  'cells laid below the floor still equip — the fold never reads the floor',
)

// The region resolves through the one resolver; the set-time pin speaks
// when the address dies.
assert.equal(foldImage(tape, machine.root.tip).view.get('floor'), ground.hash)
machine.root.merge('set', { key: 'view/floor', at: 'no-such-name-xyz' }, 'berry', ground.hash)
assert.equal(
  foldImage(tape, machine.root.tip).view.get('floor'),
  ground.hash,
  'a dead address falls back to the set-time pin — never silently mute',
)

// An address cycle cannot hang the fold: resolve never recurses, so a
// degenerate a→b→a pair settles by set-time pins — here, with none, both
// keys go silent. Termination is the invariant; muteness is the author's.
machine.root.append('set', { key: 'system/cyc-a', at: 'system/cyc-b' }, 'berry')
machine.root.append('set', { key: 'system/cyc-b', at: 'system/cyc-a' }, 'berry')
const cycled = foldImage(tape, machine.root.tip)
assert.ok(!cycled.system.has('system/cyc-a') && !cycled.system.has('system/cyc-b'))

// Clearing lifts the floor: the whole line is the window again.
machine.root.append('set', { key: 'view/floor', value: null }, 'berry')
assert.equal(foldImage(tape, machine.root.tip).view.get('floor'), undefined)
assert.ok(
  messages(tape, machine.root.tip, BUDGETS).some((it) => it.role === 'user' && it.text === 'go'),
  'clearing the floor restores the unbounded walk',
)

// ── the eyes are registers: a restart earns no turn over seen lines ─────────

const resumedTape = new Tape(
  new JsonlStore(file),
  sha256,
  new FsRegisterStore(file + '.regs'),
  new FsBlobStore(file + '.blobs'),
)
const dead: Model = {
  id: 'scripted',
  async complete(): Promise<StepOutput> {
    throw new Error('a seen line earned a turn')
  },
}
const m2 = new Machine({
  tape: resumedTape,
  model: dead,
  peripheral: new ShellPeripheral(join(dir, '.berry')),
  redact,
  defer: nodeDefer,
})
assert.equal(m2.saw, machine.saw, 'the eye survives the restart — a register, not RAM')
const quiet2 = resumedTape.blocks.length
await m2.wake()
assert.equal(resumedTape.blocks.length, quiet2, 'a restart + wake sweep over seen lines writes nothing')

// ── the operator's hard reset: the tape FILE is the single source of truth ──

// Rewind to the poet's call site: everything after it — blocks, names,
// blobs — must be derived away, and a world reloaded from the files must
// see exactly the tape as of that block.
const cutAt = poet.call.hash
const whole = tape.blocks.length
const stats = resetTape(file, cutAt)
const wound = new Tape(new JsonlStore(file), sha256, new FsRegisterStore(file + '.regs'))
assert.equal(wound.blocks.length + stats.dropped, whole, 'kept + dropped = the whole tape')
assert.equal(wound.blocks.at(-1)!.hash, cutAt, 'the chosen block is the new tip')
assert.equal(wound.heads.get('berry'), cutAt, 'the root line moved to the chosen block')
assert.equal(wound.heads.size, 1, 'every other head dies with the rewind — the reset vector alone stands')
assert.ok(!wound.names.has('answer') && !wound.names.has('star-poet'), 'names bound after the cut are gone')
assert.ok(!wound.heads.has('quiet-poet'), 'heads other than the root die with the rewind')
assert.ok(wound.names.has('text/echo'), 'names bound before the cut survive — replayed from the log, no sidecar')
assert.ok(foldImage(wound, cutAt).tools['echo'], 'the fold sees the world as of the cut — the later clearing never happened')
const surviving = readdirSync(file + '.blobs')
assert.ok(!surviving.includes(String(bin.payload.blob)), 'blobs referenced only after the cut are swept')
assert.ok(surviving.includes(String(lawBlock.payload.blob)), 'seed blobs brought in before the cut survive')
assert.throws(() => resetTape(file, 'f'.repeat(64)), /nothing to reset/, 'an unknown block refuses loudly')

// After a rewind the register file holds no eyes: a conservative one
// derives from the agent's newest words on the surviving log, and a
// wake stays a no-op — never a spurious turn, never a lost act.
const woundFull = new Tape(
  new JsonlStore(file),
  sha256,
  new FsRegisterStore(file + '.regs'),
  new FsBlobStore(file + '.blobs'),
)
const m3 = new Machine({
  tape: woundFull,
  model: dead,
  peripheral: new ShellPeripheral(join(dir, '.berry')),
  redact,
  defer: nodeDefer,
})
assert.ok(m3.saw && woundFull.get(m3.saw)?.type === 'assistant', 'the eye re-derives from the tape')
const quiet3 = woundFull.blocks.length
await m3.wake()
assert.equal(woundFull.blocks.length, quiet3, 'the derived eye is conservative — no turn over answered history')

// ── the seal's boundary is outside INPUT — never the machine's own noise ────

// A fault trace, a button pressed, the author's own bytes: all of them
// land on the line mid-ritual, and none of them may cut the equipment
// span — or a birth would be lobotomized by timing. Foreign words do cut:
// the previous outside input, and a delivery alike.
{
  const wt = new Tape(new JsonlStore(join(dir, 'witness.jsonl')), sha256)
  const line = new Branch(wt, undefined, 'berry')
  line.append('set', { key: 'tools/w0', value: { description: 'w0' } }, 'berry')
  line.append('user', 'equip', 'user')
  line.append('set', { key: 'tools/w1', value: { description: 'w1' } }, 'berry')
  line.append('user', 'fault: weather', 'core') // the machine's own trace
  line.append('call', { id: 'px', name: 'ping', args: '{}' }, 'port') // a button
  line.append('result', { id: 'px', name: 'ping', output: 'pong' }, 'port')
  line.append('data', { blob: 'f'.repeat(64), size: 1 }, 'berry') // its own bytes
  line.append('set', { key: 'tools/w2', value: { description: 'w2' } }, 'berry')
  const prompt = line.append('assistant', 'You are w.', 'berry')
  const bound = line.append('ref', { name: 'agent/w', at: prompt.hash }, 'berry')
  const w = imageAt(wt, prompt.hash, bound.hash)
  assert.ok(
    w.tools['w1'] && w.tools['w2'],
    "the machine's trace and the periphery's acts never cut the span",
  )
  assert.ok(!w.tools['w0'], 'the previous outside input bounds the span')

  line.append('user', '[x-agent] hi', 'x-agent') // a delivery: foreign words
  line.append('set', { key: 'tools/w3', value: { description: 'w3' } }, 'berry')
  const prompt2 = line.append('assistant', 'You are w2.', 'berry')
  const bound2 = line.append('ref', { name: 'agent/w2', at: prompt2.hash }, 'berry')
  const w2 = imageAt(wt, prompt2.hash, bound2.hash)
  assert.ok(w2.tools['w3'], 'the span reaches back to the delivery')
  assert.ok(!w2.tools['w2'] && !w2.tools['w1'], 'a delivery is outside input — it cuts')

  // THE GRANT: one set naming an existing cell hands it down whole — value
  // and entry point — a reference, never a copy. A same-key grant names
  // the prior cell, never itself; a systool-shaped cell (no entry point)
  // grants as itself; a non-cell target stays a bare link.
  line.append('user', 'grant check', 'user')
  line.append('set', { key: 'tools/src', value: { description: 'the source' }, at: 'text/src' }, 'berry')
  line.append('set', { key: 'tools/sys_x', value: { description: 'a gesture' } }, 'berry')
  line.append('user', 'equip by grant', 'user')
  line.append('set', { key: 'tools/src', at: 'tools/src' }, 'berry') // same-key grant
  line.append('set', { key: 'tools/handed', at: 'tools/src' }, 'berry') // renamed grant
  line.append('set', { key: 'tools/sys_x', at: 'tools/sys_x' }, 'berry') // systool grant
  line.append('set', { key: 'tools/link', at: 'agent/w' }, 'berry') // non-cell: bare link
  const prompt3 = line.append('assistant', 'You are g.', 'berry')
  const bound3 = line.append('ref', { name: 'agent/g', at: prompt3.hash }, 'berry')
  const g = imageAt(wt, prompt3.hash, bound3.hash)
  assert.equal(
    (g.tools['src']!.value as { description?: string }).description,
    'the source',
    'a same-key grant inherits the prior cell — resolution starts below the grant',
  )
  assert.equal(g.tools['src']!.at, 'text/src', 'the entry point rides the grant, as written')
  assert.equal(
    (g.tools['handed']!.value as { description?: string }).description,
    'the source',
    'a renamed grant inherits the source cell whole',
  )
  assert.equal(
    (g.tools['sys_x']!.value as { description?: string }).description,
    'a gesture',
    'a systool-shaped cell grants as itself',
  )
  assert.equal(g.tools['sys_x']!.at, undefined, 'no entry point appears from nowhere')
  assert.equal(g.tools['link']!.value, null, 'a non-cell target stays a bare link')

  // A grant cycle through late-bound names cannot hang the fold: names
  // resolve at every fold, so two grants can come to name each other —
  // the hop budget terminates the follow into a bare link. Termination
  // is the invariant; muteness is the author's own error.
  const c1 = line.append('set', { key: 'tools/c1', at: 'cycle-b' }, 'berry')
  const c2 = line.append('set', { key: 'tools/c2', at: 'cycle-a' }, 'berry')
  line.append('ref', { name: 'cycle-a', at: c1.hash }, 'berry')
  line.append('ref', { name: 'cycle-b', at: c2.hash }, 'berry')
  const cy = foldImage(wt, line.tip)
  assert.equal(cy.tools['c1']!.value, null, 'the hop budget ends the ping-pong as a bare link')
  assert.ok(cy.tools['c1'] && cy.tools['c2'], 'the fold terminates and both cells stand')
}

// ── THE ATOMIC GRANT: sys_spawn hands the caller's own cells at birth ───────

// The equip-then-bind ritual is racy in a live machine: a delivery landing
// between the cells and the binding is foreign input that cuts the span,
// and a grant laid after the binding is sealed out until a re-bind (the
// tg-bridge tape: four spawns in a row born "with no tools" while the
// grants stood one block too late). tools named ON the spawn land as grant
// cells on the born line, from the caller's own table alone — you can only
// hand what you hold — and the ack states the table or names the mending act.
{
  const gfile = join(dir, 'grant-spawn.jsonl')
  const gt = new Tape(
    new JsonlStore(gfile),
    sha256,
    new FsRegisterStore(gfile + '.regs'),
    new FsBlobStore(gfile + '.blobs'),
  )
  const gsteps = script([
    { text: 'You are a helper. Reply one line.', calls: [call('gr1', 'sys_ref', { name: 'agent/helper' })] },
    {
      text: '',
      calls: [
        call('gs1', 'sys_spawn', {
          at: 'agent/helper',
          name: 'helper',
          args: 'hi',
          tools: ['echo', 'tools/sys_kill'],
          deliver: 'none',
        }),
      ],
    },
    {
      text: '',
      calls: [call('gs2', 'sys_spawn', { at: 'agent/helper', name: 'bare-helper', args: 'hi', deliver: 'none' })],
    },
    {
      text: '',
      calls: [call('gs3', 'sys_spawn', { at: 'agent/helper', name: 'h3', tools: ['no-such-tool'], deliver: 'none' })],
    },
    {
      text: '',
      calls: [call('gs4', 'sys_spawn', { at: 'text/gecho', name: 'gproc', tools: ['echo'], deliver: 'none' })],
    },
    { text: 'done', calls: [] },
  ])
  const gm = new Machine({
    tape: gt,
    model: {
      id: 'scripted',
      async complete(ctx: Context): Promise<StepOutput> {
        if (ctx.system.startsWith('You are a helper')) return { text: 'ready', calls: [] }
        return gsteps()
      },
    },
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  gm.root.append('set', { key: 'system/berry', value: 'You are the grant root.' }, 'core')
  gm.root.append('set', { key: 'tools/sys_spawn', value: { description: 'spawn' } }, 'berry')
  gm.root.append('set', { key: 'tools/sys_ref', value: { description: 'ref' } }, 'berry')
  gm.root.append('set', { key: 'tools/sys_kill', value: { description: 'end a line' } }, 'berry')
  const gtext = gm.root.append('assistant', '#!/bin/sh\necho "g:$A"', 'berry')
  gm.root.append('ref', { name: 'text/gecho', at: gtext.hash }, 'berry')
  gm.root.append(
    'set',
    { key: 'tools/echo', value: { description: 'echo a value', params: { a: 'the value' } }, at: 'text/gecho' },
    'berry',
  )
  gm.root.append('user', 'spawn with hands', 'user')
  await gm.turn()
  await gm.settled()
  const gres = (id: string) => gt.blocks.find((b) => b.type === 'result' && b.payload.id === id)!

  assert.match(
    String(gres('gs1').payload.output),
    /with tools: echo, sys_kill/,
    'the spawn-time grant states the born table in the ack',
  )
  assert.match(
    String(gres('gs2').payload.output),
    /with no tools — only itself; tools: \["bash"/,
    'a bare birth names the mending act, not only the fact',
  )
  assert.equal(gres('gs3').payload.fault, true, 'an unheld grant refuses the whole spawn')
  assert.match(String(gres('gs3').payload.output), /you can only grant what you hold/)
  assert.match(String(gres('gs3').payload.output), /Callable here: /, 'the refusal names the table the caller does hold')
  assert.ok(!gt.heads.has('h3') && !gt.names.has('h3'), 'a refused spawn births nothing — no half-born line')
  assert.match(
    String(gres('gs4').payload.output),
    /tools were NOT granted — a process runs code, not a table/,
    'a tools grant on a process is stated as the category slip it is',
  )

  // The grant cells land ON the born line as references through the
  // caller's own key, pinned at the declaring cell — and the born table
  // RESOLVES through them: value and entry point inherited whole.
  const gsite = gt.blocks.find((b) => b.type === 'call' && b.payload.id === 'gs1')!
  const helperLine: typeof gt.blocks = []
  for (const b of gt.chain(gt.heads.get('helper'))) {
    if (b.hash === gsite.hash) break
    helperLine.push(b)
  }
  const grantCell = helperLine.find((b) => b.type === 'set' && b.payload?.key === 'tools/echo')!
  assert.ok(grantCell, 'a spawn-time grant is a cell on the born line')
  assert.equal(grantCell.payload.value, null, 'the grant is a reference, never a copy')
  assert.equal(grantCell.payload.at, 'tools/echo', "the reference reads through the caller's own key")
  assert.equal(grantCell.parents.length, 2, 'the declaring cell rides as the set-time pin')
  const helperTable = foldImage(gt, gt.heads.get('helper'), gsite.hash).tools
  assert.equal(
    (helperTable['echo']!.value as { description?: string }).description,
    'echo a value',
    'the born table inherits the granted cell whole',
  )
  assert.equal(helperTable['echo']!.at, 'text/gecho', 'the entry point rides the grant')
  assert.equal(
    (helperTable['sys_kill']!.value as { description?: string }).description,
    'end a line',
    'a systool cell grants at spawn the same way',
  )
}

// ── THE ENVIRONMENT: a runtime secret moves off the record before it lands ──

// The window law knew only the host environment — a credential arriving
// mid-life (a token the operator pastes) had no way in at all: it landed
// raw six times on one tape while a wrapper file existed only to smuggle
// it into a spawn's environment. sys_set("secret/<NAME>") is the door:
// the value moves into the environment file BEFORE the call block lands,
// the tape keeps only the mark, $NAME stands in every call and every
// spawned process, and any window of the value redacts from then on.
{
  const shome = join(dir, 'secret-home')
  mkdirSync(shome, { recursive: true })
  const sfile = join(shome, 'tape.jsonl')
  const st = new Tape(
    new JsonlStore(sfile),
    sha256,
    new FsRegisterStore(sfile + '.regs'),
    new FsBlobStore(sfile + '.blobs'),
  )
  const secrets = new Secrets(shome)
  const TOKEN = '8845547325-AA-live-telegram-token-4242'
  const PROBE = '#!/bin/sh\necho "have=${TG_BOT_TOKEN:+yes}"'
  const ssteps = script([
    { text: PROBE, calls: [call('sc0', 'sys_ref', { name: 'text/probe' })] },
    {
      text: 'Registering the pasted token; it never lands again.',
      calls: [call('sc1', 'sys_set', { key: 'secret/tg-bot token', value: TOKEN })],
    },
    {
      text: '',
      calls: [
        call('sc2', 'bash', {
          command: 'echo "len=${#TG_BOT_TOKEN}"; printf %s "$TG_BOT_TOKEN" | head -c 12; echo',
        }),
      ],
    },
    { text: '', calls: [call('sc3', 'sys_spawn', { at: 'text/probe', name: 'probe', deliver: 'none' })] },
    { text: '', calls: [call('sc4', 'sys_set', { key: 'secret/short', value: 'tiny' })] },
    { text: '', calls: [call('sc5', 'sys_set', { key: 'secret/TG_BOT_TOKEN' })] },
    { text: 'done', calls: [] },
  ])
  const sm = new Machine({
    tape: st,
    model: {
      id: 'scripted',
      async complete(): Promise<StepOutput> {
        return ssteps()
      },
    },
    peripheral: new ShellPeripheral(shome, () => secrets.values()),
    redact: (t: string) => redact(t, process.env, secrets.values()),
    secrets,
    defer: nodeDefer,
  })
  sm.root.append('set', { key: 'system/berry', value: 'You are the secret root.' }, 'core')
  sm.root.append('set', { key: 'tools/sys_set', value: { description: 'set' } }, 'berry')
  sm.root.append('set', { key: 'tools/sys_ref', value: { description: 'ref' } }, 'berry')
  sm.root.append('set', { key: 'tools/sys_spawn', value: { description: 'spawn' } }, 'berry')
  const sbash = sm.root.append('assistant', seedText('tools/bash'), 'berry')
  sm.root.append('ref', { name: 'text/bash', at: sbash.hash }, 'berry')
  sm.root.append(
    'set',
    { key: 'tools/bash', value: { description: 'run a command', params: { command: 'the command' } }, at: 'text/bash' },
    'berry',
  )
  // The paste: the one copy the machine cannot prevent — it lands before
  // anything knows it is a secret. Everything after must never repeat it.
  sm.root.append('user', `Use this token to access the HTTP API:\n${TOKEN}\nKeep it safe.`, 'user')
  await sm.turn()
  await sm.settled()
  const sres = (id: string) => st.blocks.find((b) => b.type === 'result' && b.payload.id === id)!
  const scall = (id: string) => st.blocks.find((b) => b.type === 'call' && b.payload.id === id)!

  // THE witness: the tape file holds the value exactly once — the paste —
  // and never again: not in the registering call, not in the cell, not in
  // any output. An append-only record cannot forget; it can refuse to repeat.
  const staped = readFileSync(sfile, 'utf8')
  assert.equal(staped.split(TOKEN).length - 1, 1, 'the value stands on the tape exactly once — the paste, nothing after')
  // THE CLASS PIN (the re-paste tape): a stateless reader's only memory
  // of its own act is the record — and a mark that only said "redacted"
  // in its own call args read as "I passed a placeholder", so the model
  // asked the user to paste the secret again: redaction soliciting the
  // second leak. Every mark COUNTS the real chars it scrubbed — the
  // masked call, the cell, the ack all carry the evidence.
  const mark = `[$TG_BOT_TOKEN: ${TOKEN.length} chars redacted]`
  assert.ok(
    String(scall('sc1').payload.args).includes(mark),
    'the registering call block lands masked AND counting — its args can never read as a passed placeholder',
  )
  const secretCell = st.blocks.find((b) => b.type === 'set' && b.payload?.key === 'secret/tg-bot token')!
  assert.equal(secretCell.payload.value, mark, 'the cell keeps the counting mark, never the value')
  assert.match(
    String(sres('sc1').payload.output),
    /secret\/tg-bot token → the environment: took 38 chars off the record; \$TG_BOT_TOKEN stands in every call/,
    'the ack counts what was taken and teaches the working address — a messy key lands on the one canonical $NAME',
  )
  assert.match(
    String(sres('sc1').payload.output),
    /a mark is PROOF the live value flowed.*Prove the secret by USING/,
    'the ack names the only verification there is — use, never sight',
  )

  // Delivery: the very next bash call reads $TG_BOT_TOKEN — and the
  // 12-char window it prints lands as the mark, not as twelve live chars.
  const sbashOut = answered(st, sres('sc2'))
  assert.match(sbashOut, new RegExp(`len=${TOKEN.length}`), 'the secret stands in a call environment, full length')
  assert.ok(
    sbashOut.includes('[$TG_BOT_TOKEN: 12 chars redacted]'),
    'a printed window lands as the mark counting ITS run — sight now yields evidence a live value flowed',
  )

  // A spawned process reads the same environment — no wrapper, no .env
  // file, no value in args: the whole smuggling detour is dead.
  await until(
    () => st.blocks.some((b) => b.by === 'probe' && b.type === 'assistant' && String(b.payload).includes('have=yes')),
    'the spawned process sees $TG_BOT_TOKEN',
  )

  // Below the redaction window a value is unscrubable — stated at the act.
  assert.match(
    String(sres('sc4').payload.output),
    /shorter than the redaction window/,
    'an unscrubable secret is named at the act, not discovered at the leak',
  )

  // Clearing drops the variable from the environment file; the paste-time
  // copy stays — the tape is eternal, rotation is the honest cure.
  assert.match(String(sres('sc5').payload.output), /cleared secret\/TG_BOT_TOKEN/)
  const senv = readFileSync(join(shome, 'secrets.env'), 'utf8')
  assert.ok(!senv.includes('TG_BOT_TOKEN'), 'a cleared secret leaves the environment file')
  assert.ok(senv.includes('SHORT=tiny'), 'the file is dotenv — the operator edits the same door')
}

// ── the paste precedes the declaration: the projection is the boundary ──────

// A secret's value always lands BEFORE the machine learns it is one —
// the BotFather paste on the tg-bridge tape carried the live token into
// a user block that sys_set("secret/…") only masked a moment LATER, and
// every future window re-served the raw paste, one retype away from a
// second landing. An append-only tape cannot forget; every look at it
// can refuse to repeat: the step's view, a sys_read page, and the
// model's own landing words all pass the boundary redactor, so the
// declaration retroactively scrubs every future sight of the paste.
{
  const phome = join(dir, 'paste-home')
  mkdirSync(phome, { recursive: true })
  const pfile = join(phome, 'tape.jsonl')
  const pt = new Tape(
    new JsonlStore(pfile),
    sha256,
    new FsRegisterStore(pfile + '.regs'),
    new FsBlobStore(pfile + '.blobs'),
  )
  const psecrets = new Secrets(phome)
  const PTOKEN = '9911223344:BB-pasted-before-declared-XYZW'
  let paste: { hash: string }
  let readView: Context | undefined
  let pstep = 0
  const pm = new Machine({
    tape: pt,
    model: {
      id: 'scripted',
      async complete(ctx: Context): Promise<StepOutput> {
        pstep++
        if (pstep === 1)
          return { text: '', calls: [call('pd1', 'sys_set', { key: 'secret/API_TOKEN', value: PTOKEN })] }
        if (pstep === 2) {
          readView = ctx
          return { text: '', calls: [call('pd2', 'sys_read', { at: paste.hash })] }
        }
        // The retype — the model repeating what it met — must land as the mark.
        return { text: `noting it down: ${PTOKEN}`, calls: [] }
      },
    },
    peripheral: new ShellPeripheral(phome, () => psecrets.values()),
    redact: (t: string) => redact(t, process.env, psecrets.values()),
    secrets: psecrets,
    defer: nodeDefer,
  })
  pm.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  pm.root.append('set', { key: 'tools/sys_set', value: { description: 'set' } }, 'core')
  pm.root.append('set', { key: 'tools/sys_read', value: { description: 'read' } }, 'core')
  paste = pm.root.append('user', `Use this token:\n${PTOKEN}\nKeep it safe.`, 'user')
  await pm.turn()
  const pmark = `[$API_TOKEN: ${PTOKEN.length} chars redacted]`
  // The step AFTER the declaration: the same paste block now reaches the
  // window as the mark — the raw value cannot be seen again.
  assert.ok(readView, 'the read step ran')
  assert.ok(
    !readView!.messages.some((m) => 'text' in m && typeof m.text === 'string' && m.text.includes(PTOKEN)),
    'no window after the declaration carries the raw paste',
  )
  assert.ok(
    readView!.messages.some((m) => 'text' in m && typeof m.text === 'string' && m.text.includes(pmark)),
    'the paste rides the window as the counting mark — evidence, never absence',
  )
  const pread = pt.blocks.find((b) => b.type === 'result' && (b.payload as any)?.id === 'pd2')!
  assert.ok(
    !String((pread.payload as any).output).includes(PTOKEN) &&
      String((pread.payload as any).output).includes(pmark),
    'a sys_read page of the paste block wears the mark — read reaches any block, redacted',
  )
  const pecho = pt.blocks.find(
    (b) => b.type === 'assistant' && String(b.payload).startsWith('noting it down'),
  )!
  assert.equal(
    pecho.payload,
    `noting it down: ${pmark}`,
    "the model's own words are the third door onto the tape — a retyped credential lands as the mark",
  )
  const ptaped = readFileSync(pfile, 'utf8')
  assert.equal(
    ptaped.split(PTOKEN).length - 1,
    1,
    'the tape file holds the value exactly once — the paste; every later landing refused to repeat it',
  )
}

// ── the run table: a restart re-opens the runs a crash cut short ────────────

// A spawn's promise — "its reply will arrive" — is backed by the tape and
// the registers, never by a process. Stage the crash: a run registered,
// its seed laid, never opened; and a run finished but undelivered. A fresh
// machine must pay both debts, then hold no registers. (Agents need no
// such table — their witness is the block after this one.)
{
  const rfile = join(dir, 'resume.jsonl')
  const rt = new Tape(new JsonlStore(rfile), sha256, new FsRegisterStore(rfile + '.regs'))
  const rblobs = new FsBlobStore(rfile + '.blobs')
  const rmain = new Branch(rt, undefined, 'berry')
  rmain.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  rmain.append('user', 'go', 'user')
  rmain.append('set', { key: 'tools/sys_spawn', value: { description: 'spawn' } }, 'berry')
  rmain.append('set', { key: 'tools/sys_read', value: { description: 'read' } }, 'berry')
  const sh = rmain.append('assistant', '#!/bin/sh\necho "re-run-ok"', 'berry')
  rmain.append('ref', { name: 'text/sh', at: sh.hash }, 'berry')
  const site = rmain.append(
    'call',
    { id: 'spR', name: 'sys_spawn', args: JSON.stringify({ at: 'text/sh', name: 'redo-proc' }) },
    'berry',
  )
  rmain.append('ref', { name: 'redo-proc', at: site.hash }, 'berry')
  rt.setRun('redo-proc', site.hash)
  new Branch(rt, site.hash, 'redo-proc').append('user', '{}', 'berry')

  const dsite = rmain.append(
    'call',
    { id: 'spD', name: 'sys_spawn', args: JSON.stringify({ at: 'text/x', name: 'done-proc' }) },
    'berry',
  )
  rmain.append('ref', { name: 'done-proc', at: dsite.hash }, 'berry')
  rt.setRun('done-proc', dsite.hash)
  const dbr = new Branch(rt, dsite.hash, 'done-proc')
  dbr.append('user', '{}', 'berry')
  const dout = dbr.append('assistant', 'already-done', 'done-proc')
  // The crash landed between the closing signature and the delivery: the
  // line signed itself finished — resume re-delivers, never re-runs.
  dbr.append('ref', { name: 'done-proc', at: dout.hash }, 'done-proc')

  // A DEGRADED call's leash: the site is the TOOL's own call block — no
  // sys_spawn anywhere — and resume derives the text from the site itself:
  // the tool name in the payload, the table folded at the site.
  rmain.append('set', { key: 'tools/sh-tool', at: 'text/sh' }, 'berry')
  const gsite = rmain.append(
    'call',
    { id: 'spG', name: 'sh-tool', args: JSON.stringify({ a: '5' }) },
    'berry',
  )
  rmain.append('ref', { name: 'deg-proc', at: gsite.hash }, 'berry')
  rt.setRun('deg-proc', gsite.hash)
  new Branch(rt, gsite.hash, 'deg-proc').append('user', JSON.stringify({ a: '5' }), 'berry')

  const reborn = new Tape(new JsonlStore(rfile), sha256, new FsRegisterStore(rfile + '.regs'), rblobs)
  assert.equal(
    reborn.runs.get('redo-proc'),
    site.hash,
    'the run table survives the restart — a register, not RAM',
  )
  let rphase = 1
  const rmodel: Model = {
    id: 'scripted',
    async complete(): Promise<StepOutput> {
      if (rphase === 2) {
        rphase = 3
        return {
          text: '',
          calls: [
            { id: 'sp9', tool: 'sys_spawn', args: JSON.stringify({ at: 'text/sh', name: 'redo-proc' }) },
          ],
        }
      }
      if (rphase === 3) return { text: 'respawned', calls: [] }
      if (rphase === 4) {
        rphase = 5
        return {
          text: '',
          calls: [
            { id: 'rd1', tool: 'sys_read', args: JSON.stringify({ at: 'redo-proc' }) },
            { id: 'rd2', tool: 'sys_read', args: JSON.stringify({ at: 'berry' }) },
          ],
        }
      }
      if (rphase === 5) return { text: 'checked', calls: [] }
      return { text: 'noted', calls: [] } // the root, woken by the deliveries
    },
  }
  const rm = new Machine({
    tape: reborn,
    model: rmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  assert.deepEqual(
    rm.resume().sort(),
    ['deg-proc', 'done-proc', 'redo-proc'],
    'registered runs re-open at start — spawned and degraded leashes alike',
  )
  await rm.settled()

  const rdel = reborn.blocks.find((b) => b.type === 'user' && b.by === 'redo-proc')!
  assert.ok(rdel, 'the resumed run delivers')
  assert.equal(rdel.payload.head, '[process redo-proc done]', 'the envelope rides the block')
  assert.match(
    String(reborn.get(rdel.parents[1]!)!.payload),
    /re-run-ok/,
    'the unrun process re-opened on the peripheral and delivered its stream',
  )
  assert.equal(rdel.parents.length, 2, 'the delivery merges the process line')
  const seeds = [...reborn.chain(reborn.names.get('redo-proc')!)].filter(
    (b) => b.type === 'user' && b.by === 'berry',
  )
  assert.equal(seeds.length, 1, 'the seed is laid once, at birth — a resumed line already holds it')

  // The degraded leash paid its debt through the site's own shape.
  const gdel = reborn.blocks.find((b) => b.type === 'user' && b.by === 'deg-proc')!
  assert.ok(gdel, "a degraded call's leash resumes — the site names the tool, the fold names the text")
  assert.match(
    String(reborn.get(gdel.parents[1]!)!.payload),
    /re-run-ok/,
    'the degraded run re-opened on the peripheral and delivered its stream',
  )

  // The paid runs closed their lines: heads retired, names re-bound.
  assert.ok(
    !reborn.heads.has('redo-proc') && !reborn.heads.has('done-proc') && !reborn.heads.has('deg-proc'),
    'delivered runs hold no heads',
  )
  const ddel = reborn.blocks.find((b) => b.type === 'user' && b.by === 'done-proc')!
  assert.equal(ddel.payload.head, '[process done-proc done]')
  assert.equal(
    String(reborn.get(ddel.parents[1]!)!.payload),
    'already-done',
    'a line that signed its closing delivers without touching the peripheral twice',
  )
  assert.equal(reborn.runs.size, 0, 'a delivery on the tape clears its register')
  assert.equal(
    JSON.parse(readFileSync(rfile + '.regs', 'utf8')).runs,
    undefined,
    'the register file holds no runs once every debt is paid',
  )

  // A closed process's name re-binds: the respawn is its next incarnation —
  // no fault, no suffix; the closing ref will re-bind it to the new tip.
  rm.root.append('user', 'again', 'user')
  rphase = 2
  await rm.turn()
  await rm.settled()
  const sp9 = reborn.blocks.find((b) => b.type === 'result' && b.payload?.id === 'sp9')!
  assert.notEqual(sp9.payload.fault, true, 'reusing a finished process name is not a fault')
  assert.match(String(sp9.payload.output), /spawned "redo-proc"/)
  assert.ok(
    !String(sp9.payload.output).includes('redo-proc@'),
    "a closed name re-binds — the respawn is the name's next incarnation",
  )
  assert.ok(!reborn.heads.has('redo-proc'), 'the second run closed its line too')
  assert.match(
    String(reborn.get(reborn.names.get('redo-proc')!)!.payload),
    /re-run-ok/,
    'the name re-bound to its own new finished tip',
  )

  // Liveness is READABLE: a closed line states its closure at every read
  // — the closing ref is the tip's child, invisible to a backward walk,
  // so without the statement a reader waiting on a finished process would
  // wait forever — and a living agent states its life and the law.
  rm.root.append('user', 'check', 'user')
  rphase = 4
  await rm.turn()
  const rd1 = reborn.blocks.find((b) => b.type === 'result' && b.payload?.id === 'rd1')!
  assert.match(
    String(rd1.payload.output),
    /^\[line "redo-proc" is CLOSED — it ended and will never advance/,
    'reading a finished process says so, on every read',
  )
  const rd2 = reborn.blocks.find((b) => b.type === 'result' && b.payload?.id === 'rd2')!
  assert.match(
    String(rd2.payload.output),
    /^\[line "berry" is LIVE — the machine steps it/,
    'reading a stepped line says the machine steps it',
  )
}

// ── agents survive the restart: the debt is unseen input, paid by the sweep ──

// No table holds an agent anywhere: steppedness is derived — a named head
// whose fold yields a standing prefix. Stage the crash: the birth blocks
// on the tape (system cell, opening input), no turn ever run. The next
// start's wake sweep — the catch-up at the door — replays the unseen
// input from the tape and the agent turns, delivers, and LIVES ON.
{
  const afile = join(dir, 'agents.jsonl')
  const ablobs = new FsBlobStore(afile + '.blobs')
  const at2 = new Tape(new JsonlStore(afile), sha256, new FsRegisterStore(afile + '.regs'), ablobs)
  const amain = new Branch(at2, undefined, 'berry')
  amain.append('user', 'go', 'user')
  const law = amain.append('assistant', 'You are a finisher. Say finish-ok.', 'berry')
  amain.append('ref', { name: 'agent/fin', at: law.hash }, 'berry')
  const site = amain.append(
    'call',
    { id: 'spA', name: 'sys_spawn', args: JSON.stringify({ at: 'agent/fin', name: 'fin' }) },
    'berry',
  )
  amain.append('ref', { name: 'fin', at: site.hash }, 'berry')
  const fline = new Branch(at2, site.hash, 'fin')
  fline.merge('set', { key: 'system/fin', at: 'agent/fin' }, 'berry', law.hash)
  fline.append('user', '{}', 'berry')
  // The crash: no turn ever ran — the opening input is unseen.

  const reAgents = new Tape(new JsonlStore(afile), sha256, new FsRegisterStore(afile + '.regs'), ablobs)
  assert.equal(
    reAgents.heads.get('fin'),
    fline.tip,
    'the head survives the restart; the system cell survives as content — steppedness re-derives',
  )
  const amodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      if (ctx.system.startsWith('You are a finisher')) return { text: 'finish-ok', calls: [] }
      return { text: 'noted', calls: [] }
    },
  }
  const am = new Machine({
    tape: reAgents,
    model: amodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  await am.wake()
  await am.settled()
  const fdel = reAgents.blocks.find((b) => b.type === 'user' && b.by === 'fin')!
  assert.ok(fdel, 'the resumed agent turned and delivered — its debt was the unseen opening input')
  assert.equal(fdel.payload.head, '[fin — the line WAITS: it acts again only when input lands on it]')
  assert.equal(String(reAgents.get(fdel.parents[1]!)!.payload), 'finish-ok')
  assert.ok(reAgents.heads.has('fin'), 'the delivery ended a turn, never the life — the agent still waits')
  const q = reAgents.blocks.length
  await am.wake()
  await am.settled()
  assert.equal(reAgents.blocks.length, q, 'the paid debt earns nothing twice — the eye moved')
}

// ── the quote invariant: omit the copy ONLY when the tip provably speaks it ──

// A prose call whose model says NOTHING leaves its tip at the seed; a
// blind quote there would echo the args back as the answer. The machine
// omits the inline copy only when the tip's spoken text IS the reply.
{
  const qfile = join(dir, 'quote.jsonl')
  const qt = new Tape(
    new JsonlStore(qfile),
    sha256,
    undefined,
    new FsBlobStore(qfile + '.blobs'),
  )
  const muteScript = script([
    { text: '', calls: [call('mu1', 'mute', {})] },
    { text: 'the mute returned', calls: [] },
  ])
  const qmodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      if (ctx.system.startsWith('You are mute')) return { text: '', calls: [] }
      return muteScript()
    },
  }
  const qm = new Machine({
    tape: qt,
    model: qmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  const mtext = qm.root.append('assistant', 'You are mute. Say nothing.', 'berry')
  qm.root.append('ref', { name: 'text/mute', at: mtext.hash }, 'berry')
  qm.root.append(
    'set',
    { key: 'tools/mute', value: { description: 'says nothing' }, at: 'text/mute' },
    'berry',
  )
  qm.root.append('user', 'go quiet', 'user')
  await qm.turn()
  const mu = qt.blocks.find((b) => b.type === 'result' && b.payload.id === 'mu1')!
  assert.equal(mu.parents.length, 2, 'the empty reply still merges its branch')
  assert.equal(
    mu.payload.output,
    '(empty)',
    'an unsaid reply stays inline — never a quote of the seed',
  )
}

// ── the clock: a device on the bus — time enters the world only as content ──

// The machine is timeless; the RTC is peripheral hardware. An alarm is an
// ordinary PROCESS whose text names the clock device (#!clock) and whose args
// carry an ABSOLUTE target — so the run table makes schedules crash-proof
// for free, and the tick arrives as an ordinary delivery: the interrupt.
{
  const kfile = join(dir, 'clock.jsonl')
  const kt = new Tape(
    new JsonlStore(kfile),
    sha256,
    new FsRegisterStore(kfile + '.regs'),
    new FsBlobStore(kfile + '.blobs'),
  )
  const near = new Date(Date.now() + 400).toISOString()
  const armScript = script([
    { text: '#!clock', calls: [call('k1', 'sys_ref', { name: 'text/alarm' })] },
    { text: '', calls: [call('k2', 'sys_spawn', { at: 'text/alarm', name: 'alarm-9am', args: { at: near } })] },
    { text: 'armed', calls: [] },
  ])
  const kmodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      const newest = [...ctx.messages].reverse().find((m) => m.role === 'user')
      const text = newest && 'text' in newest ? newest.text : ''
      if (text.startsWith('[process alarm-9am done]')) return { text: 'the tick woke me', calls: [] }
      return armScript()
    },
  }
  const km = new Machine({
    tape: kt,
    model: kmodel,
    peripheral: new DeviceBus(
      new ShellPeripheral(join(dir, '.berry')),
      new Map([['clock', clockDevice()]]),
    ),
    redact,
    defer: nodeDefer,
  })
  km.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  for (const t of ['sys_ref', 'sys_spawn'])
    km.root.append('set', { key: `tools/${t}`, value: { description: t } }, 'core')
  km.root.append('user', 'arm the alarm', 'user')
  await km.turn()
  assert.equal(kt.runs.size, 1, 'an armed alarm is a run in the run table — a register, not RAM')
  await km.settled()
  const tick = kt.blocks.find((b) => b.type === 'user' && b.by === 'alarm-9am')!
  assert.ok(tick, 'the tick delivers as a message — the interrupt of the clock')
  assert.match(String(kt.get(tick.parents[1]!)!.payload), /^tick @ /)
  assert.equal(
    String([...kt.chain(kt.heads.get('berry'))].find((b) => b.type === 'assistant')!.payload),
    'the tick woke me',
    'the tick is ordinary input: the reactive law earns the turn',
  )
  assert.equal(kt.runs.size, 0, 'the delivery cleared the register')

  // NO DRIFT ACROSS A CRASH: an alarm the downtime overran re-arms at
  // resume and ticks immediately, stamped late — at least once, on the
  // ABSOLUTE target, never re-counted from the restart.
  const overdue = new Date(Date.now() - 5000).toISOString()
  const dfile = join(dir, 'clock-resume.jsonl')
  const dt = new Tape(
    new JsonlStore(dfile),
    sha256,
    new FsRegisterStore(dfile + '.regs'),
    new FsBlobStore(dfile + '.blobs'),
  )
  const dmain = new Branch(dt, undefined, 'berry')
  dmain.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  dmain.append('user', 'go', 'user')
  const atext = dmain.append('assistant', '#!clock', 'berry')
  dmain.append('ref', { name: 'text/alarm', at: atext.hash }, 'berry')
  const asite = dmain.append(
    'call',
    {
      id: 'kR',
      name: 'sys_spawn',
      args: JSON.stringify({ at: 'text/alarm', name: 'overdue', args: { at: overdue } }),
    },
    'berry',
  )
  dmain.append('ref', { name: 'overdue', at: asite.hash }, 'berry')
  dt.setRun('overdue', asite.hash)
  new Branch(dt, asite.hash, 'overdue').append('user', JSON.stringify({ at: overdue }), 'berry')
  // The crash: the wait never finished — the register still owes the tick.

  const dreborn = new Tape(
    new JsonlStore(dfile),
    sha256,
    new FsRegisterStore(dfile + '.regs'),
    new FsBlobStore(dfile + '.blobs'),
  )
  const dmodel: Model = {
    id: 'scripted',
    async complete(): Promise<StepOutput> {
      return { text: 'noted', calls: [] }
    },
  }
  const dm = new Machine({
    tape: dreborn,
    model: dmodel,
    peripheral: new DeviceBus(
      new ShellPeripheral(join(dir, '.berry')),
      new Map([['clock', clockDevice()]]),
    ),
    redact,
    defer: nodeDefer,
  })
  assert.deepEqual(dm.resume(), ['overdue'], 'the surviving alarm re-arms at start')
  await dm.settled()
  const lateTick = dreborn.blocks.find((b) => b.type === 'user' && b.by === 'overdue')!
  assert.ok(lateTick, 'the overrun alarm still ticks — at least once, never silently dropped')
  assert.match(
    String(dreborn.get(lateTick.parents[1]!)!.payload),
    /late by \d+s/,
    'the late tick says so — the absolute target, not a re-count from the restart',
  )
}

// ── mail lands mid-turn: ONE EXCHANGE PER TURN, the arrival is never mail ───

// The dropped-second-ask tape: the user throws a second request into a
// running turn; the model reads it in later views, finishes the first
// task and replies around it. The eye must NOT cover that mail — a turn
// answers one exchange, read at its start, so a mid-turn arrival is
// never this turn's to cover — and the wake's drain earns the arrival
// its own turn as the newest mail. Answered, never silently lost.
{
  const mfile = join(dir, 'midturn.jsonl')
  const mtape = new Tape(
    new JsonlStore(mfile),
    sha256,
    new FsRegisterStore(mfile + '.regs'),
    new FsBlobStore(mfile + '.blobs'),
  )
  let mmachine: Machine
  const mmodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      const spoke = (t: string) =>
        ctx.messages.some((m) => m.role === 'assistant' && 'text' in m && m.text === t)
      if (!spoke('working')) {
        // Mid-step, the user throws in a second ask — it lands at the act,
        // between this view and the next.
        mmachine.root.append('user', 'task two', 'user')
        return { text: 'working', calls: [{ id: 'w1', tool: 'sys_ref', args: JSON.stringify({ name: 'work-1' }) }] }
      }
      if (!spoke('did the first')) return { text: 'did the first', calls: [] } // finishes AROUND the new ask
      return { text: 'did the second', calls: [] } // the drain's turn answers the restated mail
    },
  }
  mmachine = new Machine({
    tape: mtape,
    model: mmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  mmachine.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  mmachine.root.append('set', { key: 'tools/sys_ref', value: { description: 'bind' } }, 'core')
  mmachine.root.append('user', 'task one', 'user')
  await mmachine.turn()
  const ask2 = mtape.blocks.find((b) => b.type === 'user' && b.payload === 'task two')!
  const sawAt = mtape.indexOf(mtape.sawOf('berry')!)!
  assert.ok(
    sawAt < mtape.indexOf(ask2.hash)!,
    'the eye stops below the mid-turn arrival — scrolled-by mail is not covered',
  )
  await mmachine.wake() // the wake the port queued at the arrival
  const second = [...mtape.chain(mtape.heads.get('berry'))].find(
    (b) => b.type === 'assistant' && b.payload === 'did the second',
  )
  assert.ok(second, 'the drain earns the thrown-in ask its own turn — nothing is ever dropped')
  const q2 = mtape.blocks.length
  await mmachine.wake()
  assert.equal(mtape.blocks.length, q2, 'and the follow-up covered it — a third wake is a no-op')
}

// ── the dropped-fetch tape: silence defers, the drain restates, none lost ───

// One to one from a live tape. Ask one lands; the turn runs a call and
// dies into an EMPTY reply (a flaky processor) — silence must DEFER the
// ask, never cover it. Ask two lands; the wake's drain gives ask one a
// turn first, restated as [mail] under the newer ask (the interrupt
// carries its vector), then ask two its own turn as the newest mail.
// Then the ratification half: a mid-turn arrival the model already
// folded into its reply earns a turn that ends in silence — the eye
// advances over it and NOTHING lands: no double answer.
{
  const bfile = join(dir, 'exchange.jsonl')
  const btape = new Tape(
    new JsonlStore(bfile),
    sha256,
    new FsRegisterStore(bfile + '.regs'),
    new FsBlobStore(bfile + '.blobs'),
  )
  let bmachine: Machine
  const answers = new Map([
    ['task one', 'did the first'],
    ['task two', 'did the second'],
  ])
  let flaked = false
  let folded = false
  let ratifyVector = ''
  const bmodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      const newest = [...ctx.messages].reverse().find((m) => m.role === 'user')
      const text = newest && 'text' in newest ? newest.text : ''
      if (!flaked) {
        if (!ctx.messages.some((m) => m.role === 'result'))
          return {
            text: '',
            calls: [
              { id: 'p1', tool: 'sys_ref', args: JSON.stringify({ name: 'probe', at: 'system/berry' }) },
            ],
          }
        flaked = true
        return { text: '', calls: [] } // the flaky empty reply over fresh mail
      }
      if (text === 'task three') {
        // A fourth ask lands mid-step; the reply for THIS view would be
        // stale, so the model keeps working — the next view holds the ask.
        bmachine.root.append('user', 'task four', 'user')
        return {
          text: '',
          calls: [
            { id: 'f1', tool: 'sys_ref', args: JSON.stringify({ name: 'probe2', at: 'system/berry' }) },
          ],
        }
      }
      if (text === 'task four') {
        // The refolded view holds the arrival: the model folds it into the
        // running turn's one reply — YOURS TO TAKE, witnessed.
        folded = true
        return { text: 'did three and four', calls: [] }
      }
      if (folded && text.startsWith('[mail]') && text.includes('task four')) {
        // The ratify turn: the model goes silent ONLY because the vector
        // states the choice — without it this witness lands a double answer.
        ratifyVector = text
        return { text: '', calls: [] }
      }
      const asked = text.startsWith('[mail]')
        ? ([...answers.keys()].find((k) => text.includes(k)) ?? '')
        : text
      const reply = answers.get(asked)
      if (!reply) return { text: 'stray reply', calls: [] }
      answers.delete(asked)
      return { text: reply, calls: [] }
    },
  }
  bmachine = new Machine({
    tape: btape,
    model: bmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  bmachine.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  bmachine.root.append('set', { key: 'tools/sys_ref', value: { description: 'bind' } }, 'core')
  bmachine.root.append('user', 'task one', 'user')
  await bmachine.wake()
  assert.equal(
    btape.sawOf('berry'),
    undefined,
    'an empty reply over an unanswered ask defers it — the eye stays put, silence never buries',
  )
  bmachine.root.append('user', 'task two', 'user')
  await bmachine.wake()
  const count = (t: string) =>
    btape.blocks.filter((b) => b.type === 'assistant' && b.payload === t).length
  assert.equal(count('did the first'), 1, 'the deferred ask earns the drain’s first turn, restated as [mail]')
  assert.equal(count('did the second'), 1, 'the newer ask earns its own turn as the newest mail — never dropped')
  const q3 = btape.blocks.length
  await bmachine.wake()
  assert.equal(btape.blocks.length, q3, 'the drain covered everything — a further wake is a no-op')
  bmachine.root.append('user', 'task three', 'user')
  await bmachine.wake()
  assert.equal(count('did three and four'), 1, 'the mid-turn ask was folded into the running reply')
  const ask4 = btape.blocks.find((b) => b.type === 'user' && b.payload === 'task four')!
  assert.ok(
    btape.indexOf(btape.sawOf('berry')!)! > btape.indexOf(ask4.hash)!,
    'the ratifying turn advanced the eye over the folded ask',
  )
  assert.ok(
    ratifyVector.startsWith('[mail]') && ratifyVector.includes('empty reply'),
    'the ratify turn carried the machine’s question at the point of use — the choice is stated, never guessed',
  )
  assert.ok(
    ratifyVector.includes('sys_kill'),
    'the vector names the gesture too — an act a processor that cannot say nothing can still say',
  )
  assert.equal(
    btape.blocks.filter((b) => b.type === 'assistant' && b.payload === 'stray reply').length,
    0,
    'no turn answered outside its charge — no double answer, no stray reply',
  )
  const q4 = btape.blocks.length
  await bmachine.wake()
  assert.equal(btape.blocks.length, q4, 'silence ratified the standing reply — nothing landed, no double answer')
}

// ── infrastructure dies mid-turn: contained, and the machine OWES the wake ──

// A provider out of retries is weather, not a verdict: the trace lands as
// a block (the tape is the record), the process never dies (a wake is a
// floating promise), and the EYE stays put. And THE DEAD HOUR IS DEAD:
// containment itself arms the line's re-wake, so the unpaid mail
// re-earns its turn once the weather clears — no nudge from outside, no
// human typing "continue" three times at a rate-limited provider (the
// original tape: three asks, three 429 deaths, three pokes; now zero).
{
  const wfile = join(dir, 'weather.jsonl')
  const wt = new Tape(
    new JsonlStore(wfile),
    sha256,
    new FsRegisterStore(wfile + '.regs'),
    new FsBlobStore(wfile + '.blobs'),
  )
  let tries = 0
  const flaky: Model = {
    id: 'scripted',
    async complete(): Promise<StepOutput> {
      if (++tries <= 2) throw new Error('provider: still failing after 4 tries — 429 rate-limited')
      return { text: 'answered at last', calls: [] }
    },
  }
  const wm = new Machine({
    tape: wt,
    model: flaky,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
    budgets: { rewake: 100 },
  })
  wm.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  wm.root.append('user', 'an important question', 'user')
  await wm.wake() // the provider is down: the turn dies CONTAINED — no thrown escape
  assert.ok(
    wt.blocks.some(
      (b) => b.type === 'user' && b.by === 'core' && String(b.payload).includes('429'),
    ),
    'the abort is a block — the trace is the record',
  )
  assert.ok(
    ![...wt.chain(wt.heads.get('berry'))].some((b) => b.type === 'assistant'),
    'no answer while the weather lasts',
  )
  assert.equal(wt.sawOf('berry'), undefined, 'the eye never covered the question')
  // NOTHING from outside — the armed re-wake retries by itself, dies once
  // more (the backoff doubles), and the third completion answers.
  await until(
    () => [...wt.chain(wt.heads.get('berry'))].some((b) => b.type === 'assistant'),
    'the dead hour pays itself',
  )
  assert.equal(tries, 3, 'two deaths, then the answer — the re-wake kept re-earning the turn')
  assert.equal(
    wt.blocks.filter((b) => b.type === 'user' && b.by === 'core' && /429/.test(String(b.payload)))
      .length,
    2,
    'each death leaves its trace — an honest record, never a silent spin',
  )
  const said = [...wt.chain(wt.heads.get('berry'))].find((b) => b.type === 'assistant')!
  assert.equal(
    String(said.payload),
    'answered at last',
    'an infrastructure death consumes no turn — the owed wake replays the unseen input',
  )
  assert.ok(wt.sawOf('berry'), 'the surviving turn commits the eye — the debt is paid, the backoff stands down')
}

// ── deferred mail still holds a wake: the dead bridge cannot recur ──────────

// One to one from a live tape: one ask, one EMPTY completion — the flaky
// processor's silence deferred the mail, and the act's wake was already
// consumed by the turn it earned; nobody owed the next knock, and the
// bridge ask sat unanswered for thirty-eight minutes until a hand
// knocked. The drain now arms the re-wake as it ends unpaid — the
// machine knocks by itself, and the second completion answers: no hand,
// no second ask.
{
  const dfile = join(dir, 'defer.jsonl')
  const dt = new Tape(
    new JsonlStore(dfile),
    sha256,
    new FsRegisterStore(dfile + '.regs'),
    new FsBlobStore(dfile + '.blobs'),
  )
  let dtries = 0
  const dmodel: Model = {
    id: 'scripted',
    async complete(): Promise<StepOutput> {
      return ++dtries === 1 ? { text: '', calls: [] } : { text: 'the bridge, built', calls: [] }
    },
  }
  const dm = new Machine({
    tape: dt,
    model: dmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
    budgets: { rewake: 100 },
  })
  dm.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  dm.root.append('user', 'make the bridge', 'user')
  await dm.wake()
  assert.equal(dt.sawOf('berry'), undefined, 'the empty reply deferred the ask — silence never buries')
  assert.ok(
    ![...dt.chain(dt.heads.get('berry'))].some((b) => b.type === 'assistant'),
    'and nothing landed — the flake left no trace to mistake for an answer',
  )
  // NOTHING from outside — no second ask, no hand on the door.
  await until(
    () =>
      [...dt.chain(dt.heads.get('berry'))].some(
        (b) => b.type === 'assistant' && b.payload === 'the bridge, built',
      ),
    'the drain re-armed the wake and the machine knocked by itself',
  )
  assert.equal(dtries, 2, 'one flake, one answer — the re-knock is bounded by the mail, never a spin')
  assert.ok(dt.sawOf('berry'), 'the answering turn commits the eye — the debt is paid')
}

// ── a route must be able to earn a turn: no reply is buried in a grave ──────

// A spawner ends itself while its child still works. The child's reply
// routes to the spawner — but a CLOSING line can never earn a turn: a
// quote landed there would lie buried, never read, never rerouted. The
// law says a dead target falls back to the root — and closing IS dead as
// a route, whichever side of the race the delivery lands on.
{
  const gfile = join(dir, 'grave.jsonl')
  const gt = new Tape(
    new JsonlStore(gfile),
    sha256,
    new FsRegisterStore(gfile + '.regs'),
    new FsBlobStore(gfile + '.blobs'),
  )
  const gmodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      if (ctx.system.startsWith('You are aa'))
        return {
          text: '',
          calls: [
            call('ga1', 'sys_spawn', { at: 'agent/bee', name: 'bee' }),
            call('ga2', 'sys_kill', {}),
          ],
        }
      if (ctx.system.startsWith('You are bee')) {
        // Deterministic race arm: bee replies only once aa's gesture is
        // on the tape — the delivery meets a CLOSING (or closed) route.
        await until(
          () => gt.blocks.some((b) => b.type === 'result' && b.payload?.id === 'ga2'),
          "aa's gesture lands",
        )
        return { text: 'bee-done', calls: [] }
      }
      if (!ctx.messages.some((m) => m.role === 'result'))
        return { text: '', calls: [call('gs1', 'sys_spawn', { at: 'agent/aa', name: 'aa' })] }
      return { text: 'noted', calls: [] }
    },
  }
  const gm = new Machine({
    tape: gt,
    model: gmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  gm.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  gm.root.append('set', { key: 'tools/sys_spawn', value: { description: 'spawn' } }, 'berry')
  gm.root.append('set', { key: 'tools/sys_kill', value: { description: 'end' } }, 'berry')
  const aat = gm.root.append('assistant', 'You are aa. Spawn bee, then end yourself.', 'berry')
  gm.root.append('ref', { name: 'agent/aa', at: aat.hash }, 'berry')
  const beet = gm.root.append('assistant', 'You are bee. Say one word.', 'berry')
  gm.root.append('ref', { name: 'agent/bee', at: beet.hash }, 'berry')
  gm.root.append('user', 'go', 'user')
  await gm.wake()
  await until(
    () => !gt.heads.has('aa') && gt.blocks.some((b) => b.type === 'user' && b.by === 'bee'),
    'aa closes and bee delivers',
  )
  await gm.settled()
  const beeDelivery = gt.blocks.filter((b) => b.type === 'user' && b.by === 'bee')
  assert.equal(beeDelivery.length, 1, "bee's reply delivers exactly once")
  assert.ok(
    [...gt.chain(gt.heads.get('berry'))].some((b) => b.hash === beeDelivery[0]!.hash),
    "the reply fell back to the root — a closing spawner is dead as a route",
  )
  const aaTip = gt.names.get('aa')!
  assert.ok(
    ![...gt.chain(aaTip)].some((b) => b.type === 'user' && b.by === 'bee'),
    'nothing lies buried in the grave — the closed line carries no unread quote',
  )
}

// ── the corpse speaks, the newborn announces: no blind debugging ────────────

// The three-deaths tape, one to one: a spawned daemon crashed with the
// traceback on its own line — the notice said "exit code 1", and the
// model guessed across two respawns and a hand-rolled bash re-run before
// digging the words out with a depth read. Now a died exit QUOTES the
// last words. And a living run's FIRST settled words deliver — the
// process announces itself, so the poll-watch dies (twenty-two reads at
// one silent line). A one-shot still speaks exactly once, through its
// exit: the announcement's grace yields, no double envelope.
{
  const nfile = join(dir, 'announce.jsonl')
  const nt = new Tape(
    new JsonlStore(nfile),
    sha256,
    new FsRegisterStore(nfile + '.regs'),
    new FsBlobStore(nfile + '.blobs'),
  )
  const nScript = script([
    { text: '#!/bin/sh\n>&2 echo "BOOM: .tg_token missing"\nexit 7', calls: [call('nc0', 'sys_ref', { name: 'text/crash' })] },
    { text: '#!/bin/sh\necho ready\nsleep 30', calls: [call('nc1', 'sys_ref', { name: 'text/day' })] },
    { text: '#!/bin/sh\necho quick-done', calls: [call('nc2', 'sys_ref', { name: 'text/quick' })] },
    {
      text: '',
      calls: [
        call('nc3', 'sys_spawn', { at: 'text/crash', name: 'crash-run' }),
        call('nc4', 'sys_spawn', { at: 'text/day', name: 'day-run' }),
        call('nc5', 'sys_spawn', { at: 'text/quick', name: 'quick-run' }),
      ],
    },
    { text: 'armed', calls: [] },
  ])
  const nmodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      const newest = [...ctx.messages].reverse().find((m) => m.role === 'user')
      const text = newest && 'text' in newest ? newest.text : ''
      if (text === 'go') return nScript()
      return { text: 'noted', calls: [] }
    },
  }
  const nm = new Machine({
    tape: nt,
    model: nmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  nm.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  for (const t of ['sys_ref', 'sys_spawn', 'sys_kill'])
    nm.root.append('set', { key: `tools/${t}`, value: { description: t } }, 'core')
  nm.root.append('user', 'go', 'user')
  await nm.turn()

  // 1. The corpse speaks: the death notice quotes the last words.
  await until(
    () => nt.blocks.some((b) => b.type === 'user' && b.by === 'crash-run'),
    'the crash delivers',
  )
  const grave = nt.blocks.find((b) => b.type === 'user' && b.by === 'crash-run')!
  assert.match(
    String((grave.payload as { head?: unknown })?.head ?? grave.payload),
    /\[process crash-run fault\] exit code 7 — its last words:/,
    'the notice names the death AND points at the words',
  )
  assert.match(
    String(nt.get(grave.parents[1]!)!.payload),
    /BOOM: \.tg_token missing/,
    'the quote IS the traceback — no depth read, no guessing, no respawn',
  )

  // 2. The newborn announces: first settled words of a living run deliver.
  await until(
    () =>
      nt.blocks.some(
        (b) => b.type === 'user' && b.by === 'day-run' && (b.payload as { head?: unknown })?.head === '[day-run]',
      ),
    'the daemon announces itself',
  )
  const hello = nt.blocks.find((b) => b.type === 'user' && b.by === 'day-run')!
  assert.match(String(nt.get(hello.parents[1]!)!.payload), /ready/, 'the announcement quotes the first words')
  assert.ok(nt.heads.has('day-run') && nt.runs.has('day-run'), 'the daemon lives on — announced, not ended')

  // 3. A one-shot speaks once, through its exit — the grace yields.
  await until(
    () => nt.blocks.some((b) => b.type === 'user' && b.by === 'quick-run'),
    'the one-shot delivers',
  )
  await nm.settled()
  const quick = nt.blocks.filter((b) => b.type === 'user' && b.by === 'quick-run')
  assert.equal(quick.length, 1, 'one envelope per fact — the exit outran the announcement')
  assert.match(
    String((quick[0]!.payload as { head?: unknown })?.head ?? ''),
    /\[process quick-run done\]/,
    'and it is the exit, quoting the words',
  )
  assert.equal(
    nt.blocks.filter((b) => b.type === 'user' && b.by === 'crash-run').length,
    1,
    'the corpse too spoke once',
  )
  nm.end('day-run')
  await until(() => !nt.heads.has('day-run'), 'the daemon ends by the act')
  await nm.settled()
}

// ── the exit is the completion signal, and fresh input cuts the wait ────────

// The tg-in tape, one to one: `cd … && nohup daemon … &` leaves a
// subshell holding the inherited pipe, and a machine reading only the
// stream's EOF hung a two-second command to the full sync budget — then
// the degraded line's group-kill shot the innocent daemon. Now the EXIT
// settles the call within one grace window, survivors die WITH the
// group, and the ending says so, teaching sys_spawn at the point of
// failure. And the user's question that sat unseen behind that stuck
// call for two minutes: a fresh word on the caller's line CUTS a sync
// wait at once — the run degrades and lives on, the step returns, the
// next view answers the new word. Responsiveness is bounded by input,
// never by the sync budget.
{
  const xfile = join(dir, 'exitcut.jsonl')
  const xt = new Tape(
    new JsonlStore(xfile),
    sha256,
    new FsRegisterStore(xfile + '.regs'),
    new FsBlobStore(xfile + '.blobs'),
  )
  const xsteps = script([
    { text: '', calls: [call('xv1', 'bash', { command: 'cd /tmp && nohup sleep 300 >/dev/null 2>&1 &\necho survivor-pid=$!' })] },
    { text: '', calls: [call('xv2', 'bash', { command: 'sleep 30\necho never-lands' })] },
    { text: 'answered the fresh word', calls: [] },
  ])
  const xmodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      const newest = [...ctx.messages].reverse().find((m) => m.role === 'user')
      const text = newest && 'text' in newest ? newest.text : ''
      if (text === 'go' || ctx.messages.some((m) => m.role === 'result')) {
        try {
          return xsteps()
        } catch {
          return { text: 'noted', calls: [] }
        }
      }
      return { text: 'noted', calls: [] }
    },
  }
  const xm = new Machine({
    tape: xt,
    model: xmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
    budgets: { sync: 9_000 },
  })
  xm.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  const xbash = xm.root.append('assistant', seedText('tools/bash'), 'berry')
  xm.root.append('ref', { name: 'text/bash', at: xbash.hash }, 'berry')
  xm.root.append(
    'set',
    { key: 'tools/bash', value: { description: 'run', params: { command: 'the command' } }, at: 'text/bash' },
    'berry',
  )
  xm.root.append('user', 'go', 'user')
  const xturn = xm.turn()

  // 1. The survivors class: the first call settles at the EXIT — fast,
  // with its output, the group killed, the ending teaching the gesture.
  await until(
    () => xt.blocks.some((b) => b.type === 'result' && b.payload?.id === 'xv1'),
    'the exited call settles within the grace, not the sync budget',
  )
  const xr1 = xt.blocks.find((b) => b.type === 'result' && b.payload?.id === 'xv1')!
  const xout = answered(xt, xr1 as { payload: any; parents: string[] })
  assert.match(xout, /survivor-pid=\d+/, "the command's own output landed")
  assert.match(
    xout,
    /still held its output pipe — killed with the group/,
    'the ending states the survivors truth, never a silent 120s wait',
  )
  assert.match(xout, /sys_spawn/, 'the ending teaches the lawful daemon gesture at the point of failure')
  const xpid = Number(/survivor-pid=(\d+)/.exec(xout)![1])
  await until(() => {
    try {
      process.kill(xpid, 0)
      return false
    } catch {
      return true
    }
  }, 'the survivor died with the group — no orphan daemon')

  // 2. The cut: while the second call sleeps, a fresh word lands — the
  // wait ends NOW, the run lives on, and the ending points at the word.
  await until(
    () => xt.blocks.some((b) => b.type === 'call' && b.payload?.id === 'xv2'),
    'the second call is in flight',
  )
  await new Promise((r) => setTimeout(r, 300))
  const t0 = Date.now()
  xm.root.append('user', 'what is happening???', 'user')
  void xm.wake()
  await until(
    () => xt.blocks.some((b) => b.type === 'result' && b.payload?.id === 'xv2'),
    'fresh input cuts the sync wait at once',
  )
  assert.ok(Date.now() - t0 < 5_000, 'the cut is immediate — never the sync budget')
  const xr2 = xt.blocks.find((b) => b.type === 'result' && b.payload?.id === 'xv2')!
  assert.match(
    String(xr2.payload.output),
    /new input landed on your line — the wait ended early/,
    'the result names the cut, not the budget',
  )
  assert.match(String(xr2.payload.output), /Answer the new word first/, 'and aims the next step at the word')
  const xrun = xm.procs.find((n) => n.startsWith('bash@'))
  assert.ok(xrun, 'the cut run lives on, leashed in the table')
  await xturn
  assert.ok(
    xt.blocks.some(
      (b) => b.type === 'assistant' && b.by === 'berry' && String(b.payload).includes('answered the fresh word'),
    ),
    'the turn continued over the refolded view and answered the new word',
  )
  xm.end(xrun!)
  await until(() => !xm.procs.length, 'the leashed run ends by the act')
  await xm.settled()
}

// ── per-frame delivery: a spawn that names its target streams ───────────────

// The tg-in tape's silent half: a poller's frames landed on its own line
// and NOBODY woke — "every update delivers me a block" was a false
// belief, the machine had no push channel past the announcement. Naming
// a deliver target ("here" or a line) subscribes it: EVERY settled
// output delivers, one envelope per grace window. Omitted stays the
// quiet default a build wants: announcement, stdin answers, exit.
{
  const ffile = join(dir, 'frames.jsonl')
  const ft = new Tape(
    new JsonlStore(ffile),
    sha256,
    new FsRegisterStore(ffile + '.regs'),
    new FsBlobStore(ffile + '.blobs'),
  )
  const fsteps = script([
    {
      text: '#!/bin/sh\nfor i in 1 2 3; do echo frame-$i; sleep 0.7; done\nsleep 30',
      calls: [call('fc0', 'sys_ref', { name: 'text/pump' })],
    },
    {
      text: '',
      calls: [
        call('fc1', 'sys_spawn', { at: 'text/pump', name: 'pump-stream', deliver: 'here' }),
        call('fc2', 'sys_spawn', { at: 'text/pump', name: 'pump-quiet' }),
      ],
    },
    { text: 'pumping', calls: [] },
  ])
  const fmodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      const newest = [...ctx.messages].reverse().find((m) => m.role === 'user')
      const text = newest && 'text' in newest ? newest.text : ''
      if (text === 'go' || ctx.messages.some((m) => m.role === 'result')) {
        try {
          return fsteps()
        } catch {
          return { text: 'noted', calls: [] }
        }
      }
      return { text: 'noted', calls: [] }
    },
  }
  const fm = new Machine({
    tape: ft,
    model: fmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  fm.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  for (const t of ['sys_ref', 'sys_spawn', 'sys_kill'])
    fm.root.append('set', { key: `tools/${t}`, value: { description: t } }, 'core')
  fm.root.append('user', 'go', 'user')
  await fm.turn()

  // The spawn ack states the subscription in the deliver's own words.
  const fack = ft.blocks.find((b) => b.type === 'result' && b.payload?.id === 'fc1')!
  assert.match(
    String(fack.payload.output),
    /EVERY settled output and its exit arrive here/,
    'naming a target is stated as the stream it is',
  )

  // THE CLASS PIN: frame 2 delivers — unprompted output of a named-target
  // spawn is mail, not silence.
  await until(
    () =>
      ft.blocks.filter(
        (b) => b.type === 'user' && b.by === 'pump-stream' && (b.payload as { head?: unknown })?.head === '[pump-stream]',
      ).length >= 2,
    'a pushing daemon wakes its reader per frame',
    12_000,
  )
  const frames = ft.blocks.filter((b) => b.type === 'user' && b.by === 'pump-stream')
  assert.match(
    String(ft.get(frames[1]!.parents[1]!)!.payload),
    /frame-/,
    'each envelope quotes the frame words',
  )

  // The quiet default still announces ONCE and then stays silent.
  await until(
    () => ft.blocks.some((b) => b.type === 'user' && b.by === 'pump-quiet'),
    'the quiet daemon still announces itself',
  )
  assert.equal(
    ft.blocks.filter((b) => b.type === 'user' && b.by === 'pump-quiet').length,
    1,
    'an unnamed deliver keeps the quiet default — the announcement, nothing per frame',
  )

  fm.end('pump-stream')
  fm.end('pump-quiet')
  await until(() => !fm.procs.length, 'the pumps end by the act')
  await fm.settled()
}

// ── the store's weather cannot lose a delivery: the port re-lands it ────────

// The reply lives on its line; the QUOTE that routes it exists nowhere
// else. A store refusing the quote merge used to drop the routing
// silently — the one crack where a reply could vanish while the machine
// lived. Now the port owes the re-land: fault-injected refusals (twice),
// then the weather turns and the delivery arrives whole, once.
{
  const lfile = join(dir, 'reland.jsonl')
  const lt = new Tape(
    new JsonlStore(lfile),
    sha256,
    new FsRegisterStore(lfile + '.regs'),
    new FsBlobStore(lfile + '.blobs'),
  )
  const lmodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      if (ctx.system.startsWith('You are echoer')) return { text: 'hello-from-echoer', calls: [] }
      if (!ctx.messages.some((m) => m.role === 'result'))
        return { text: '', calls: [call('ls1', 'sys_spawn', { at: 'agent/echoer', name: 'echoer' })] }
      return { text: 'noted', calls: [] }
    },
  }
  const lm = new Machine({
    tape: lt,
    model: lmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
    budgets: { rewake: 100 },
  })
  lm.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  lm.root.append('set', { key: 'tools/sys_spawn', value: { description: 'spawn' } }, 'berry')
  const et2 = lm.root.append('assistant', 'You are echoer. Say one word.', 'berry')
  lm.root.append('ref', { name: 'agent/echoer', at: et2.hash }, 'berry')
  lm.root.append('user', 'go', 'user')
  // Fault injection at the port: the store refuses exactly the delivery
  // quote — twice — then recovers. Everything else writes clean.
  const realAppend = lt.append.bind(lt)
  let refusals = 2
  ;(lt as { append: typeof lt.append }).append = (type, payload, by, parents) => {
    if (
      refusals > 0 &&
      type === 'user' &&
      payload !== null &&
      typeof payload === 'object' &&
      'head' in (payload as Record<string, unknown>)
    ) {
      refusals--
      throw new Error('store: refused the write')
    }
    return realAppend(type, payload, by, parents)
  }
  await lm.wake()
  await until(
    () => lt.blocks.some((b) => b.type === 'user' && b.by === 'echoer'),
    'the delivery re-lands once the weather turns',
  )
  await lm.settled()
  assert.equal(refusals, 0, 'the store refused twice before recovering — the weather was real')
  const landed = lt.blocks.filter((b) => b.type === 'user' && b.by === 'echoer')
  assert.equal(landed.length, 1, 'the reply re-lands whole, exactly once')
  assert.equal(
    String(lt.get(landed[0]!.parents[1]!)!.payload),
    'hello-from-echoer',
    'the quote still names the reply — the routing was owed, never dropped',
  )
}

// ── one exchange, one delivery: a dead turn's word is never a reply ─────────

// One to one from a live tape. A spawned line narrates mid-work ("reading
// the sources now"), runs a call, and the next completion dies at the
// provider. The narration is NOT the turn's ending — the creator must
// never be told the spawn finished and waits (the phantom-delivery tape:
// the root nudged a working agent, which then re-did the work). The armed
// re-wake retries the exchange; its true ending — here a farewell sealed
// by the bare gesture — delivers ONCE.
{
  const pfile = join(dir, 'phantom.jsonl')
  const pt = new Tape(
    new JsonlStore(pfile),
    sha256,
    new FsRegisterStore(pfile + '.regs'),
    new FsBlobStore(pfile + '.blobs'),
  )
  let helperSteps = 0
  const pmodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      if (ctx.system.startsWith('You are the root.')) {
        if (!ctx.messages.some((m) => m.role === 'result'))
          return {
            text: '',
            calls: [call('hs1', 'sys_spawn', { at: 'agent/helper', name: 'helper', args: { topic: 'x' } })],
          }
        return { text: 'noted', calls: [] }
      }
      helperSteps++
      if (helperSteps === 1)
        return {
          text: 'reading the sources now',
          calls: [call('hp1', 'sys_ref', { name: 'probe-h', at: 'system/berry' })],
        }
      if (helperSteps === 2) throw new Error('provider: still failing after 4 tries — 429')
      return { text: 'the real findings', calls: [call('he1', 'sys_kill', {})] }
    },
  }
  const pm = new Machine({
    tape: pt,
    model: pmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
    budgets: { rewake: 100 },
  })
  pm.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  pm.root.append('set', { key: 'tools/sys_spawn', value: { description: 'spawn' } }, 'core')
  // The helper's equipment: the span reads the BINDER's own cells.
  pm.root.append('set', { key: 'tools/sys_ref', value: { description: 'bind' } }, 'berry')
  pm.root.append('set', { key: 'tools/sys_kill', value: { description: 'end' } }, 'berry')
  const hprompt = pm.root.append('assistant', 'You are a helper. Research the topic.', 'berry')
  pm.root.append('ref', { name: 'agent/helper', at: hprompt.hash }, 'berry')
  pm.root.append('user', 'go', 'user')
  await pm.wake()
  await pm.settled()
  const helperLine = () => [...pt.chain(pt.heads.get('helper'))]
  assert.ok(
    helperLine().some((b) => b.type === 'assistant' && b.payload === 'reading the sources now'),
    'the narration lives on the helper line',
  )
  assert.ok(
    helperLine().some((b) => b.type === 'user' && b.by === 'core' && /429/.test(String(b.payload))),
    'the death left its trace on the line',
  )
  assert.ok(
    !pt.blocks.some((b) => b.type === 'user' && b.by === 'helper'),
    "a dead turn delivers NOTHING — mid-work narration is never the line's word",
  )
  await until(
    () => pt.blocks.some((b) => b.type === 'user' && b.by === 'helper'),
    'the retried exchange delivers its true ending',
  )
  await until(() => !pt.heads.has('helper'), 'the farewell gesture closes the line')
  await pm.settled()
  const deliveries = pt.blocks.filter((b) => b.type === 'user' && b.by === 'helper')
  assert.equal(deliveries.length, 1, 'one exchange, one delivery — the retry never doubles it')
  assert.equal(
    String(pt.get(deliveries[0]!.parents[1]!)!.payload),
    'the real findings',
    'what delivers is the ending the loop returned — the gesture-sealed reply included',
  )
  assert.equal(helperSteps, 3, 'no completion follows the farewell')
  assert.equal(
    String(pt.get(pt.names.get('helper')!)!.payload),
    'the real findings',
    'the closing ref binds the name to the ending',
  )
}

// ── the current exchange reads whole; history pays the block rent ───────────

// The refetch tape, pinned at the representation: a turn's fresh result
// was clipped to the same 4k however often the model re-ran the call, so
// it fetched one page three times and never saw past the clip. The words
// of the current exchange — since the outside input that opened it — now
// clip only at the window's share; the previous exchange keeps the rent,
// its tail one sys_read away.
{
  const vfile = join(dir, 'fresh.jsonl')
  const vt = new Tape(new JsonlStore(vfile), sha256)
  const vline = new Branch(vt, undefined, 'berry')
  vline.append('user', 'old ask', 'user')
  vline.append('call', { id: 'c0', name: 'fetch', args: '{}' }, 'berry')
  vline.append('result', { id: 'c0', name: 'fetch', output: 'x'.repeat(9_000) + 'OLD-TAIL' }, 'berry')
  vline.append('assistant', 'answered the old ask', 'berry')
  vline.append('user', 'new ask', 'user')
  vline.append('call', { id: 'c1', name: 'fetch', args: '{}' }, 'berry')
  vline.append('result', { id: 'c1', name: 'fetch', output: 'y'.repeat(9_000) + 'NEW-TAIL' }, 'berry')
  const win = messages(vt, vline.tip, BUDGETS, undefined, undefined, 'berry')
  const outs = win.filter((m) => m.role === 'result') as Array<{ output: string }>
  assert.ok(
    outs.some((m) => m.output.includes('NEW-TAIL')),
    "the current exchange's result reads whole — nothing to re-fetch",
  )
  const old = outs.find((m) => m.output.startsWith('xxx'))!
  assert.ok(
    !old.output.includes('OLD-TAIL') && /clipped at 4000/.test(old.output),
    'the previous exchange pays the block rent — its tail one sys_read away',
  )
  assert.ok(
    win.some((m) => m.role === 'user' && 'text' in m && m.text === 'old ask'),
    'generosity never starves the window below the exchange',
  )
}

// ── the eye's byte budget: items alone bound nothing ────────────────────────

// A block bigger than the budget stays a text head — and an explicit
// reread that cannot fit SAYS so instead of silently showing nothing.
{
  const yfile = join(dir, 'eye.jsonl')
  const yt = new Tape(new JsonlStore(yfile), sha256, undefined, new FsBlobStore(yfile + '.blobs'))
  writeFileSync(join(work, 'big.txt'), 'B'.repeat(300))
  writeFileSync(join(work, 'tiny.txt'), 'tiny')
  const eyeScript = script([
    {
      text: '',
      calls: [
        call('ey1', 'sys_in', { from: 'big.txt' }),
        call('eyr', 'sys_ref', { name: 'bigdata' }),
        call('ey2', 'sys_in', { from: 'tiny.txt' }),
      ],
    },
    { text: '', calls: [call('ey3', 'sys_read', { at: 'bigdata' })] },
    { text: 'eye-done', calls: [] },
  ])
  const views: Context[] = []
  const ymodel: Model = {
    id: 'scripted',
    modalities: ['text/'],
    async complete(ctx: Context): Promise<StepOutput> {
      views.push(ctx)
      return eyeScript()
    },
  }
  const ym = new Machine({
    tape: yt,
    model: ymodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
    budgets: { mediaBytes: 64 },
  })
  for (const t of ['sys_in', 'sys_ref', 'sys_read'])
    ym.root.append('set', { key: `tools/${t}`, value: { description: t } }, 'berry')
  ym.root.append('user', 'look', 'user')
  await ym.turn()
  const data = (v: Context) => v.messages.filter((m) => m.role === 'data')
  const carried = data(views[1]!).filter((m) => m.bytes)
  assert.equal(carried.length, 1, 'the byte budget caps the eye: only what fits materializes')
  assert.ok(/tiny\.txt/.test(carried[0]!.text), 'freshest-fitting bytes win — the oversized block stays a head')
  const denied = data(views[2]!).find((m) => /beyond the eye's byte budget/.test(m.text))
  assert.ok(denied && !denied.bytes, 'a reread that cannot fit says so — stated, never silent')
  assert.ok(
    data(views[2]!).some((m) => m.bytes),
    'the fitting block still rides beside the denied one',
  )
}

// ── a stale reply never lands: freshness at landing, by construction ────────

// The dumb-greeting tape: the user says hi, then asks for real work while
// the greeting step is still in flight. The reply composed for the
// hi-only window must NOT land — the machine discards it, refolds, and
// one fresh reply answers everything standing; the drain then ratifies
// silently. The reader never watches the machine answer yesterday's word.
{
  const gfile = join(dir, 'stale.jsonl')
  const gtape = new Tape(
    new JsonlStore(gfile),
    sha256,
    new FsRegisterStore(gfile + '.regs'),
    new FsBlobStore(gfile + '.blobs'),
  )
  let gmachine: Machine
  let greeted = 0
  const gmodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      const newest = [...ctx.messages].reverse().find((m) => m.role === 'user')
      const text = newest && 'text' in newest ? newest.text : ''
      if (text === 'hi') {
        greeted++
        // Mid-step, the real ask lands — the greeting is stale on arrival.
        gmachine.root.append('user', 'make me a search tool', 'user')
        return { text: 'Hello! How can I help?', calls: [] }
      }
      if (text.startsWith('[mail]')) return { text: '', calls: [] } // silence ratifies
      return { text: 'hi — building the search tool', calls: [] }
    },
  }
  gmachine = new Machine({
    tape: gtape,
    model: gmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  gmachine.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  gmachine.root.append('user', 'hi', 'user')
  await gmachine.wake()
  assert.equal(greeted, 1, 'the greeting step ran once — the rerun saw the fresh window')
  const said = gtape.blocks.filter((b) => b.type === 'assistant')
  assert.ok(
    !said.some((b) => String(b.payload).includes('Hello!')),
    'the stale greeting never lands — a turn-ending reply answers the newest word',
  )
  assert.equal(said.length, 1, 'one fresh reply answers everything standing')
  const ask = gtape.blocks.find((b) => b.type === 'user' && b.payload === 'make me a search tool')!
  assert.ok(
    gtape.indexOf(said[0]!.hash)! > gtape.indexOf(ask.hash)!,
    'the reply lands above the ask — the reader never sees an answer to an older window',
  )
  const gq = gtape.blocks.length
  await gmachine.wake()
  assert.equal(gtape.blocks.length, gq, 'the drain ratified silently — a further wake is a no-op')
}

// ── the ratification unit is the covered span: one batch, one turn ──────────

// The eight-kill tape: a long working turn overtakes a backlog of
// process deliveries — its fresh ending stands over all of them — and
// the drain then replayed them ONE EXCHANGE PER TURN: seven [mail]
// turns, seven bare gestures answering seven replays, and the oldest
// stale "[process done]" notice, replayed alone, read as current state
// and killed the live bridge. The mend: mail the line's own words
// already stand over comes back WHOLE — every covered entry in one
// vector, one judgment, one turn — and the eye clears the span at once.
{
  const kfile = join(dir, 'ratify-span.jsonl')
  const ktape = new Tape(
    new JsonlStore(kfile),
    sha256,
    new FsRegisterStore(kfile + '.regs'),
    new FsBlobStore(kfile + '.blobs'),
  )
  let kmachine: Machine
  let mailTurns = 0
  let spanVector = ''
  const kmodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      const newest = [...ctx.messages].reverse().find((m) => m.role === 'user')
      const text = newest && 'text' in newest ? newest.text : ''
      if (text.startsWith('[mail]')) {
        // The batched ratify turn: every covered delivery rides ONE vector.
        mailTurns++
        spanVector = text
        return { text: '', calls: [] } // silence ratifies the standing reply
      }
      const spoke = (t: string) =>
        ctx.messages.some((m) => m.role === 'assistant' && 'text' in m && m.text === t)
      if (!spoke('working on it')) {
        // A delivery lands mid-step, below the narration about to land.
        kmachine.root.append('user', 'note one', 'proc')
        return {
          text: 'working on it',
          calls: [{ id: 'k1', tool: 'sys_ref', args: JSON.stringify({ name: 'work-k' }) }],
        }
      }
      if (!ctx.messages.some((m) => m.role === 'user' && 'text' in m && m.text === 'note three')) {
        // Two more land while the ending is composed — stale at landing,
        // the step reruns, and the fresh ending stands over all three.
        kmachine.root.append('user', 'note two', 'proc')
        kmachine.root.append('user', 'note three', 'proc')
        return { text: 'all done', calls: [] }
      }
      return { text: 'all done', calls: [] }
    },
  }
  kmachine = new Machine({
    tape: ktape,
    model: kmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  kmachine.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  kmachine.root.append('set', { key: 'tools/sys_ref', value: { description: 'bind' } }, 'core')
  kmachine.root.append('user', 'build it', 'user')
  await kmachine.wake()
  assert.equal(mailTurns, 1, 'the covered backlog earns ONE ratify turn — never one replay per entry')
  for (const n of ['note one', 'note two', 'note three'])
    assert.ok(spanVector.includes(n), `the vector quotes the whole span — "${n}" rides it`)
  const kthree = ktape.blocks.find((b) => b.type === 'user' && b.payload === 'note three')!
  assert.ok(
    ktape.indexOf(ktape.sawOf('berry')!)! > ktape.indexOf(kthree.hash)!,
    'one ratification clears the whole span — the eye stands past the newest covered entry',
  )
  assert.equal(
    ktape.blocks.filter((b) => b.type === 'assistant' && b.payload === 'all done').length,
    1,
    'one fresh ending answers everything standing — no double answer',
  )
  const kq = ktape.blocks.length
  await kmachine.wake()
  assert.equal(ktape.blocks.length, kq, 'the span is covered — a further wake is a no-op')
}

// ── three small mends, each at its cause: the fault names the way in ────────

// From the tg-bridge tape. A spawn aimed at a peripheral FILE faults —
// and the fault must name the mending act (sys_in, then a bare
// sys_ref), the same clause sys_set and sys_ref already carry. A
// sys_out whose text is EMPTY must say what was received — "needs a
// source" reads as a broken button to a model that believes it passed
// one. And a process spawned with NO ask lands no "{}" block: an empty
// opening records nothing.
{
  const nfile = join(dir, 'mends.jsonl')
  const ntape = new Tape(
    new JsonlStore(nfile),
    sha256,
    new FsRegisterStore(nfile + '.regs'),
    new FsBlobStore(nfile + '.blobs'),
  )
  const nsteps = script([
      {
        text: '',
        calls: [
          call('n1', 'sys_spawn', { at: 'missing.py', name: 'ghost' }),
          call('n2', 'sys_out', { text: '', to: 'somewhere' }),
        ],
      },
      { text: '#!/bin/sh\necho ok', calls: [call('n3', 'sys_ref', { name: 'text/nsh' })] },
      { text: '', calls: [call('n4', 'sys_spawn', { at: 'text/nsh', name: 'noargs', deliver: 'none' })] },
      // The cell key a model reaches for is the very string it just
      // sys_set — "tools/<name>" — and the table speaks bare names; the
      // spawn door reads both (the fresh-boot tape: spawn at
      // "tools/tg_bridge" faulted "empty" over a living cell).
      { text: '', calls: [call('n5', 'sys_set', { key: 'tools/prefsh', value: { description: 'sh' }, at: 'text/nsh' })] },
      { text: '', calls: [call('n6', 'sys_spawn', { at: 'tools/prefsh', name: 'prefproc', deliver: 'none' })] },
      // A system/ cell is LAW — the ack must state the consequence, or a
      // model parking junk there never learns its own prompt grew.
      { text: '', calls: [call('n7', 'sys_set', { key: 'system/note', value: 'junk parked by mistake' })] },
      { text: 'spawned bare', calls: [] },
  ])
  const nmodel: Model = {
    id: 'scripted',
    async complete(): Promise<StepOutput> {
      return nsteps()
    },
  }
  const nmachine = new Machine({
    tape: ntape,
    model: nmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  nmachine.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  for (const t of ['sys_spawn', 'sys_ref', 'sys_out', 'sys_set'])
    nmachine.root.append('set', { key: `tools/${t}`, value: { description: t } }, 'core')
  nmachine.root.append('user', 'go', 'user')
  await nmachine.wake()
  const nresult = (id: string) =>
    String(
      (ntape.blocks.find((b) => b.type === 'result' && (b.payload as any)?.id === id)?.payload as any)
        ?.output ?? '',
    )
  assert.match(
    nresult('n1'),
    /sys_in\(from: "missing\.py"\)/,
    'the spawn fault names the mending act — the peripheral file enters by sys_in first',
  )
  assert.match(
    nresult('n2'),
    /empty "text"/,
    'an empty text is named as what it is — the fault states what was received',
  )
  await until(() => !ntape.runs.has('noargs'), 'the bare process exits')
  assert.ok(
    !ntape.blocks.some((b) => b.type === 'user' && b.payload === '{}'),
    'a spawn with no ask lands no "{}" block — an empty opening records nothing',
  )
  assert.match(
    nresult('n6'),
    /spawned "prefproc"/,
    'a spawn at the "tools/<name>" cell key runs what the cell attaches — the table charity reads both spellings',
  )
  await until(() => !ntape.runs.has('prefproc'), 'the prefix-spawned process exits')
  assert.match(
    nresult('n7'),
    /stands in this line's own LAW/,
    'a system/ cell ack states the consequence — law joined, never a silent "key → hash"',
  )
}

// ── an identical repeated chunk coalesces: one line, one count ──────────────

// The poison-outbox tape: a bridge daemon retried one bad record every
// other second and the machine delivered ~20 identical HTTP-400 frames
// as fresh mail — each waking the spawner, cutting its sync waits, and
// spawning stray lines from the cuts. An identical consecutive chunk is
// provably zero new information: the first stands, repeats are counted,
// and the count lands as one statement when a distinct chunk — or the
// exit — breaks the run.
{
  const rfile = join(dir, 'repeat.jsonl')
  const rtape = new Tape(
    new JsonlStore(rfile),
    sha256,
    new FsRegisterStore(rfile + '.regs'),
    new FsBlobStore(rfile + '.blobs'),
  )
  const rsteps = script([
    {
      // Gaps must outlast the pipe's settle window (SETTLE_MS) or the
      // whole script arrives as one chunk and nothing repeats.
      text: '#!/bin/sh\necho same; sleep 0.5; echo same; sleep 0.5; echo same; sleep 0.5\necho other; sleep 0.5; echo other',
      calls: [call('r1', 'sys_ref', { name: 'text/rep' })],
    },
    { text: '', calls: [call('r2', 'sys_spawn', { at: 'text/rep', name: 'repproc', deliver: 'none' })] },
    { text: 'spun', calls: [] },
  ])
  const rmachine = new Machine({
    tape: rtape,
    model: {
      id: 'scripted',
      async complete(): Promise<StepOutput> {
        return rsteps()
      },
    },
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  rmachine.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  for (const t of ['sys_spawn', 'sys_ref'])
    rmachine.root.append('set', { key: `tools/${t}`, value: { description: t } }, 'core')
  rmachine.root.append('user', 'spin', 'user')
  await rmachine.wake()
  await until(() => !rtape.runs.has('repproc'), 'the repeating process exits')
  const said = rtape.blocks
    .filter((b) => b.by === 'repproc' && b.type === 'assistant')
    .map((b) => String(b.payload).trim())
  assert.deepEqual(
    said,
    ['same', '[the previous line repeated 2 more times]', 'other', '[the previous line repeated 1 more time]'],
    'repeats coalesce: the line lands once, the count breaks at a distinct chunk, and the exit flushes the tail',
  )
}

// ── the wire's weather covers the BODY too: a truncated 200 retries ─────────

// The fresh-boot tape, block 37: a 200 whose body the pipe cut mid-stream
// died in res.json() with "Unexpected end of JSON input" — an escape past
// the whole retry law, landing a dead turn with an unactionable trace.
// The body read is wire weather like any drop: bounded retries, and only
// a cancel escapes.
{
  const realFetch = globalThis.fetch
  const realKey = process.env.OPENROUTER_API_KEY
  process.env.OPENROUTER_API_KEY = 'witness-key'
  let wireCalls = 0
  globalThis.fetch = (async () => {
    wireCalls++
    if (wireCalls === 1) return new Response('', { status: 200 }) // 200, empty body — json() throws
    return new Response(JSON.stringify({ choices: [{ message: { content: 'weathered' } }] }), {
      status: 200,
    })
  }) as typeof fetch
  try {
    const { OpenRouterProvider } = await import('../adapters/openrouter.ts')
    const p = new OpenRouterProvider()
    const out = await p.complete({ system: 's', tools: [], messages: [{ role: 'user', text: 'hi' }] })
    assert.equal(out.text, 'weathered', 'a truncated 200 body is wire weather — retried, never a dead turn')
    assert.equal(wireCalls, 2, 'one retry paid the debt — bounded, not a spin')
  } finally {
    globalThis.fetch = realFetch
    if (realKey === undefined) delete process.env.OPENROUTER_API_KEY
    else process.env.OPENROUTER_API_KEY = realKey
  }
}

// ── the operator cancels a step: lawful death, on the record, consumed ──────

// A hung completion is cut by the operator's hand: the in-flight attempt
// aborts, the turn dies as the machine's own refusal — the trace lands as
// a block for every display to see — and the mail is consumed: the
// operator's word answered it, so the next wake earns nothing and the
// line waits for fresh input.
{
  const cfile = join(dir, 'cancel.jsonl')
  const ctape = new Tape(
    new JsonlStore(cfile),
    sha256,
    new FsRegisterStore(cfile + '.regs'),
    new FsBlobStore(cfile + '.blobs'),
  )
  const cmodel: Model = {
    id: 'scripted',
    complete: (_ctx: Context, signal?: AbortSignal) =>
      new Promise<StepOutput>((_, reject) => {
        signal?.addEventListener('abort', () => reject(new Error('the wire dropped')))
      }),
  }
  const cmachine = new Machine({
    tape: ctape,
    model: cmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  cmachine.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  cmachine.root.append('user', 'an endless task', 'user')
  const running = cmachine.wake()
  await new Promise((r) => setTimeout(r, 20))
  cmachine.interrupt()
  await running
  assert.ok(
    ctape.blocks.some(
      (b) =>
        b.type === 'user' && b.by === 'core' && String(b.payload).includes('cancelled by the operator'),
    ),
    'the cancel is on the record — the trace block names the operator',
  )
  const cq = ctape.blocks.length
  await cmachine.wake()
  assert.equal(
    ctape.blocks.length,
    cq,
    'the cancelled mail is consumed — the operator’s word answered it, no retry',
  )
}

// ── "I am done": the bare gesture ends the turn — a fault taught only retries ──

// The suicide tape, second edition: told to ratify with an empty reply, a
// model reaches for the gesture named "end" — and the old fault answered
// with three more gestures in one evening, one of them the FIRST act over
// a fresh ask. The gesture now reads as what it means. Over answered mail
// the root's turn ends — no fault, no completion after the farewell; over
// unanswered mail nothing ends and the ack points back at the ask
// (done-ness never buries — the silence law in gesture form); death by
// the root's NAME stays refused — wiring, not content; a worker's own
// gesture closes it at the turn in ONE completion; and ending the dead
// again acks idempotently, because a fault only teaches the retry.
{
  const efile = join(dir, 'root-end.jsonl')
  const et = new Tape(
    new JsonlStore(efile),
    sha256,
    new FsRegisterStore(efile + '.regs'),
    new FsBlobStore(efile + '.blobs'),
  )
  const eScript = script([
    { text: 'wrapping up', calls: [call('re1', 'sys_kill', {}), call('re2', 'sys_kill', { name: 'berry' })] },
    { text: '', calls: [call('re3', 'sys_kill', {})] },
    { text: 'the answer', calls: [] },
    { text: '', calls: [call('sp8', 'sys_spawn', { at: 'agent/worker', name: 'worker', deliver: 'none' })] },
    { text: 'spawned worker', calls: [] },
    { text: '', calls: [call('re4', 'sys_kill', { name: 'worker' })] },
    { text: 'cleanup done', calls: [] },
  ])
  let wturns = 0
  const emodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      if (ctx.system.startsWith('You are a worker')) {
        wturns++
        return { text: 'work done', calls: [call('we1', 'sys_kill', {})] }
      }
      return eScript()
    },
  }
  const em = new Machine({
    tape: et,
    model: emodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  em.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  // By 'berry': the worker's span reads the binder's own cells.
  em.root.append('set', { key: 'tools/sys_kill', value: { description: 'end a line' } }, 'berry')
  em.root.append('set', { key: 'tools/sys_spawn', value: { description: 'spawn' } }, 'core')
  const wprompt = em.root.append('assistant', 'You are a worker. Do the work.', 'berry')
  em.root.append('ref', { name: 'agent/worker', at: wprompt.hash }, 'berry')
  em.root.append('user', 'wrap it up', 'user')
  await em.turn()
  const re1 = et.blocks.find((b) => b.type === 'result' && b.payload?.id === 're1')!
  assert.notEqual(re1.payload.fault, true, 'the bare gesture over answered mail is no fault')
  assert.match(String(re1.payload.output), /done — this turn ends here/, 'the ack reads the intent: done')
  const re2 = et.blocks.find((b) => b.type === 'result' && b.payload?.id === 're2')!
  assert.equal(re2.payload.fault, true, 'death by the root name stays refused — wiring, not content')
  assert.match(String(re2.payload.output), /reset vector/, 'the refusal names the concept')
  assert.ok(et.heads.has('berry'), 'the root keeps its head')
  assert.ok(
    !et.blocks.some((b) => closes(b) === 'berry'),
    'no closing signature — the reset vector never signed a death',
  )
  const wrapAsk = et.blocks.find((b) => b.type === 'user' && b.payload === 'wrap it up')!
  assert.ok(
    et.indexOf(et.sawOf('berry')!)! >= et.indexOf(wrapAsk.hash)!,
    'the gesture-ended turn committed its eye — the mail was answered',
  )

  // The buried-ask half: the gesture as the FIRST act over a fresh ask.
  em.root.append('user', 'a hard question', 'user')
  await em.wake()
  const re3 = et.blocks.find((b) => b.type === 'result' && b.payload?.id === 're3')!
  assert.notEqual(re3.payload.fault, true, 'no fault — a fault teaches only the retry')
  assert.match(String(re3.payload.output), /still stands unanswered/, 'the ack points back at the ask')
  assert.ok(
    [...et.chain(et.heads.get('berry'))].some(
      (b) => b.type === 'assistant' && b.payload === 'the answer',
    ),
    'the turn went on and answered — done-ness never buries an ask',
  )

  // The worker: its own gesture ends turn and life at once — one
  // completion, the reply the closing binding, the second end idempotent.
  em.root.append('user', 'make a worker', 'user')
  await em.wake()
  await em.settled()
  await until(() => !et.heads.has('worker'), 'the worker closes by its own gesture')
  assert.equal(wturns, 1, 'no completion follows the farewell — the gesture ended the turn')
  assert.equal(
    String(et.get(et.names.get('worker')!)!.payload),
    'work done',
    'the closing ref binds the name to the reply',
  )
  assert.ok(et.blocks.some((b) => closes(b) === 'worker'), 'the line signs its own closing')
  assert.ok(
    !et.blocks.some((b) => b.type === 'user' && b.by === 'worker'),
    'deliver "none" stays silent — under the gesture ending too',
  )
  em.root.append('user', 'clean up', 'user')
  await em.wake()
  const re4 = et.blocks.find((b) => b.type === 'result' && b.payload?.id === 're4')!
  assert.notEqual(re4.payload.fault, true, 'ending the already-ended is the intent fulfilled')
  assert.match(String(re4.payload.output), /already end/, 'the ack says so, idempotently')
  assert.ok(
    [...et.chain(et.heads.get('berry'))].some(
      (b) => b.type === 'assistant' && b.payload === 'cleanup done',
    ),
    'the root steps on — alive after every attempt on its life',
  )
  assert.equal(
    et.blocks.filter((b) => b.type === 'result' && b.payload?.fault === true).length,
    1,
    "one refusal on the whole tape — the machine's own death; every other gesture succeeded",
  )
}

// ── the mute processor's silence: the bare gesture IS the ratification ──────

// The mute-ratify tape: a drain turn's mail already covered by a standing
// reply asks for silence — and a processor that cannot emit an empty
// completion answered with four no-op bash calls and a delivered monologue
// about "answering with silence", for want of a sayable act. The vector
// names the gesture; the gesture, over covered mail, ratifies: nothing
// lands, the eye advances, the standing reply stays the one answer.
{
  const gfile = join(dir, 'gesture-ratify.jsonl')
  const gt = new Tape(
    new JsonlStore(gfile),
    sha256,
    new FsRegisterStore(gfile + '.regs'),
    new FsBlobStore(gfile + '.blobs'),
  )
  let gm: Machine
  let vec = ''
  const gmodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      const newest = [...ctx.messages].reverse().find((m) => m.role === 'user')
      const text = newest && 'text' in newest ? newest.text : ''
      if (text.startsWith('[mail]')) {
        // The drain turn for the covered ask: a mute model reaches for
        // the act the vector names — it cannot say nothing.
        vec = text
        return { text: '', calls: [call('gr1', 'sys_kill', {})] }
      }
      if (!ctx.messages.some((m) => m.role === 'result')) {
        gm.root.append('user', 'second task', 'user') // lands mid-turn
        return {
          text: '',
          calls: [call('gp1', 'sys_ref', { name: 'gprobe', at: 'system/berry' })],
        }
      }
      return { text: 'did both tasks', calls: [] }
    },
  }
  gm = new Machine({
    tape: gt,
    model: gmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  gm.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  gm.root.append('set', { key: 'tools/sys_ref', value: { description: 'bind' } }, 'core')
  gm.root.append('set', { key: 'tools/sys_kill', value: { description: 'end' } }, 'core')
  gm.root.append('user', 'first task', 'user')
  await gm.wake()
  assert.ok(
    vec.startsWith('[mail]') && vec.includes('sys_kill'),
    'the vector names an act every processor can express — not only the absence of one',
  )
  const gr1 = gt.blocks.find((b) => b.type === 'result' && (b.payload as any)?.id === 'gr1')!
  assert.notEqual(gr1.payload.fault, true, 'the gesture over covered mail is no fault')
  assert.match(String(gr1.payload.output), /RATIFIED/, 'the ack states the ratification')
  const ask2 = gt.blocks.find((b) => b.type === 'user' && b.payload === 'second task')!
  assert.ok(
    gt.indexOf(gt.sawOf('berry')!)! > gt.indexOf(ask2.hash)!,
    'the gesture ratified — the eye passed the covered ask',
  )
  assert.equal(
    gt.blocks.filter((b) => b.type === 'assistant' && b.by === 'berry').length,
    1,
    'one reply stands — the ratifying turn landed no words, no monologue about silence',
  )
  const gq = gt.blocks.length
  await gm.wake()
  assert.equal(gt.blocks.length, gq, 'ratified by gesture — a further wake is a no-op')
}

// ── the caller's words never vanish: string args ARE the opening ────────────

// The dropped-question tape: a model spawns an agent with args as a bare
// string — the shape its priors reach for first — and the machine, expecting
// an object, silently seeded "{}": the agent woke to an empty ask and the
// question was gone without a trace. argsOf reads every shape a model says;
// a string opens the line verbatim.
{
  const afile = join(dir, 'string-args.jsonl')
  const at2 = new Tape(
    new JsonlStore(afile),
    sha256,
    new FsRegisterStore(afile + '.regs'),
    new FsBlobStore(afile + '.blobs'),
  )
  const aScript = script([
    {
      text: '',
      calls: [
        call('sa1', 'sys_spawn', {
          at: 'agent/asker',
          name: 'asker',
          args: 'what is the answer to everything?',
        }),
      ],
    },
    { text: 'spawned', calls: [] },
    { text: 'noted', calls: [] },
  ])
  const amodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      if (ctx.system.startsWith('You are the asker')) return { text: '42', calls: [call('ae1', 'sys_kill', {})] }
      return aScript()
    },
  }
  const am = new Machine({
    tape: at2,
    model: amodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  am.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  am.root.append('set', { key: 'tools/sys_spawn', value: { description: 'spawn' } }, 'core')
  am.root.append('set', { key: 'tools/sys_kill', value: { description: 'end' } }, 'berry')
  const aprompt = am.root.append('assistant', 'You are the asker. Answer.', 'berry')
  am.root.append('ref', { name: 'agent/asker', at: aprompt.hash }, 'berry')
  am.root.append('user', 'spawn the asker', 'user')
  await am.wake()
  await am.settled()
  const opening = at2.blocks.find(
    (b) => b.type === 'user' && b.by === 'berry' && b.payload === 'what is the answer to everything?',
  )
  assert.ok(opening, 'the string args land verbatim as the opening message — never a silent "{}"')
  await until(() => !at2.heads.has('asker'), 'the asker closes by its own gesture')
  assert.equal(
    String(at2.get(at2.names.get('asker')!)!.payload),
    '42',
    'the born line answered the words it was actually given',
  )
  // A line its own gesture just closed keeps the bare envelope — the
  // closing ref says done; only a line that lives on wears the WAITS truth.
  const adel = at2.blocks.find((b) => b.type === 'user' && b.by === 'asker')!
  assert.equal(adel.payload.head, '[asker]', 'a closed line delivers without the waiting clause')
}

// ── the envelope tells the truth: between turns a stepped line WAITS ────────

// The stalled-researcher tape: a worker announced its next steps, ended
// its turn, and the spawner said "waiting for the agent" — waiting for
// background work no machine runs. Work not listed as running is NOT
// running (the voice's law), completed for the delivery channel; the
// turn's faults ride the same envelope (the job tally's law, completed
// for turn deliveries) — the spawner sees the stall AND the breakage in
// the one line it actually reads.
{
  const wfile = join(dir, 'waits.jsonl')
  const wt = new Tape(
    new JsonlStore(wfile),
    sha256,
    new FsRegisterStore(wfile + '.regs'),
    new FsBlobStore(wfile + '.blobs'),
  )
  const wScript = script([
    { text: '', calls: [call('ws1', 'sys_spawn', { at: 'agent/stitcher', name: 'stitcher' })] },
    { text: 'spawned', calls: [] },
    { text: 'noted', calls: [] },
  ])
  let wstep = 0
  const wmodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      if (ctx.system.startsWith('You are the stitcher')) {
        wstep++
        return wstep === 1
          ? { text: '', calls: [call('wf1', 'sys_ref', { name: 'nope', at: 'no/such/address' })] }
          : { text: 'stitched one — next I will keep stitching', calls: [] }
      }
      return wScript()
    },
  }
  const wm = new Machine({
    tape: wt,
    model: wmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  wm.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  wm.root.append('set', { key: 'tools/sys_spawn', value: { description: 'spawn' } }, 'core')
  wm.root.append('set', { key: 'tools/sys_ref', value: { description: 'bind' } }, 'berry')
  const wprompt = wm.root.append('assistant', 'You are the stitcher. Stitch.', 'berry')
  wm.root.append('ref', { name: 'agent/stitcher', at: wprompt.hash }, 'berry')
  wm.root.append('user', 'spawn the stitcher', 'user')
  await wm.wake()
  await until(
    () => wt.blocks.some((b) => b.type === 'assistant' && b.payload === 'noted'),
    'the spawner answers the delivery',
  )
  const wdel = wt.blocks.find((b) => b.type === 'user' && b.by === 'stitcher')!
  assert.equal(
    wdel.payload.head,
    '[stitcher — 1 call faulted this turn; the line WAITS: it acts again only when input lands on it]',
    'the envelope carries the stall truth and the turn tally in the one line the spawner reads',
  )
  assert.ok(wt.heads.has('stitcher'), 'the line indeed lives on — the truth was about waiting, not death')
}

// ── a cell never shadows a name: set on a name or a line refuses ────────────

// The clear-and-rewrite tape: a model mis-bound a text/ name and repaired
// by sys_set(key: "text/...", value: "") — two dead cells landed, the ref
// stood untouched, and the ack claimed effect the fold would never read
// (names answer before cell keys). The ack invariant is "state what the
// fold will see"; a set that cannot be seen refuses at the cause and
// names the lawful amendment.
{
  const cfile = join(dir, 'set-collide.jsonl')
  const ct = new Tape(
    new JsonlStore(cfile),
    sha256,
    new FsRegisterStore(cfile + '.regs'),
    new FsBlobStore(cfile + '.blobs'),
  )
  const cScript = script([
    { text: '', calls: [call('cc1', 'sys_ref', { name: 'text/x', at: 'system/berry' })] },
    {
      text: '',
      calls: [
        call('cc2', 'sys_set', { key: 'text/x', value: '' }),
        call('cc3', 'sys_set', { key: 'berry', value: 'zap' }),
      ],
    },
    { text: 'done', calls: [] },
  ])
  const cmodel: Model = {
    id: 'scripted',
    async complete(): Promise<StepOutput> {
      return cScript()
    },
  }
  const cm = new Machine({
    tape: ct,
    model: cmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  cm.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  cm.root.append('set', { key: 'tools/sys_ref', value: { description: 'bind' } }, 'core')
  cm.root.append('set', { key: 'tools/sys_set', value: { description: 'set' } }, 'core')
  cm.root.append('user', 'try the mistaken repairs', 'user')
  await cm.turn()
  const cc2 = ct.blocks.find((b) => b.type === 'result' && (b.payload as any)?.id === 'cc2')!
  assert.equal(cc2.payload.fault, true, 'a set on a durable name refuses')
  assert.match(String(cc2.payload.output), /re-binds by sys_ref/, 'the refusal names the lawful amendment')
  const cc3 = ct.blocks.find((b) => b.type === 'result' && (b.payload as any)?.id === 'cc3')!
  assert.equal(cc3.payload.fault, true, 'a set on a line refuses')
  assert.match(String(cc3.payload.output), /is a line/, 'the refusal names the concept')
  assert.ok(
    !ct.blocks.some((b) => b.type === 'set' && (b.payload as any)?.key === 'text/x'),
    'no dead cell landed — the tape never carries the shadowed write',
  )
}

// ── sys_out speaks: "text" is the inline source — no file minted for a nudge ─

// The nudge-detour tape, twice in one evening: to say one phrase to a
// spawned line a model minted a file — write_file → sys_in → sys_out —
// because sys_out demanded a block address and the words existed nowhere
// yet. The anti-copy law's own clause (inline ONLY for what exists
// nowhere else) completes the gesture: one source per call, read by
// shape — "at" a block, "text" the words themselves — both destinations.
{
  const ofile = join(dir, 'out-text.jsonl')
  const ot = new Tape(
    new JsonlStore(ofile),
    sha256,
    new FsRegisterStore(ofile + '.regs'),
    new FsBlobStore(ofile + '.blobs'),
  )
  const oScript = script([
    { text: '', calls: [call('os1', 'sys_spawn', { at: 'agent/echoer', name: 'echoer', deliver: 'none' })] },
    {
      text: '',
      calls: [
        call('os2', 'sys_out', { text: 'the nudge words', to: 'echoer' }),
        call('os3', 'sys_out', { text: 'to the workshop', to: 'nudge-note.txt' }),
        call('os4', 'sys_out', { at: 'system/berry', text: 'both', to: 'echoer' }),
        call('os5', 'sys_out', { to: 'echoer' }),
      ],
    },
    { text: 'sent', calls: [] },
  ])
  const omodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      if (ctx.system.startsWith('You are the echoer')) {
        const newest = [...ctx.messages].reverse().find((m) => m.role === 'user')
        const text = newest && 'text' in newest ? newest.text : ''
        return { text: `echo:${text}`, calls: [] }
      }
      return oScript()
    },
  }
  const om = new Machine({
    tape: ot,
    model: omodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  om.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  om.root.append('set', { key: 'tools/sys_spawn', value: { description: 'spawn' } }, 'core')
  om.root.append('set', { key: 'tools/sys_out', value: { description: 'out' } }, 'core')
  const oprompt = om.root.append('assistant', 'You are the echoer. Echo.', 'berry')
  om.root.append('ref', { name: 'agent/echoer', at: oprompt.hash }, 'berry')
  om.root.append('user', 'nudge the echoer', 'user')
  await om.wake()
  const landed = ot.blocks.find(
    (b) => b.type === 'user' && b.by === 'berry' && b.payload === 'the nudge words',
  )
  assert.ok(landed, 'the words land as the line\'s own plain input — no file, no quote, no copy')
  await until(
    () =>
      ot.blocks.some(
        (b) => b.type === 'assistant' && b.by === 'echoer' && b.payload === 'echo:the nudge words',
      ),
    'the woken line answers the said words',
  )
  assert.equal(
    readFileSync(join(work, 'nudge-note.txt'), 'utf8'),
    'to the workshop',
    'the same source writes bytes out — one gesture, both destinations',
  )
  const os4 = ot.blocks.find((b) => b.type === 'result' && (b.payload as any)?.id === 'os4')!
  assert.equal(os4.payload.fault, true, 'two sources refuse')
  assert.match(String(os4.payload.output), /ONE source/)
  const os5 = ot.blocks.find((b) => b.type === 'result' && (b.payload as any)?.id === 'os5')!
  assert.equal(os5.payload.fault, true, 'no source refuses')
  assert.match(String(os5.payload.output), /needs a source/)
}

// ── the revision seam is STATED: sys_in notes a name still on the old bytes ──

// The fetch_url tape: both fixed scripts ingested, one name re-bound, and
// "fixed" claimed twice while the table ran the stale text — proof lived
// on the disk, the call on the tape. The seam cannot be closed (files are
// scratch, the tape runs) but it CAN be stated where it is cheap: the
// ingest ack notes every name still bound to an older ingest of this
// same file. A correlation makes only a note — a name moves by sys_ref.
{
  const rfile = join(dir, 'rev-note.jsonl')
  const rt = new Tape(
    new JsonlStore(rfile),
    sha256,
    new FsRegisterStore(rfile + '.regs'),
    new FsBlobStore(rfile + '.blobs'),
  )
  const rScript = script([
    { text: '', calls: [call('rv1', 'sys_in', { from: 'rev.txt' })] },
    { text: '', calls: [call('rv2', 'sys_ref', { name: 'text/rev' })] },
    { text: 'bound', calls: [] },
    { text: '', calls: [call('rv3', 'sys_in', { from: 'rev.txt' })] },
    { text: 'again', calls: [] },
  ])
  const rmodel: Model = {
    id: 'scripted',
    async complete(): Promise<StepOutput> {
      return rScript()
    },
  }
  const rm = new Machine({
    tape: rt,
    model: rmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  rm.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  rm.root.append('set', { key: 'tools/sys_in', value: { description: 'in' } }, 'core')
  rm.root.append('set', { key: 'tools/sys_ref', value: { description: 'bind' } }, 'core')
  writeFileSync(join(work, 'rev.txt'), 'first revision\n')
  rm.root.append('user', 'ingest and bind', 'user')
  await rm.turn()
  writeFileSync(join(work, 'rev.txt'), 'second revision\n')
  rm.root.append('user', 'ingest again', 'user')
  await rm.turn()
  const rv1 = rt.blocks.find((b) => b.type === 'result' && (b.payload as any)?.id === 'rv1')!
  assert.ok(!String(rv1.payload.output).includes('NOTE:'), 'a first ingest carries no note')
  const rv3 = rt.blocks.find((b) => b.type === 'result' && (b.payload as any)?.id === 'rv3')!
  assert.match(
    String(rv3.payload.output),
    /NOTE: "text\/rev" still binds an older "rev.txt" — a bare sys_ref re-binds it/,
    'the stale binding is stated at the moment of the miss',
  )
}

// ── a died call names its WORLD: which text ran, how the args arrived ───────

// The json-argv tape: a tool parsed for `tool '<json args>'` met argv
// pairs and died with a bare usage line — the model guessed a wrong
// serialization, rewrote the DISK file while the table ran the old tape
// text, and burned eighty blocks plus an operator interrupt on what one
// stated line shows: the executed address and the delivered convention.
{
  const dfile = join(dir, 'died-world.jsonl')
  const dt = new Tape(
    new JsonlStore(dfile),
    sha256,
    new FsRegisterStore(dfile + '.regs'),
    new FsBlobStore(dfile + '.blobs'),
  )
  const dScript = script([
    { text: '', calls: [call('dw1', 'bad', { q: 'x' })] },
    { text: 'done', calls: [] },
  ])
  const dmodel: Model = {
    id: 'scripted',
    async complete(): Promise<StepOutput> {
      return dScript()
    },
  }
  const dm = new Machine({
    tape: dt,
    model: dmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  dm.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  const dscriptBlock = dm.root.append('assistant', '#!/bin/sh\necho "usage: bad <json>" >&2\nexit 2', 'berry')
  dm.root.append('ref', { name: 'text/bad', at: dscriptBlock.hash }, 'berry')
  dm.root.append('set', { key: 'tools/bad', value: { description: 'a json-convention tool' }, at: 'text/bad' }, 'berry')
  dm.root.append('user', 'call it', 'user')
  await dm.turn()
  const dw1 = dt.blocks.find((b) => b.type === 'result' && (b.payload as any)?.id === 'dw1')!
  assert.equal(dw1.payload.fault, true)
  const out = String(dw1.payload.output)
  assert.match(out, /ran "text\/bad" → [0-9a-f]{64}/, 'the fault names the executed text by address')
  assert.match(out, /argv pairs \["--q", "x"\]/, 'the fault states the delivered argv')
  assert.match(out, /\$ARGS/, 'the fault names the JSON channel the parser could read instead')
}

// ── the pipe decodes UTF-8 across chunk boundaries — never U+FFFD on tape ───

// A multi-byte character split by the kernel's 64 KiB pipe buffer must
// reassemble in the adapter: the tape is append-only, and one per-event
// toString would freeze mojibake into it forever. The child emits 65535
// ASCII bytes then a run of two-byte characters in ONE write, so the
// first read ends mid-character — the decoder holds the half byte.
{
  const sp = new ShellPeripheral(join(dir, '.berry'))
  const text =
    "#!/usr/bin/env python3\nimport sys\nsys.stdout.write('x' * 65535 + '\\u044f' * 8)\n"
  const out = await exec(sp, 'utf8-split', text, {})
  assert.ok(!out.includes('\uFFFD'), 'no replacement char — the split byte waited for its tail')
  assert.ok(out.includes('\u044f'.repeat(8)), 'the multi-byte run survives the boundary intact')
}

// ── the script file wears the run's own name — never a digest mint ──────────

// Identity comes from our system: a file named `tg_poll-0ac21b4b` puts a
// name no gesture resolves into every traceback, and the model chases it
// (the tg-poller tapes: sys_read on the minted name, "nothing named"). One
// run, one file, the run's own name; a revised body swaps in by rename.
{
  const pdir = join(dir, 'peri')
  const p = new ShellPeripheral(pdir)
  assert.equal((await exec(p, 'greet', '#!/bin/sh\necho one', {})).trim(), 'one')
  const f = join(pdir, 'bin', 'greet')
  assert.equal(readFileSync(f, 'utf8'), '#!/bin/sh\necho one', 'the file wears the run name')
  assert.equal((await exec(p, 'greet', '#!/bin/sh\necho two', {})).trim(), 'two')
  assert.equal(readFileSync(f, 'utf8'), '#!/bin/sh\necho two', 'a revised body swaps in under the same name')
  assert.deepEqual(readdirSync(join(pdir, 'bin')), ['greet'], 'one run, one file — no mints, no leftovers')
}

// ── args ride the classical path: argv pairs, standing in the environment ───

// The serper landmine: a model authors its tool as a CLI (sys.argv — the
// prior every model is trained on), proves it through bash with argv, and
// registers it in the table — where the call once fed only env, so the
// registered tool and the proven one silently diverged. One source, the
// two vectors of one execve: the argparse CLI and the $UPPER reader are
// both fed, and no script author is taught against their priors.
{
  const p = new ShellPeripheral(join(dir, 'peri'))
  const sh = await exec(p, 'both-vectors', '#!/bin/sh\necho "argv:$1=$2 env:$QUERY"', {
    query: 'deep',
  })
  assert.equal(sh.trim(), 'argv:--query=deep env:deep', 'one source, two canonical vectors')
  const py = await exec(
    p,
    'cli-tool',
    '#!/usr/bin/env python3\nimport argparse\np = argparse.ArgumentParser()\np.add_argument("--query")\np.add_argument("--num")\na = p.parse_args()\nprint(f"{a.query}/{a.num}")\n',
    { query: 'deep', num: 3 },
  )
  assert.equal(py.trim(), 'deep/3', 'a CLI written by prior parses the table call unchanged')

  // The positional half of the canon: a bare string is `tool "the words"`,
  // an array is argv[] — the caller's words never vanish into an empty env.
  const pos = await exec(p, 'pos-tool', '#!/bin/sh\necho "got:$1"', 'just these words')
  assert.equal(pos.trim(), 'got:just these words', 'a bare string arrives as one positional')
  const arr = await exec(p, 'arr-tool', '#!/bin/sh\necho "$1-$2"', ['a', 'b'])
  assert.equal(arr.trim(), 'a-b', 'an array arrives as positionals, in order')

  // The whole-JSON prior is fed too — the json-argv tape: a model wrote
  // both its tools for `tool '<json args>'`, and argv cannot carry that
  // dialect beside the pairs; $ARGS carries the whole value as JSON.
  const js = await exec(
    p,
    'json-tool',
    '#!/usr/bin/env python3\nimport json, os\na = json.loads(os.environ["ARGS"])\nprint(f"{a[\'query\']}/{a[\'num\']}")\n',
    { query: 'deep', num: 3 },
  )
  assert.equal(js.trim(), 'deep/3', 'a JSON-convention tool reads $ARGS and works unchanged')

  // The home is the machine's one secret, in EVERY shape: a bare `pwd`
  // (no trailing slash for a prefix match to catch) once landed the host
  // path on the eternal tape inside a probe's JSON — and the mask must be
  // a WORKING address, or the model cannot orient (the lost-file tape: a
  // pwd stripped to "work" left no way to build a path, and find / ate
  // the sync budget hunting the model's own file). $BERRY_HOME stands in
  // every call's environment; the shell expands it, the port reads it.
  const pw = await exec(p, 'pwd-tool', '#!/bin/sh\npwd', {})
  assert.equal(pw.trim(), '$BERRY_HOME/work', 'a bare cwd masks as a working reference')
  const hm = await exec(p, 'home-tool', '#!/bin/sh\necho "home is $(dirname "$PWD")"', {})
  assert.equal(hm.trim(), 'home is $BERRY_HOME', 'a bare home masks the same way')
  const xp = await exec(p, 'expand-tool', '#!/bin/sh\ncat "$BERRY_HOME/work/rt.txt" 2>/dev/null || echo missing', {})
  assert.equal(xp.trim(), 'missing', 'the mask EXPANDS in the shell — a live variable, never a broken path')
  await exec(p, 'writer-tool', '#!/bin/sh\necho hi > rt.txt', {})
  const back = await p.load('$BERRY_HOME/work/rt.txt')
  assert.equal(
    Buffer.from(back.data, 'base64').toString().trim(),
    'hi',
    'the port reads its own dialect back — a quoted address always lands',
  )

  // The tape records settled MEANING: a chunk whose decode provably lost
  // bytes (a PDF stream, gzip pumped raw — the research tape's megabytes
  // of mojibake) lands as its true name, never as noise.
  const noise = await exec(
    p,
    'noise-tool',
    "#!/usr/bin/env python3\nimport sys\nsys.stdout.buffer.write(b'\\xff' * 4096)\n",
    {},
  )
  assert.ok(noise.includes('undecodable binary output dropped'), 'binary lands as a statement')
  assert.ok(!noise.includes('�'), 'no mojibake reaches the tape')
}

// ── the budget is a gauge on the dashboard, not a hidden wall ───────────────

// The budget-fault tapes: eight runs killed mid-work at step 24 with no
// warning — enforcement without visibility is a trap. The last quarter
// of a turn's steps counts down at the view's tail; the model wraps up
// or spawns instead of dying blind. Past the wall the fault still lands:
// the meter is a gauge, never a new ceiling.
{
  const mfile = join(dir, 'meter.jsonl')
  const mt = new Tape(
    new JsonlStore(mfile),
    sha256,
    new FsRegisterStore(mfile + '.regs'),
    new FsBlobStore(mfile + '.blobs'),
  )
  const notes: (string | undefined)[] = []
  const mmodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      const last = ctx.messages[ctx.messages.length - 1]
      notes.push(last && 'text' in last && last.text.startsWith('[budget]') ? last.text : undefined)
      return {
        text: '',
        calls: [call(`mt${notes.length}`, 'sys_ref', { name: `m${notes.length}`, at: 'system/berry' })],
      }
    },
  }
  const mm = new Machine({
    tape: mt,
    model: mmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
    budgets: { turnSteps: 3 },
  })
  mm.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  mm.root.append('set', { key: 'tools/sys_ref', value: { description: 'bind' } }, 'core')
  mm.root.append('user', 'work until the wall', 'user')
  await mm.wake()
  assert.equal(notes[0], undefined, 'the meter stays silent while the road is long')
  assert.match(String(notes[1]), /^\[budget\] 2 of 3 steps remain/, 'the countdown starts in the last quarter')
  assert.match(String(notes[2]), /^\[budget\] 1 of 3 steps remain/, 'and counts down to the wall')
  assert.ok(
    mt.blocks.some((b) => b.type === 'user' && b.by === 'core' && /step budget exceeded/.test(String(b.payload))),
    'past the wall the fault still lands — a gauge, not a new ceiling',
  )
}

// ── the pipe: a daemon is the same open — stdin, settled answers, the kill ──

// ONE atom: everything spawned is a process on a line, and a daemon
// differs from a one-shot only in when its exit fires. Its stdin is the
// line's unseen input (sys_out writes it), each settled answer to a write
// lands on the line and delivers at once, and sys_kill is the lawful kill:
// the exit delivers, the line signs its closing, the leash clears. A sync
// call whose stream settles in several chunks keeps the WHOLE stream
// inline — the tip alone speaks only the last chunk.
{
  const pfile = join(dir, 'pipe.jsonl')
  const ptape = new Tape(
    new JsonlStore(pfile),
    sha256,
    new FsRegisterStore(pfile + '.regs'),
    new FsBlobStore(pfile + '.blobs'),
  )
  const pphases = new Map<string, StepOutput[]>([
    [
      'go',
      [
        { text: '#!/bin/sh\necho alpha\nsleep 0.9\necho beta', calls: [call('tw0', 'sys_ref', { name: 'text/two' })] },
        { text: '', calls: [call('tw1', 'sys_set', { key: 'tools/two', at: 'text/two' })] },
        { text: '', calls: [call('tw2', 'two', {})] },
        {
          text: '#!/bin/sh\nwhile read line; do echo "heard:$line"; done',
          calls: [call('pd0', 'sys_ref', { name: 'text/listener' })],
        },
        { text: '#!/bin/sh\ntrue', calls: [call('pd1', 'sys_ref', { name: 'text/hush' })] },
        {
          text: '',
          calls: [
            call('pd2', 'sys_spawn', { at: 'text/listener', name: 'listener' }),
            call('pd3', 'sys_spawn', { at: 'text/hush', name: 'hush' }),
          ],
        },
        { text: 'armed', calls: [] },
      ],
    ],
    [
      'ping it',
      [
        { text: 'ping-1', calls: [call('pd4', 'sys_ref', { name: 'ping' })] },
        { text: '', calls: [call('pd5', 'sys_out', { at: 'ping', to: 'listener' })] },
        { text: 'sent', calls: [] },
      ],
    ],
    [
      'wrap up',
      [
        {
          text: '',
          calls: [call('pd6', 'sys_read', { at: 'listener' }), call('pd7', 'sys_kill', { name: 'listener' })],
        },
        { text: 'ended it', calls: [] },
      ],
    ],
  ])
  const pmodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      const newest = [...ctx.messages].reverse().find((m) => m.role === 'user')
      const text = newest && 'text' in newest ? newest.text : ''
      const q = pphases.get(text)
      if (q?.length) return q.shift()!
      return { text: 'noted', calls: [] }
    },
  }
  const pm = new Machine({
    tape: ptape,
    model: pmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  pm.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  for (const t of ['sys_ref', 'sys_set', 'sys_read', 'sys_spawn', 'sys_kill', 'sys_out'])
    pm.root.append('set', { key: `tools/${t}`, value: { description: t } }, 'core')
  pm.root.append('user', 'go', 'user')
  await pm.turn()

  // The multi-chunk stream: inline whole, merged — never a quote of the tail.
  const tw = ptape.blocks.find((b) => b.type === 'result' && b.payload?.id === 'tw2')!
  assert.match(String(tw.payload.output), /alpha[\s\S]*beta/, 'the result is the WHOLE stream')
  assert.equal(tw.parents.length, 2, 'the process line still merges back')

  // The birth ack states the pipe: the line, the stdin, the exit.
  const pd2 = ptape.blocks.find((b) => b.type === 'result' && b.payload?.id === 'pd2')!
  assert.match(String(pd2.payload.output), /spawned "listener" — a process on the peripheral, on its own line/)
  assert.match(String(pd2.payload.output), /writes into its stdin/)

  // A silent clean exit delivers plain text — never a quote of the seed.
  await until(() => ptape.blocks.some((b) => b.type === 'user' && b.by === 'hush'), 'the silent exit delivers')
  const hdel = ptape.blocks.find((b) => b.type === 'user' && b.by === 'hush')!
  assert.equal(String(hdel.payload), '[process hush done] (no output)')

  // The daemon waits: leashed in the run table, its head standing.
  assert.ok(ptape.heads.has('listener'), 'a daemon holds its head — the line may still advance')
  assert.ok(ptape.runs.has('listener'), 'and its leash — a crash re-opens it')
  assert.ok(pm.procs.includes('listener'), 'the operator sees it running')

  // The exchange: sys_out writes the daemon's stdin; the settled answer
  // lands on ITS line and delivers at once — the process's turn-reply.
  pm.root.append('user', 'ping it', 'user')
  await pm.turn()
  await until(
    () => ptape.blocks.some((b) => b.type === 'user' && b.by === 'listener' && b.payload?.head === '[listener]'),
    "the daemon's answer delivers",
  )
  const ldel = ptape.blocks.find((b) => b.type === 'user' && b.by === 'listener')!
  assert.equal(ldel.parents.length, 2, 'the answer delivers as a quoting merge')
  assert.match(String(ptape.get(ldel.parents[1]!)!.payload), /heard:ping-1/, 'the words live once, on the daemon line')
  assert.ok(
    [...ptape.chain(ptape.heads.get('listener')!)].some(
      (b) => b.type === 'assistant' && b.by === 'listener' && /heard:ping-1/.test(String(b.payload)),
    ),
    "the settled chunk is the daemon's own block on its own line",
  )
  assert.ok(ptape.heads.has('listener') && ptape.runs.has('listener'), 'an answer ends no life — the daemon waits on')

  // The kill: sys_read states the process law, sys_kill is the lawful end.
  pm.root.append('user', 'wrap up', 'user')
  await pm.turn()
  const pd6 = ptape.blocks.find((b) => b.type === 'result' && b.payload?.id === 'pd6')!
  assert.match(String(pd6.payload.output), /a process runs on it/)
  assert.match(String(pd6.payload.output), /sys_out\(at, to: "listener"\) writes into its stdin/)
  const pd7 = ptape.blocks.find((b) => b.type === 'result' && b.payload?.id === 'pd7')!
  assert.match(String(pd7.payload.output), /killed "listener" — the process dies/)
  await until(
    () => ptape.blocks.some((b) => b.type === 'user' && b.by === 'listener' && String(b.payload).startsWith('[process listener ended]')),
    'the kill delivers',
  )
  const edel = ptape.blocks.find(
    (b) => b.type === 'user' && b.by === 'listener' && typeof b.payload === 'string',
  )!
  assert.equal(String(edel.payload), '[process listener ended] ended by sys_kill')
  assert.ok(!ptape.heads.has('listener'), 'the exit closes the line')
  assert.ok(
    ptape.blocks.some((b) => closes(b) === 'listener'),
    'the line signs its own closing — the one signature every reader recognizes',
  )
  assert.match(
    String(ptape.get(ptape.names.get('listener')!)!.payload),
    /heard:ping-1/,
    'the closing ref re-binds the name to the finished work',
  )
  assert.equal(ptape.runs.size, 0, 'the leash clears with the delivery')
  await pm.settled() // quiescence is reachable again once the daemon is gone
  assert.equal(pm.procs.length, 0, 'nothing runs')
}

// ── the sync budget: a slow call DEGRADES to a leashed line — never shot ────

// The timeout-kill class dies constructively: past the sync budget the
// same run is named, leashed in the run table, and lives on — the caller
// gets an ack naming the line instead of a corpse, the result appends
// without merging (the line still runs), and the exit delivers back as a
// message like any spawn's.
{
  const sfile = join(dir, 'sync.jsonl')
  const stape = new Tape(
    new JsonlStore(sfile),
    sha256,
    new FsRegisterStore(sfile + '.regs'),
    new FsBlobStore(sfile + '.blobs'),
  )
  const sScript = script([
    { text: '#!/bin/sh\nsleep 1\necho "slow-done"', calls: [call('sl0', 'sys_ref', { name: 'text/slow' })] },
    { text: '', calls: [call('sl1', 'sys_set', { key: 'tools/slow', at: 'text/slow' })] },
    // The tool's own args happen to carry a parameter named "deliver" —
    // the tool's word, never routing: a degraded site must not let it
    // hijack the exit's delivery (route reads sys_spawn sites alone).
    { text: '', calls: [call('sl2', 'slow', { deliver: 'none' })] },
    { text: 'degraded noted', calls: [] },
  ])
  const smodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      const newest = [...ctx.messages].reverse().find((m) => m.role === 'user')
      const text = newest && 'text' in newest ? newest.text : ''
      if (text.startsWith('[')) return { text: 'noted', calls: [] }
      return sScript()
    },
  }
  const sm = new Machine({
    tape: stape,
    model: smodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
    budgets: { sync: 250 },
  })
  sm.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  for (const t of ['sys_ref', 'sys_set'])
    sm.root.append('set', { key: `tools/${t}`, value: { description: t } }, 'core')
  sm.root.append('user', 'go', 'user')
  await sm.turn()
  const sl2 = stape.blocks.find((b) => b.type === 'result' && b.payload?.id === 'sl2')!
  const deg = /still running as "([^"]+)"/.exec(String(sl2.payload.output))
  assert.ok(deg, 'the sync budget names the survivor instead of shooting it')
  const dname = deg![1]!
  assert.match(dname, /^slow@/, 'the degraded line qualifies with the site')
  assert.equal(sl2.parents.length, 1, 'a degraded call appends without merging — the line still runs')
  assert.notEqual(sl2.payload.fault, true, 'a degrade is an ack, never a fault')
  assert.ok(stape.heads.has(dname), 'the survivor holds a head')
  const ssite = stape.blocks.find((b) => b.type === 'call' && b.payload?.id === 'sl2')!
  assert.equal(stape.runs.get(dname), ssite.hash, 'and a leash at its site — a crash re-opens it')
  await until(() => stape.blocks.some((b) => b.type === 'user' && b.by === dname), 'the degraded exit delivers')
  const sdel = stape.blocks.find((b) => b.type === 'user' && b.by === dname)!
  assert.equal(sdel.payload.head, `[process ${dname} done]`)
  assert.match(String(stape.get(sdel.parents[1]!)!.payload), /slow-done/, 'the late answer arrives whole, as a message')
  await sm.settled()
  assert.ok(!stape.heads.has(dname), 'the exit closed the degraded line')
  assert.equal(stape.runs.size, 0, 'and cleared the leash')
}

// ── the flood budget: a runaway stream is killed and says why ───────────────

// The meter guards the tape: a process may land only so many chars on its
// line; past the budget the machine kills it and the exit delivers as a
// fault NAMING the flood — never a silent truncation, never an unbounded
// tape.
{
  const ffile = join(dir, 'flood.jsonl')
  const ftape = new Tape(
    new JsonlStore(ffile),
    sha256,
    new FsRegisterStore(ffile + '.regs'),
    new FsBlobStore(ffile + '.blobs'),
  )
  const fScript = script([
    { text: '#!/bin/sh\nyes flood-line', calls: [call('fl0', 'sys_ref', { name: 'text/flood' })] },
    { text: '', calls: [call('fl1', 'sys_spawn', { at: 'text/flood', name: 'flooder' })] },
    { text: 'unleashed', calls: [] },
  ])
  const fmodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      const newest = [...ctx.messages].reverse().find((m) => m.role === 'user')
      const text = newest && 'text' in newest ? newest.text : ''
      if (text.startsWith('[')) return { text: 'noted', calls: [] }
      return fScript()
    },
  }
  const fm = new Machine({
    tape: ftape,
    model: fmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
    budgets: { pipe: 10_000 },
  })
  fm.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  for (const t of ['sys_ref', 'sys_spawn'])
    fm.root.append('set', { key: `tools/${t}`, value: { description: t } }, 'core')
  fm.root.append('user', 'go', 'user')
  await fm.turn()
  await until(() => ftape.blocks.some((b) => b.type === 'user' && b.by === 'flooder'), 'the flood kill delivers')
  const fdel = ftape.blocks.find((b) => b.type === 'user' && b.by === 'flooder')!
  assert.match(
    String((fdel.payload as { head?: unknown })?.head ?? fdel.payload),
    /^\[process flooder fault\] its output passed the 10000 char budget — killed — its last words:/,
    'the delivery names the flood AND quotes what flooded — never a mute corpse',
  )
  assert.ok(
    [...ftape.chain(ftape.names.get('flooder')!)].some(
      (b) => b.type === 'result' && b.by === 'flooder' && b.payload?.fault === true,
    ),
    'the fault lands on the line — the record of how it died',
  )
  assert.ok(!ftape.heads.has('flooder'), 'the kill closes the line')
  assert.equal(ftape.runs.size, 0, 'and clears the leash')
  await fm.settled()
}

// ── resume replays unseen stdin: a crashed daemon's debt is on the tape ─────

// A crash cuts a daemon mid-conversation: its leash survives in the run
// table and its unpaid debt is the unseen input past its eye. The next
// start re-opens the process and the feed writes that input from the tape
// into the fresh stdin — at least once, never a lost write. The
// operator's end() is the same lawful kill sys_kill runs.
{
  const zfile = join(dir, 'replay.jsonl')
  const zt = new Tape(
    new JsonlStore(zfile),
    sha256,
    new FsRegisterStore(zfile + '.regs'),
    new FsBlobStore(zfile + '.blobs'),
  )
  const zmain = new Branch(zt, undefined, 'berry')
  zmain.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  zmain.append('user', 'go', 'user')
  const ztext = zmain.append('assistant', '#!/bin/sh\nwhile read line; do echo "got:$line"; done', 'berry')
  zmain.append('ref', { name: 'text/cat', at: ztext.hash }, 'berry')
  const zsite = zmain.append(
    'call',
    { id: 'spZ', name: 'sys_spawn', args: JSON.stringify({ at: 'text/cat', name: 'catd' }) },
    'berry',
  )
  zmain.append('ref', { name: 'catd', at: zsite.hash }, 'berry')
  zt.setRun('catd', zsite.hash)
  const zline = new Branch(zt, zsite.hash, 'catd')
  zline.append('user', '{}', 'berry')
  const zping = zmain.append('assistant', 'hello-daemon', 'berry')
  zline.merge('user', { head: '[berry]' }, 'berry', zping.hash)
  // The crash: the write is on the tape, the process never saw it.

  const zreborn = new Tape(
    new JsonlStore(zfile),
    sha256,
    new FsRegisterStore(zfile + '.regs'),
    new FsBlobStore(zfile + '.blobs'),
  )
  const zmodel: Model = {
    id: 'scripted',
    async complete(): Promise<StepOutput> {
      return { text: 'noted', calls: [] }
    },
  }
  const zm = new Machine({
    tape: zreborn,
    model: zmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  assert.deepEqual(zm.resume(), ['catd'], 'the leashed daemon re-opens at start')
  await until(() => zreborn.blocks.some((b) => b.type === 'user' && b.by === 'catd'), 'the replayed write earns its answer')
  const zdel = zreborn.blocks.find((b) => b.type === 'user' && b.by === 'catd')!
  assert.equal(zdel.payload.head, '[catd]', 'the answer to a write delivers — the daemon is mid-conversation')
  assert.match(
    String(zreborn.get(zdel.parents[1]!)!.payload),
    /got:hello-daemon/,
    'the unseen write reached the fresh stdin from the tape itself',
  )
  assert.ok(zreborn.heads.has('catd'), 'the daemon lives on — resume is a re-open, never a re-run to exit')
  zm.end('catd') // the operator's hand: the same lawful kill sys_kill runs
  await until(() => !zreborn.heads.has('catd'), 'the kill closes the line')
  assert.ok(
    zreborn.blocks.some((b) => closes(b) === 'catd'),
    'the line signs its closing',
  )
  assert.equal(zreborn.runs.size, 0, 'the leash clears with the exit delivery')
  await zm.settled()
}

// ── the operator's cancel kills the callee process: no orphan survives ──────

// A cancelled turn holds no orphan: the abort threads the dispatch into
// the run, the process is killed with the operator's reason, and the
// fault result names it — the same containment the model's own death gets.
{
  const ofile = join(dir, 'orphan.jsonl')
  const ot = new Tape(
    new JsonlStore(ofile),
    sha256,
    new FsRegisterStore(ofile + '.regs'),
    new FsBlobStore(ofile + '.blobs'),
  )
  let armed = false
  const omodel: Model = {
    id: 'scripted',
    async complete(_ctx: Context, signal?: AbortSignal): Promise<StepOutput> {
      if (signal?.aborted) throw new Error('the wire dropped')
      if (!armed) {
        armed = true
        return { text: '', calls: [call('oc1', 'sleeper', {})] }
      }
      return { text: 'noted', calls: [] }
    },
  }
  const om = new Machine({
    tape: ot,
    model: omodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  om.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  const otext = om.root.append('assistant', '#!/bin/sh\nsleep 30', 'berry')
  om.root.append('ref', { name: 'text/sleeper', at: otext.hash }, 'berry')
  om.root.append('set', { key: 'tools/sleeper', at: 'text/sleeper' }, 'berry')
  om.root.append('user', 'run forever', 'user')
  const orun = om.wake()
  await until(() => ot.blocks.some((b) => b.type === 'call' && b.payload?.id === 'oc1'), 'the call landed')
  await new Promise((r) => setTimeout(r, 50))
  om.interrupt()
  await orun
  const ocr = ot.blocks.find((b) => b.type === 'result' && b.payload?.id === 'oc1')!
  assert.equal(ocr.payload.fault, true, 'the cancelled call is a fault, on the record')
  assert.match(String(ocr.payload.output), /cancelled by the operator/, "the kill names the operator's hand")
  assert.equal(om.procs.length, 0, 'no orphan process survives the cancel')
  assert.equal(ot.runs.size, 0, 'and nothing leashed — the anonymous callee dies with its turn')
}

// ── recall: the projection answers by meaning — addresses, never content ────

// The vector cache: a wiped home re-reads the same texts, and
// re-INFERRING them is what saturated the CPU embedder at every fresh
// start (the unresponsive-embedder mornings). A vector is a pure
// function of (card, text): cached by content hash outside the home, a
// repeat costs a disk read — and a second card over the same directory
// (a fresh process after a wipe) answers without touching the service.
{
  const cdir = join(dir, 'embed-cache')
  let asked: string[][] = []
  const inner = (id: string): Embed => ({
    id,
    dim: 0,
    async embed(texts: string[]) {
      asked.push([...texts])
      return texts.map((t) => Float32Array.from([t.length, 1, 2]))
    },
  })
  const c1 = cachedEmbed(inner('tei:test'), cdir)
  await c1.embed(['aa', 'bbb'])
  const second = await c1.embed(['aa', 'bbb', 'cccc'])
  assert.deepEqual(
    asked,
    [['aa', 'bbb'], ['cccc']],
    'only misses reach the service — hits come from disk',
  )
  assert.deepEqual([...second[0]!], [2, 1, 2], 'a cached vector reads back bit-equal')
  asked = []
  const c2 = cachedEmbed(inner('tei:test'), cdir)
  const revived = await c2.embed(['aa', 'cccc'])
  assert.equal(asked.length, 0, 'a fresh card over the same directory never touches the service')
  assert.equal(c2.dim, 3, 'the all-hit path still states the dim')
  assert.deepEqual([...revived[1]!], [4, 1, 2])
  asked = []
  const c3 = cachedEmbed(inner('tei:other-model'), cdir)
  await c3.embed(['aa'])
  assert.equal(asked.length, 1, "a different card id shares nothing — the id keys every entry")
}

// The associative floor (docs/recall.md), witnessed offline on the
// dependency-free card: the indexer tails the CONTAINER from disk like
// any watcher (output is reading — no hook, no wiring), indexes what
// blocks SPEAK through the core's own readers, and answers with
// addresses the tape can speak. The tail is live, a restart re-reads
// nothing it stored (keys are content addresses), and the seed's recall
// instrument renders the page end to end.
{
  const xfile = join(dir, 'recall.jsonl')
  const xt = new Tape(new JsonlStore(xfile), sha256, undefined, new FsBlobStore(xfile + '.blobs'))
  const xline = new Branch(xt, undefined, 'berry')
  xline.append('user', 'please build me a telegram bridge with long polling', 'user')
  const bridge = xline.append('assistant', 'the bridge daemon is ready and polling for updates', 'berry')
  xline.append('user', 'unrelated: what is the capital of france', 'user')
  const paris = xline.append('assistant', 'paris is the capital of france, down on the seine', 'berry')
  const saved = xt.blobs!.save(toBase64(utf8Encode('the garden gate code is 4711, keep it safe')))
  const gate = xline.append(
    'data',
    { blob: saved.blob, size: saved.size, media: 'text/plain', name: 'gate.txt' },
    'user',
  )

  const search = async (url: string, q: string) => {
    const r = await fetch(`${url}/search?q=${encodeURIComponent(q)}`)
    return (await r.json()) as { hits: Array<{ at: string }>; indexed: number }
  }

  const ix = await startIndexer({ tape: xfile, embed: trigramEmbed(), pollMs: 50 })
  await ix.caughtUp()
  const h1 = await search(ix.url, 'daemon ready and polling for updates')
  assert.equal(h1.hits[0]?.at, bridge.hash, 'meaning finds the bridge reply first')
  const h2 = await search(ix.url, 'paris down on the seine')
  assert.equal(h2.hits[0]?.at, paris.hash, 'meaning separates topics')
  const h3 = await search(ix.url, 'garden gate code')
  assert.equal(h3.hits[0]?.at, gate.hash, "a data blob's decoded text is memory too")

  // The tail is live: a block landed after the start is found — no restart.
  const late = xline.append('assistant', 'the quarterly report shows revenue growth in autumn', 'berry')
  await ix.caughtUp()
  const h4 = await search(ix.url, 'quarterly revenue report growth')
  assert.equal(h4.hits[0]?.at, late.hash, 'the projection follows the growing tape')
  const indexedOnce = h4.indexed
  await ix.close()

  // The restart: same sidecar, nothing re-indexed — idempotent by address.
  const ix2 = await startIndexer({ tape: xfile, embed: trigramEmbed(), pollMs: 50 })
  await ix2.caughtUp()
  const h5 = await search(ix2.url, 'paris down on the seine')
  assert.equal(h5.indexed, indexedOnce, 'a restart re-reads nothing it stored')
  assert.equal(h5.hits[0]?.at, paris.hash, 'and the reloaded sidecar still answers')

  // The seed instrument, end to end: the page carries addresses — recall
  // returns addresses, the tape returns content.
  const page = await exec(
    new ShellPeripheral(join(dir, '.berry')),
    'recall',
    readFileSync(join(import.meta.dirname, '../seed/tools/recall.py'), 'utf8'),
    { RECALL_URL: ix2.url, query: 'paris down on the seine' },
  )
  assert.ok(page.includes(paris.hash), 'the instrument renders the address page')
  assert.match(page, /sys_read a hit's address/, 'and points at the tape for content')
  await ix2.close()
}

// ── the project speaks English — no Cyrillic in any source, structurally ────

// A rule is a check, never a hope: every source tree is scanned, and one
// Cyrillic character anywhere — code, comments, docs, seed, witness string
// literals — fails the suite naming the exact file and line. Conversation
// tapes are runtime data and are not sources — the root tape lives outside
// the trees, and eval/runs holds recorded runs; nothing else is exempt.
{
  const root = join(import.meta.dirname, '..')
  const trees = ['core', 'adapters', 'indexer', 'server.ts', 'voice.ts', 'wiring.ts', 'main.ts', 'docs', 'seed', 'scripts', 'eval', 'app/src', 'app/App.tsx', 'README.md']
  const artifacts = new Set([join(root, 'eval/runs')])
  const offenders: string[] = []
  const scan = (path: string): void => {
    if (artifacts.has(path)) return
    if (statSync(path).isDirectory()) {
      for (const name of readdirSync(path)) scan(join(path, name))
      return
    }
    readFileSync(path, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        if (/[\u0400-\u04FF]/.test(line)) offenders.push(`${path}:${i + 1}`)
      })
  }
  for (const t of trees) scan(join(root, t))
  assert.deepEqual(offenders, [], `the project speaks English — Cyrillic found at: ${offenders.join(', ')}`)
}

rmSync(dir, { recursive: true, force: true })
console.log(`smoke: ok (${tape.blocks.length} blocks, batch of 3 in ${elapsed}ms)`)
