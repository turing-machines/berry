import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { FsBlobStore } from '../src/adapters/blobs.ts'
import { clockDevice } from '../src/adapters/clock.ts'
import { DeviceBus } from '../src/adapters/devices.ts'
import { redact } from '../src/adapters/env.ts'
import { JsonlStore } from '../src/adapters/jsonl-store.ts'
import { FsRegisterStore } from '../src/adapters/registers.ts'
import { sha256 } from '../src/adapters/sha256.ts'
import { resetTape } from '../src/adapters/reset.ts'
import { materializeSeed, readSeed } from '../src/adapters/seed.ts'
import { ShellPeripheral } from '../src/adapters/shell.ts'
import { boot } from '../src/core/genesis.ts'
import { foldImage, imageAt } from '../src/core/image.ts'
import { BUDGETS, closes, messages } from '../src/core/view.ts'
import { Machine } from '../src/core/machine.ts'
import type { Model, Context, StepOutput } from '../src/core/ports.ts'
import { Branch, Tape } from '../src/core/tape.ts'

/**
 * The machine run offline: a scripted processor instead of a provider.
 * Proves the call convention — call sites on the caller's line, callees on
 * forked branches stepping in parallel, results merging back with the callee
 * tip as second parent — and the ONE kind of agent: a named line the machine
 * steps, born by a spawn (the root by the reset vector), living in turns
 * earned by unseen input on its line, delivering each turn's reply as a
 * quoting message, dying only by the sys_end act. A reply without calls ends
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
  // sys_end cell is the courier's own hand on its own death.
  {
    text: 'You are a courier. Answer with exactly one word: delivered',
    calls: [
      call('m12', 'sys_set', { key: 'tools/echo3', at: 'text/echo' }),
      call('m13', 'sys_set', { key: 'tools/sys_end', value: { description: 'end your own line' } }),
    ],
  },
  { text: '', calls: [call('r4', 'sys_ref', { name: 'agent/courier' })] },
  // The detached call: spawn returns at once. Prose is an AGENT — a line
  // the machine steps; code is a JOB — one peripheral run, a closed line.
  {
    text: '',
    calls: [
      call('sp1', 'sys_spawn', { at: 'poet', args: { topic: 'stars' }, name: 'star-poet' }),
      call('sp2', 'sys_spawn', { at: 'bash', args: { command: 'echo bg-ok' }, name: 'bg-job' }),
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
      { text: '', calls: [call('en1', 'sys_end', { name: 'star-poet' })] },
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
  // sys_end is the act — the reply above is the line's last word.
  { text: 'delivered', calls: [call('ce1', 'sys_end', {})] },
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
      assert.ok(names.includes('echo3') && names.includes('sys_end'), 'the ref-binding seals the span: the cells equip the courier')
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
})

// The seed: creating the machine lays the stock files into its home as
// plain files; boot lands whatever lies there — put, ref, set.
const seed = readSeed(
  materializeSeed(new URL('../seed', import.meta.url).pathname, join(dir, '.berry')),
)
const seeded = boot(machine.root, seed)
assert.ok(seeded >= 2, 'genesis seeds the systools and the disk seed')

// The reset vector: the machine merely opened the line at the fixed name;
// the SEED's system cell landing is the birth — readable on the tape, the
// same gesture every spawn performs. No preinstalled agents, no agent
// register: which lines the machine steps is derived from the tape.
assert.ok(tape.heads.has('berry'), 'the root line stands at the reset vector')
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

// Code tools return on the caller's line: one parent, output intact.
for (const [id, expected] of [['e1', 'out:1'], ['e2', 'out:2']] as const) {
  const { result } = byId(id)
  assert.equal(result.parents.length, 1)
  assert.equal(String(result.payload.output).trim(), expected)
}

// The bare link ran: a cell with "at" alone is a callable tool whose
// declaration is empty — the value is the caller's knowledge, and a
// caller may hold none.
assert.equal(String(byId('e3').result.payload.output).trim(), 'out:3')

// The fenced script ran as CODE on the peripheral — the fence body peeled
// out of its chat clothes, no callee branch, no recursion tower.
assert.equal(String(byId('f1').result.payload.output).trim(), 'fenced:9')
assert.equal(byId('f1').result.parents.length, 1, 'a fenced script steps no model')

// A data block is a legal entry point: put(file, name) + set(at: name) —
// the file prior made whole; the blob's decoded text is what runs.
assert.equal(String(byId('d1').result.payload.output).trim(), 'disk:7')
assert.equal(byId('d1').result.parents.length, 1, 'a brought-in script steps no model')

// The stale-tool class is dead by construction: "at" held a NAME, the name
// was re-bound to a new text, and the very next call runs the new text.
assert.equal(String(byId('e4').result.payload.output).trim(), 'new:4')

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
await aci.run('write_file', seedText('tools/write_file'), {
  file: 'a.py',
  content: 'def f():\n    return 1\n\ndef g():\n    return 1\n',
})
assert.match(await aci.run('read_file', seedText('tools/read_file'), { file: 'a.py' }), /1\tdef f/)
await assert.rejects(
  aci.run('edit_file', seedText('tools/edit_file'), { file: 'a.py', old: '    return 1', new: 'x' }),
  /found 2 matches.*lines 2, 5/s,
  'ambiguity names the collisions',
)
assert.match(
  await aci.run('edit_file', seedText('tools/edit_file'), {
    file: 'a.py',
    old: 'def f():\n    return 1',
    new: 'def f():\n    return 2',
  }),
  /replaced 1 occurrence.*2\tdef f|replaced 1 occurrence/s,
  'a unique edit lands and shows a snippet',
)
await assert.rejects(
  aci.run('edit_file', seedText('tools/edit_file'), {
    file: 'a.py',
    old: 'def g():',
    new: 'def g(:',
  }),
  /syntax error.*NOT changed/s,
  'the lint systool rejects without applying',
)
await assert.rejects(
  aci.run('edit_file', seedText('tools/edit_file'), { file: 'a.py', old: 'def h():', new: 'x' }),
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
assert.ok(![...scr.all.values()].some((w) => w.tool === 'echo'), 'code tools spawn no screen')
assert.ok(!scr.rows.get('berry')!.some((b) => b.by === 'poet'), 'branch blocks stay off the root')

// ── sys_spawn: prose is an AGENT, code is a JOB ─────────────────────────────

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
  /with tools: echo3, sys_end/,
  'a ref-only agent manifests its sealed span too',
)

// Code detaches as a JOB — one peripheral run, one delivery, a closed line.
const sp2 = find('sp2')
assert.match(String(sp2.result.payload.output), /spawned "bg-job"/)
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
// the agent LIVES ON: a delivery ends a turn, never a life.
const delivery = tape.blocks.find((b) => b.type === 'user' && b.by === 'star-poet')!
assert.ok(delivery, 'the reply arrives as a message')
assert.equal(delivery.parents.length, 2, "the delivery merges the agent's line")
assert.equal(delivery.payload.head, '[star-poet]', 'the envelope rides the block')
assert.equal(
  String(tape.get(delivery.parents[1]!)!.payload),
  'a verse about stars',
  'the reply lives once, on the agent line',
)
assert.ok(tape.heads.has('star-poet'), 'a delivered reply closes NOTHING — the agent waits for its next input')
{
  const win = messages(tape, machine.root.tip, BUDGETS)
  const it = win.find((m) => m.role === 'user' && m.text.startsWith('[star-poet]'))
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

// The code job delivered and CLOSED: its run is a block on its named
// branch, the delivery quotes that result block — stdout lives once too —
// and delivery is the job's whole life.
const bgDelivery = tape.blocks.find((b) => b.type === 'user' && b.by === 'bg-job')!
assert.ok(bgDelivery, 'the code job delivers as a message')
assert.equal(bgDelivery.payload.head, '[job bg-job done]')
assert.match(String(tape.get(bgDelivery.parents[1]!)!.payload?.output), /bg-ok/)
const bgChain = [...tape.chain(bgDelivery.parents[1]!)]
assert.ok(
  bgChain.some((b) => b.type === 'result' && /bg-ok/.test(String(b.payload?.output))),
  'the run result lives on the job branch',
)
assert.ok(bgChain.map((b) => b.hash).includes(sp2.call.hash), 'the code job roots at its call site')
assert.ok(!tape.heads.has('bg-job'), "a job's delivery closes its line — code has no life to keep")
assert.match(
  String(tape.get(tape.names.get('bg-job')!)!.payload?.output),
  /bg-ok/,
  'the closing ref re-binds the name to the finished tip',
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

// BARE sys_end: the courier answered and ended its OWN line from its own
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

// ── death is an act: sys_end ────────────────────────────────────────────────

machine.root.append('user', 'end the poet', 'user')
await machine.turn()
await machine.settled()

const en1 = tape.blocks.find((b) => b.type === 'result' && b.payload?.id === 'en1')!
assert.match(String(en1.payload.output), /ended "star-poet"/)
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

// ── the run table: a restart re-runs the jobs a crash cut short ─────────────

// A spawn's promise — "its reply will arrive" — is backed by the tape and
// the registers, never by a process. Stage the crash: a job registered,
// its seed laid, never run; and a job finished but undelivered. A fresh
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
    { id: 'spR', name: 'sys_spawn', args: JSON.stringify({ at: 'text/sh', name: 'redo-job' }) },
    'berry',
  )
  rmain.append('ref', { name: 'redo-job', at: site.hash }, 'berry')
  rt.setRun('redo-job', site.hash)
  new Branch(rt, site.hash, 'redo-job').append('user', '{}', 'berry')

  const dsite = rmain.append(
    'call',
    { id: 'spD', name: 'sys_spawn', args: JSON.stringify({ at: 'text/x', name: 'done-job' }) },
    'berry',
  )
  rmain.append('ref', { name: 'done-job', at: dsite.hash }, 'berry')
  rt.setRun('done-job', dsite.hash)
  const dbr = new Branch(rt, dsite.hash, 'done-job')
  dbr.append('user', '{}', 'berry')
  dbr.append('result', { id: 'done-job', name: 'text/x', output: 'already-done' }, 'done-job')

  const reborn = new Tape(new JsonlStore(rfile), sha256, new FsRegisterStore(rfile + '.regs'), rblobs)
  assert.equal(
    reborn.runs.get('redo-job'),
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
            { id: 'sp9', tool: 'sys_spawn', args: JSON.stringify({ at: 'text/sh', name: 'redo-job' }) },
          ],
        }
      }
      if (rphase === 3) return { text: 'respawned', calls: [] }
      if (rphase === 4) {
        rphase = 5
        return {
          text: '',
          calls: [
            { id: 'rd1', tool: 'sys_read', args: JSON.stringify({ at: 'redo-job' }) },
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
  })
  assert.deepEqual(rm.resume().sort(), ['done-job', 'redo-job'], 'registered jobs re-run at start')
  await rm.settled()

  const rdel = reborn.blocks.find((b) => b.type === 'user' && b.by === 'redo-job')!
  assert.ok(rdel, 'the resumed job delivers')
  assert.equal(rdel.payload.head, '[job redo-job done]', 'the envelope rides the block')
  assert.match(
    String(reborn.get(rdel.parents[1]!)!.payload?.output),
    /re-run-ok/,
    'the unrun job re-ran on the peripheral and delivered its result',
  )
  assert.equal(rdel.parents.length, 2, 'the delivery merges the job branch')
  const seeds = [...reborn.chain(reborn.names.get('redo-job')!)].filter(
    (b) => b.type === 'user' && b.by === 'berry',
  )
  assert.equal(seeds.length, 1, 'the seed is laid once, at birth — a resumed line already holds it')

  // The paid jobs closed their lines: heads retired, names re-bound.
  assert.ok(!reborn.heads.has('redo-job') && !reborn.heads.has('done-job'), 'delivered jobs hold no heads')
  const ddel = reborn.blocks.find((b) => b.type === 'user' && b.by === 'done-job')!
  assert.equal(ddel.payload.head, '[job done-job done]')
  assert.equal(
    String(reborn.get(ddel.parents[1]!)!.payload?.output),
    'already-done',
    'finished code delivers its result without touching the peripheral twice',
  )
  assert.equal(reborn.runs.size, 0, 'a delivery on the tape clears its register')
  assert.equal(
    JSON.parse(readFileSync(rfile + '.regs', 'utf8')).runs,
    undefined,
    'the register file holds no runs once every debt is paid',
  )

  // A closed job's name re-binds: the respawn is its next incarnation —
  // no fault, no suffix; the closing ref will re-bind it to the new tip.
  rm.root.append('user', 'again', 'user')
  rphase = 2
  await rm.turn()
  await rm.settled()
  const sp9 = reborn.blocks.find((b) => b.type === 'result' && b.payload?.id === 'sp9')!
  assert.notEqual(sp9.payload.fault, true, 'reusing a finished job name is not a fault')
  assert.match(String(sp9.payload.output), /spawned "redo-job"/)
  assert.ok(
    !String(sp9.payload.output).includes('redo-job@'),
    "a closed name re-binds — the respawn is the name's next incarnation",
  )
  assert.ok(!reborn.heads.has('redo-job'), 'the second run closed its line too')
  assert.match(
    String(reborn.get(reborn.names.get('redo-job')!)!.payload?.output),
    /re-run-ok/,
    'the name re-bound to its own new finished tip',
  )

  // Liveness is READABLE: a closed line states its closure at every read
  // — the closing ref is the tip's child, invisible to a backward walk,
  // so without the statement a reader waiting on a finished job would
  // wait forever — and a living agent states its life and the law.
  rm.root.append('user', 'check', 'user')
  rphase = 4
  await rm.turn()
  const rd1 = reborn.blocks.find((b) => b.type === 'result' && b.payload?.id === 'rd1')!
  assert.match(
    String(rd1.payload.output),
    /^\[line "redo-job" is CLOSED — it ended and will never advance/,
    'reading a finished job says so, on every read',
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
  })
  await am.wake()
  await am.settled()
  const fdel = reAgents.blocks.find((b) => b.type === 'user' && b.by === 'fin')!
  assert.ok(fdel, 'the resumed agent turned and delivered — its debt was the unseen opening input')
  assert.equal(fdel.payload.head, '[fin]')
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
// ordinary JOB whose text names the clock device (#!clock) and whose args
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
      if (text.startsWith('[job alarm-9am done]')) return { text: 'the tick woke me', calls: [] }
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
  })
  km.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  for (const t of ['sys_ref', 'sys_spawn'])
    km.root.append('set', { key: `tools/${t}`, value: { description: t } }, 'core')
  km.root.append('user', 'arm the alarm', 'user')
  await km.turn()
  assert.equal(kt.runs.size, 1, 'an armed alarm is a job in the run table — a register, not RAM')
  await km.settled()
  const tick = kt.blocks.find((b) => b.type === 'user' && b.by === 'alarm-9am')!
  assert.ok(tick, 'the tick delivers as a message — the interrupt of the clock')
  assert.match(String(kt.get(tick.parents[1]!)!.payload?.output), /^tick @ /)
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
  })
  assert.deepEqual(dm.resume(), ['overdue'], 'the surviving alarm re-arms at start')
  await dm.settled()
  const lateTick = dreborn.blocks.find((b) => b.type === 'user' && b.by === 'overdue')!
  assert.ok(lateTick, 'the overrun alarm still ticks — at least once, never silently dropped')
  assert.match(
    String(dreborn.get(lateTick.parents[1]!)!.payload?.output),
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
    ratifyVector.startsWith('[mail]') && ratifyVector.includes('EMPTY reply'),
    'the ratify turn carried the machine’s question at the point of use — the choice is stated, never guessed',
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

// ── infrastructure dies mid-turn: contained, and the turn is NOT consumed ───

// A provider out of retries is weather, not a verdict: the trace lands as
// a block (the tape is the record), the process never dies (a wake is a
// floating promise), and the EYE stays put — the unseen input earns a
// retry at the next wake, once the world recovers. A Fault, by contrast,
// is the machine's own lawful refusal and consumes the turn.
{
  const wfile = join(dir, 'weather.jsonl')
  const wt = new Tape(
    new JsonlStore(wfile),
    sha256,
    new FsRegisterStore(wfile + '.regs'),
    new FsBlobStore(wfile + '.blobs'),
  )
  let up = false
  const flaky: Model = {
    id: 'scripted',
    async complete(): Promise<StepOutput> {
      if (!up) throw new Error('provider: still failing after 4 tries — 429 rate-limited')
      return { text: 'answered at last', calls: [] }
    },
  }
  const wm = new Machine({
    tape: wt,
    model: flaky,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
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
  up = true
  await wm.wake() // nothing new landed — yet the turn retries: the eye never covered the question
  const said = [...wt.chain(wt.heads.get('berry'))].find((b) => b.type === 'assistant')!
  assert.equal(
    String(said.payload),
    'answered at last',
    'an infrastructure death consumes no turn — the next wake replays the unseen input',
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

// ── the project speaks English — no Cyrillic in any source, structurally ────

// A rule is a check, never a hope: every source tree is scanned, and one
// Cyrillic character anywhere — code, comments, docs, seed, witness string
// literals — fails the suite naming the exact file and line. Conversation
// tapes are runtime data and are not sources; nothing else is exempt.
{
  const root = join(import.meta.dirname, '..')
  const trees = ['src', 'docs', 'seed', 'scripts', 'eval', 'app/src', 'app/App.tsx', 'README.md']
  const offenders: string[] = []
  const scan = (path: string): void => {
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
