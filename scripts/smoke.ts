import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { FsBlobStore } from '../src/adapters/blobs.ts'
import { redact } from '../src/adapters/env.ts'
import { JsonlStore } from '../src/adapters/jsonl-store.ts'
import { FsRegisterStore } from '../src/adapters/registers.ts'
import { sha256 } from '../src/adapters/sha256.ts'
import { resetTape } from '../src/adapters/reset.ts'
import { materializeSeed, readSeed } from '../src/adapters/seed.ts'
import { ShellPeripheral } from '../src/adapters/shell.ts'
import { boot } from '../src/core/genesis.ts'
import { foldImage, imageAt } from '../src/core/image.ts'
import { BUDGETS, messages } from '../src/core/view.ts'
import { Machine } from '../src/core/machine.ts'
import type { Model, Context, StepOutput } from '../src/core/ports.ts'
import { Branch, Tape } from '../src/core/tape.ts'

/**
 * The machine run offline: a scripted processor instead of a provider.
 * Proves the call convention — call sites on the caller's line, callees on
 * forked branches stepping in parallel, results merging back with the callee
 * tip as second parent — and the one way to be an agent: a tools cell
 * whose implementation is the set block's second parent, an image folded
 * from cells on the tape, args arriving as the opening message.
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
  // system/berry: that key is main's own law). The tools cell points "at"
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
  // turn that SEES the faulted result in its window — and "main" is a
  // head, not a bindable name: the hijack is refused at the gesture.
  { text: '', calls: [call('r9', 'sys_ref', { name: 'main' })] },
  { text: 'the button is broken — noted', calls: [] },
  // A ref-only agent, NO tools cell — and the equip cell laid AFTER the
  // text: only the REF-binding seal can reach it, a head-anchored fold
  // cannot. The ref is the birth certificate, same as a declaration.
  {
    text: 'You are a courier. Answer with exactly one word: delivered',
    calls: [call('m12', 'sys_set', { key: 'tools/echo3', at: 'text/echo' })],
  },
  { text: '', calls: [call('r4', 'sys_ref', { name: 'agent/courier' })] },
  // A worker that narrates: one real call, then a plan with no calls —
  // the shape that delivers a status note as the report. The machine's
  // grace (detached runs only) must challenge that silence exactly once.
  {
    text: 'You are a waffler. Work, then answer.',
    calls: [call('m13', 'sys_set', { key: 'tools/wecho', at: 'text/echo' })],
  },
  { text: '', calls: [call('r5', 'sys_ref', { name: 'agent/waffler' })] },
  // Two more workers for the grace's other exits: the stander confirms
  // with an EMPTY reply (the challenged reply stands, no restatement);
  // the echoer restates identically (the original block stands, no
  // duplicate). The bare ref rides the saying step and names the text.
  {
    text: 'You are a stander. Work, then answer.',
    calls: [call('r6', 'sys_ref', { name: 'agent/stander' })],
  },
  {
    text: 'You are an echoer. Work, then answer.',
    calls: [call('r7', 'sys_ref', { name: 'agent/echoer' })],
  },
  // The detached call: spawn returns at once; the reply arrives as a message.
  {
    text: '',
    calls: [
      call('sp1', 'sys_spawn', { at: 'poet', args: { topic: 'stars' }, name: 'star-job' }),
      call('sp2', 'sys_spawn', { at: 'bash', args: { command: 'echo bg-ok' }, name: 'bg-job' }),
      call('sp3', 'sys_spawn', { at: 'poet', args: { topic: 'silence' }, name: 'quiet-job', deliver: 'none' }),
      call('sp4', 'sys_spawn', { at: 'agent/courier', name: 'courier-job', deliver: 'none' }),
      call('sp5', 'sys_spawn', { at: 'agent/waffler', name: 'waffle-job' }),
      call('sp6', 'sys_spawn', { at: 'agent/stander', name: 'stand-job' }),
      call('sp7', 'sys_spawn', { at: 'agent/echoer', name: 'echo-job' }),
    ],
  },
  { text: 'spawned', calls: [] },
])

const wafflerScript = script([
  { text: 'working on it', calls: [call('w1', 'wecho', { a: 'w' })] },
  // The narration trap: work done, then a plan with no calls — without
  // the grace this line would deliver as the entire result.
  { text: 'good output — now let me analyze it further', calls: [] },
  { text: 'waffle-final', calls: [] },
])

const standerScript = script([
  { text: '', calls: [call('st1', 'wecho', { a: 's' })] },
  { text: 'the-standing-report', calls: [] },
  // Silence over the challenge: the reply above stands and delivers.
  { text: '', calls: [] },
])

const echoerScript = script([
  { text: '', calls: [call('ec1', 'wecho', { a: 'e' })] },
  { text: 'echo-answer', calls: [] },
  // An identical restatement: the original block stands — no duplicate.
  { text: 'echo-answer', calls: [] },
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
    // The idempotence test below amends system/berry to 'my own law' — still main.
    if (input.system.includes('You are berry') || input.system.includes('my own law')) {
      // Wake turns answer by content, not position: deliveries batch into
      // one flush OR arrive as two — either is the mailbox's honest truth.
      const newestUser = [...input.messages].reverse().find((it) => it.role === 'user')
      if (newestUser && 'text' in newestUser) {
        if (newestUser.text.startsWith('[job ')) return { text: 'the verse arrived', calls: [] }
        if (newestUser.text === 'ground check') return { text: 'grounded', calls: [] }
      }
      return mainScript()
    }
    if (input.system.startsWith('You are a waffler')) {
      const out = wafflerScript()
      if (out.text === 'waffle-final')
        assert.ok(
          input.messages.some(
            (m) => m.role === 'user' && 'text' in m && /\[machine protocol\] That reply made no tool calls/.test(m.text),
          ),
          'the grace challenge is in the run window when the final reply steps',
        )
      return out
    }
    if (input.system.startsWith('You are a stander')) return standerScript()
    if (input.system.startsWith('You are an echoer')) return echoerScript()
    if (input.system.startsWith('You are a courier')) {
      // Spawned by durable name, bound by ref alone: the ref seals the
      // span — the cell laid before it equips the callee, nothing leaks.
      const names = input.tools.map((t) => t.name)
      assert.ok(names.includes('echo3'), 'the ref-binding seals the span: echo3 equips the courier')
      assert.ok(!names.includes('sys_read') && !names.includes('poet'), 'nothing outside the span leaks in')
      return { text: 'delivered', calls: [] }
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
const seeded = boot(machine.main, seed)
assert.ok(seeded >= 2, 'genesis seeds the systools and the disk seed')
const seedText = (key: string) =>
  Buffer.from(seed.find((s) => s.key === key)!.text!.data, 'base64').toString()

machine.main.append('user', 'go', 'user')

const started = Date.now()
const answer = await machine.turn()
const elapsed = Date.now() - started

assert.equal(answer, 'done')
assert.ok(sawBytes, 'a supported data block reaches the step as the media itself')

// An OUTSIDE data block (a user attachment) is conversation too: it must
// enter the owner's window, not be filtered as a foreign act.
machine.main.append('data', { blob: 'f'.repeat(64), size: 3, media: 'image/png', name: 'cat.png' }, 'user')
assert.ok(
  messages(tape, machine.main.tip, BUDGETS).some(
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
  const win = messages(tape, machine.main.tip, BUDGETS)
  const it = win.find((m) => m.role === 'result' && m.id === 'p1')
  assert.ok(it && it.role === 'result' && it.output === 'a verse about the sea', 'the view materializes the merged reply')
}
const calleeTip = poet.result.parents[1]!
assert.equal(tape.get(calleeTip)!.by, 'poet')
const calleeChain = [...tape.chain(calleeTip)].map((b) => b.hash)
assert.ok(calleeChain.includes(poet.call.hash), 'callee chain reaches its call site')
assert.ok(!calleeChain.includes(poet.result.hash), 'callee chain does not contain the merge')

// ── images: inheritance down, no leak back ───────────────────────────────────

const mainImage = foldImage(tape, machine.main.tip)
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
// echo was cleared on main after the stretch was laid: the image is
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
assert.equal(reloaded.heads.get('main'), machine.main.tip, 'main resumes from the register file')
assert.deepEqual([...reloaded.names].sort(), [...tape.names].sort())
assert.deepEqual([...reloaded.heads].sort(), [...tape.heads].sort())
assert.deepEqual(
  Object.keys(foldImage(reloaded, reloaded.heads.get('main')).tools).sort(),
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

assert.equal(boot(machine.main, seed), 0, 'a second boot writes nothing')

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
assert.equal(boot(machine.main, revised), 2, 'an edited seed file re-puts and re-binds — nothing else')
assert.ok(
  [...foldImage(tape, machine.main.tip).system.values()].join('').includes('revised on disk'),
  'the fold speaks the revised seed on the very next step',
)
assert.equal(boot(machine.main, revised), 0, 'the revision is idempotent')

const rebound = tape.append('assistant', 'my rebound law', 'berry', [])
machine.main.append('ref', { name: 'text/berry', at: rebound.hash }, 'berry')
assert.ok(
  [...foldImage(tape, machine.main.tip).system.values()].join('').includes('my rebound law'),
  'the fold speaks the newly bound text on the very next step',
)
assert.equal(boot(machine.main, seed), 0, 'a user-rebound law is never overwritten — even against the stock seed')

machine.main.append('set', { key: 'system/berry', value: 'my own law' }, 'berry')
assert.equal(boot(machine.main, seed), 0, 'what the machine amended is never overwritten')

// ── surface-visible tools: a screen event calls, no model step ───────────────

const pong = tape.append('assistant', '#!/bin/bash\necho pong', 'berry', [])
machine.main.merge(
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
machine.main.append(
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
// one turn, the machine sees the faulted result, and rebinding "main" from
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
assert.ok(!tape.names.has('main'), 'no ref block ever bound "main" — the table stays clean')
const lastRepair = [...tape.chain(machine.main.tip)].find((b) => b.type === 'assistant')!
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
assert.equal(poetScreen!.parent, 'main')
assert.ok(poetScreen!.done, 'the merge completes the screen')
assert.ok(![...scr.all.values()].some((w) => w.tool === 'echo'), 'code tools spawn no screen')
assert.ok(!scr.rows.get('main')!.some((b) => b.by === 'poet'), 'branch blocks stay off the root')

// ── the sixth systool: spawn — the detached call ────────────────────────────────

machine.main.append('user', 'now spawn', 'user')
await machine.turn()

const find = (id: string) => ({
  call: tape.blocks.find((b) => b.type === 'call' && b.payload.id === id)!,
  result: tape.blocks.find((b) => b.type === 'result' && b.payload.id === id)!,
})

// The ack: one parent on the caller's line — a name instead of a result.
const sp1 = find('sp1')
assert.match(sp1.result.payload.output, /spawned "star-job"/)
assert.equal(sp1.result.parents.length, 1)
assert.ok(tape.names.get('star-job'), 'the job is named at birth — a birth ref')

// The birth manifest: the table a callee is born with is a fact the
// machine STATES at the birth — a missing tool is visible right in the
// ack, never discovered at the first flail.
assert.match(
  sp1.result.payload.output,
  /with tools: echo, sys_ref, sys_set/,
  'the ack names the sealed table',
)
assert.match(
  find('sp4').result.payload.output,
  /with tools: echo3/,
  'a ref-only agent manifests its sealed span too',
)

// Code detaches like anything else — one background mechanism, no ad-hoc
// shell backgrounding: the run lands on the job branch, the reply delivers.
const sp2 = find('sp2')
assert.match(sp2.result.payload.output, /spawned "bg-job"/)
assert.ok(
  !String(sp2.result.payload.output).includes('with tools'),
  'a code run carries no table — no manifest to state',
)

await machine.settled()

// The finished runs CLOSED their lines: heads retired — the register file
// holds only the living — while each name re-bound to its finished tip,
// so reading by name keeps meeting the newest work.
for (const n of ['star-job', 'bg-job', 'quiet-job', 'courier-job', 'waffle-job', 'stand-job', 'echo-job'])
  assert.ok(!tape.heads.has(n), `"${n}" retired its head at delivery`)

// THE GRACE: a detached run that worked and then fell silent with a plan
// is challenged once — a protocol block by "core" on its own line, cutting
// no span, earning no turn — and the reply AFTER the challenge is the
// delivery. The envelope tallies the run's work where the author reads it.
const wdel = tape.blocks.find((b) => b.type === 'user' && b.by === 'waffle-job')!
assert.ok(wdel, 'the waffler delivers')
assert.equal(wdel.payload.head, '[job waffle-job done — 1 call]', 'the envelope tallies the calls made')
assert.equal(
  String(tape.get(wdel.parents[1]!)!.payload),
  'waffle-final',
  'the post-grace reply is the delivery — never the narrated plan',
)
assert.ok(
  [...tape.chain(tape.names.get('waffle-job')!)].some(
    (b) => b.type === 'user' && b.by === 'core' && /machine protocol/.test(String(b.payload)),
  ),
  'the grace challenge is a block on the run line',
)
assert.ok(
  ![...tape.chain(tape.names.get('star-job')!)].some(
    (b) => b.type === 'user' && b.by === 'core' && /machine protocol/.test(String(b.payload)),
  ),
  'a run that answers at once is never challenged',
)

// THE STAND: silence over the challenge confirms — the challenged reply IS
// the result, at no cost. The quote gate finds the block that SPEAKS it
// (one above the standing challenge), so the delivery's second parent and
// the closing ref both name the work, never the protocol block.
const sdel = tape.blocks.find((b) => b.type === 'user' && b.by === 'stand-job')!
assert.ok(sdel, 'the stander delivers')
assert.equal(sdel.payload.head, '[job stand-job done — 1 call]')
assert.equal(
  String(tape.get(sdel.parents[1]!)!.payload),
  'the-standing-report',
  'the delivery quotes the block that speaks the reply — never the challenge at the tip',
)
assert.equal(
  String(tape.get(tape.names.get('stand-job')!)!.payload),
  'the-standing-report',
  'the closing ref binds the name to the work, never to protocol prose',
)
assert.equal(
  tape.blocks.filter((b) => b.type === 'assistant' && b.payload === 'the-standing-report').length,
  1,
  'standing costs no restatement — the reply lives once',
)

// THE DEDUP: an identical restatement is the original standing.
const edel = tape.blocks.find((b) => b.type === 'user' && b.by === 'echo-job')!
assert.equal(String(tape.get(edel.parents[1]!)!.payload), 'echo-answer')
assert.equal(
  tape.blocks.filter((b) => b.type === 'assistant' && b.payload === 'echo-answer').length,
  1,
  'an identical restatement appends no second block',
)

// THE SCREEN STATUS LAW (the compositor's seam, pinned on a real tape):
// a spawned run's screen ends by the closing signature — the core's one
// liveness reader — never by the spawn's ack result, which lands while the
// run still works; the birth ref names the screen.
{
  const scr2 = screensOf(tape.blocks as unknown[])
  const star = [...scr2.all.values()].find((w) => w.name === 'star-job')
  assert.ok(star, 'the birth ref names the run screen')
  assert.ok(star!.done, 'the closing ref ends the run screen')
  const closingAt = tape.blocks.findIndex(
    (b) => b.type === 'ref' && b.by === 'star-job' && b.payload?.name === 'star-job',
  )
  assert.ok(closingAt > 0, 'the closing ref is on the tape')
  const mid = screensOf(tape.blocks.slice(0, closingAt) as unknown[])
  const starMid = [...mid.all.values()].find((w) => w.name === 'star-job')
  assert.ok(
    starMid && !starMid.done,
    "the spawn's ack never ends the screen — before the closing ref the line reads live",
  )
}
assert.equal(
  String(tape.get(tape.names.get('star-job')!)!.payload),
  'a verse about stars',
  'the closing ref re-binds the name to the finished tip',
)

// The delivery: a QUOTING message from the job — the envelope rides the
// block, the verse stays where it was said (the run's tip, named by the
// second parent), and the window materializes the quote.
const delivery = tape.blocks.find((b) => b.type === 'user' && b.by === 'star-job')!
assert.ok(delivery, 'the reply arrives as a message')
assert.equal(delivery.parents.length, 2, 'the delivery merges the job branch')
assert.equal(delivery.payload.head, '[job star-job done]', 'the envelope rides the block')
assert.equal(
  String(tape.get(delivery.parents[1]!)!.payload),
  'a verse about stars',
  'the reply lives once, on the run line',
)
{
  const win = messages(tape, machine.main.tip, BUDGETS)
  const it = win.find((m) => m.role === 'user' && m.text.startsWith('[job star-job done]'))
  assert.ok(
    it && 'text' in it && it.text.includes('a verse about stars'),
    'the window speaks the delivery quote',
  )
}
const jobChain = [...tape.chain(delivery.parents[1]!)].map((b) => b.hash)
assert.ok(jobChain.includes(sp1.call.hash), 'the job branch roots at its call site')

// The wake: the owner turned on the delivery.
const lastSaid = [...tape.chain(machine.main.tip)].find(
  (b) => b.type === 'assistant' && b.by === 'berry',
)!
assert.equal(String(lastSaid.payload), 'the verse arrived')

// The code job delivered: its run is a block on its named branch, and the
// delivery quotes that result block — stdout lives once too.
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

// The silent job: no delivery — its verse lives on its branch, by name.
assert.ok(
  !tape.blocks.some((b) => b.type === 'user' && b.by === 'quiet-job'),
  'deliver "none" stays silent',
)
assert.ok(
  [...tape.chain(tape.names.get('quiet-job')!)].some((b) =>
    String(b.payload).includes('a verse about silence'),
  ),
)

// The ref-only agent ran from the disk: no tools cell anywhere, the ref
// was the entry point, and its work lives on its named branch.
assert.ok(
  [...tape.chain(tape.names.get('courier-job')!)].some((b) =>
    String(b.payload).includes('delivered'),
  ),
  'a bare ref is a complete agent — spawned by name, equipped by its span',
)

// ── view/floor: the window grounds at a cell; the image never does ──────────

// The machine floors its own window at a named block: the very next turn
// sees the ground as its oldest item — compaction is this cell plus a
// summary, policy over one mechanism.
machine.main.append('set', { key: 'view/floor', at: 'answer' }, 'berry')
machine.main.append('user', 'ground check', 'user')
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
assert.equal(foldImage(tape, machine.main.tip).view.get('floor'), ground.hash)
machine.main.merge('set', { key: 'view/floor', at: 'no-such-name-xyz' }, 'berry', ground.hash)
assert.equal(
  foldImage(tape, machine.main.tip).view.get('floor'),
  ground.hash,
  'a dead address falls back to the set-time pin — never silently mute',
)

// An address cycle cannot hang the fold: resolve never recurses, so a
// degenerate a→b→a pair settles by set-time pins — here, with none, both
// keys go silent. Termination is the invariant; muteness is the author's.
machine.main.append('set', { key: 'system/cyc-a', at: 'system/cyc-b' }, 'berry')
machine.main.append('set', { key: 'system/cyc-b', at: 'system/cyc-a' }, 'berry')
const cycled = foldImage(tape, machine.main.tip)
assert.ok(!cycled.system.has('system/cyc-a') && !cycled.system.has('system/cyc-b'))

// Clearing lifts the floor: the whole line is the window again.
machine.main.append('set', { key: 'view/floor', value: null }, 'berry')
assert.equal(foldImage(tape, machine.main.tip).view.get('floor'), undefined)
assert.ok(
  messages(tape, machine.main.tip, BUDGETS).some((it) => it.role === 'user' && it.text === 'go'),
  'clearing the floor restores the unbounded walk',
)

// ── the eye is a register: a restart earns no turn over a seen line ─────────

const resumed = new Tape(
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
  tape: resumed,
  model: dead,
  peripheral: new ShellPeripheral(join(dir, '.berry')),
  redact,
})
assert.equal(m2.saw, machine.saw, 'the eye survives the restart — a register, not RAM')
const quiet2 = resumed.blocks.length
await m2.wake()
assert.equal(resumed.blocks.length, quiet2, 'a restart + wake over a seen line writes nothing')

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
assert.equal(wound.heads.get('main'), cutAt, 'main moved to the chosen block')
assert.ok(!wound.names.has('answer') && !wound.names.has('star-job'), 'names bound after the cut are gone')
assert.ok(!wound.heads.has('star-job'), 'heads other than main die with the rewind')
assert.ok(wound.names.has('text/echo'), 'names bound before the cut survive — replayed from the log, no sidecar')
assert.ok(foldImage(wound, cutAt).tools['echo'], 'the fold sees the world as of the cut — the later clearing never happened')
const surviving = readdirSync(file + '.blobs')
assert.ok(!surviving.includes(String(bin.payload.blob)), 'blobs referenced only after the cut are swept')
assert.ok(surviving.includes(String(lawBlock.payload.blob)), 'seed blobs brought in before the cut survive')
assert.throws(() => resetTape(file, 'f'.repeat(64)), /nothing to reset/, 'an unknown block refuses loudly')

// After a rewind the register file holds no eye: a conservative one
// derives from the machine's newest words on the surviving log, and a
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
// the previous outside input, and a job's delivery alike.
{
  const wt = new Tape(new JsonlStore(join(dir, 'witness.jsonl')), sha256)
  const line = new Branch(wt, undefined, 'main')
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

  line.append('user', '[job x done] hi', 'x-job') // a delivery: foreign words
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

// ── the run table: a restart re-steps what a crash cut short ────────────────

// A spawn's promise — "its reply will arrive" — is backed by the tape and
// the registers, never by a process. Stage the crash: a run registered,
// its seed laid, no step taken; and a code run finished but undelivered.
// A fresh machine must pay both debts, then hold no registers.
{
  const rfile = join(dir, 'resume.jsonl')
  const rt = new Tape(new JsonlStore(rfile), sha256, new FsRegisterStore(rfile + '.regs'))
  const rblobs = new FsBlobStore(rfile + '.blobs')
  const rmain = new Branch(rt, undefined, 'main')
  rmain.append('user', 'go', 'user')
  rmain.append('set', { key: 'tools/sys_spawn', value: { description: 'spawn' } }, 'berry')
  rmain.append('set', { key: 'tools/sys_read', value: { description: 'read' } }, 'berry')
  const fin = rmain.append('assistant', 'You are a finisher. Say finish-ok.', 'berry')
  rmain.append('ref', { name: 'agent/fin', at: fin.hash }, 'berry')
  const site = rmain.append(
    'call',
    { id: 'spR', name: 'sys_spawn', args: JSON.stringify({ at: 'agent/fin', name: 'fin-job' }) },
    'berry',
  )
  rmain.append('ref', { name: 'fin-job', at: site.hash }, 'berry')
  rt.setRun('fin-job', site.hash)
  const finBr = new Branch(rt, site.hash, 'fin-job')
  finBr.append('user', '{}', 'berry')
  // The crash landed right after an INNER tool result — which wears the
  // run's own `by`. Only a completion whose id IS the run's name counts
  // as finished; this line must re-step, never deliver the inner noise.
  // The inner result is a FAULT: the delivery envelope must count it.
  finBr.append('call', { id: 'inner_0', name: 'bash', args: '{}' }, 'fin-job')
  finBr.append(
    'result',
    { id: 'inner_0', name: 'bash', output: 'fault: inner-noise', fault: true },
    'fin-job',
  )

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
    reborn.runs.get('fin-job'),
    site.hash,
    'the run table survives the restart — a register, not RAM',
  )
  let phase = 1
  const finisher: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      if (ctx.system.startsWith('You are a finisher')) return { text: 'finish-ok', calls: [] }
      if (phase === 2) {
        phase = 3
        return {
          text: '',
          calls: [
            { id: 'sp9', tool: 'sys_spawn', args: JSON.stringify({ at: 'agent/fin', name: 'fin-job' }) },
          ],
        }
      }
      if (phase === 3) return { text: 'respawned', calls: [] }
      if (phase === 4) {
        phase = 5
        return {
          text: '',
          calls: [
            { id: 'rd1', tool: 'sys_read', args: JSON.stringify({ at: 'fin-job' }) },
            { id: 'rd2', tool: 'sys_read', args: JSON.stringify({ at: 'main' }) },
          ],
        }
      }
      if (phase === 5) return { text: 'checked', calls: [] }
      return { text: 'noted', calls: [] } // main, woken by the deliveries
    },
  }
  const rm = new Machine({
    tape: reborn,
    model: finisher,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
  })
  assert.deepEqual(rm.resume().sort(), ['done-job', 'fin-job'], 'registered runs re-step at start')
  await rm.settled()

  const rdel = reborn.blocks.find((b) => b.type === 'user' && b.by === 'fin-job')!
  assert.ok(rdel, 'the resumed run delivers')
  assert.equal(
    rdel.payload.head,
    '[job fin-job done — 1 call, 1 faulted]',
    "the envelope carries the run's health — the author's maintenance signal",
  )
  assert.equal(
    String(reborn.get(rdel.parents[1]!)!.payload),
    'finish-ok',
    'an inner result is not a completion — the run re-stepped, never delivered its noise',
  )
  assert.equal(rdel.parents.length, 2, 'the delivery merges the run branch')
  const seeds = [...reborn.chain(reborn.names.get('fin-job')!)].filter(
    (b) => b.type === 'user' && b.by === 'berry',
  )
  assert.equal(seeds.length, 1, 'the seed is laid once, at birth — a resumed line already holds it')

  // The paid runs closed their lines: heads retired, names re-bound.
  assert.ok(!reborn.heads.has('fin-job') && !reborn.heads.has('done-job'), 'delivered runs hold no heads')
  assert.equal(String(reborn.get(reborn.names.get('fin-job')!)!.payload), 'finish-ok')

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

  // A TAKEN name never faults: models reuse memorable names, and a refusal
  // whose recovery is mechanical is a refusal the machine absorbs — the
  // name is qualified with the site, and the ack states what stands.
  rm.main.append('user', 'again', 'user')
  phase = 2
  await rm.turn()
  await rm.settled()
  const sp9 = reborn.blocks.find((b) => b.type === 'result' && b.payload?.id === 'sp9')!
  assert.notEqual(sp9.payload.fault, true, 'reusing a finished run name is not a fault')
  assert.match(
    String(sp9.payload.output),
    /spawned "fin-job@[0-9a-f]{12}"/,
    'the taken name is qualified with the site — the ack states the name that stands',
  )
  const q = String(sp9.payload.output).match(/"(fin-job@[0-9a-f]{12})"/)![1]!
  assert.ok(!reborn.heads.has(q), 'the second run closed its line too')
  assert.equal(
    String(reborn.get(reborn.names.get(q)!)!.payload),
    'finish-ok',
    'its name re-bound to its own finished tip',
  )

  // Liveness is READABLE: a closed line states its closure at every read
  // — the closing ref is the tip's child, invisible to a backward walk,
  // so without the statement a reader waiting on a finished run would
  // wait forever — and a live head states that it may still advance.
  rm.main.append('user', 'check', 'user')
  phase = 4
  await rm.turn()
  const rd1 = reborn.blocks.find((b) => b.type === 'result' && b.payload?.id === 'rd1')!
  assert.match(
    String(rd1.payload.output),
    /^\[line "fin-job" is CLOSED — it ended and will never advance/,
    'reading a finished run says so, on every read',
  )
  const rd2 = reborn.blocks.find((b) => b.type === 'result' && b.payload?.id === 'rd2')!
  assert.match(
    String(rd2.payload.output),
    /^\[line "main" is LIVE/,
    'reading a live line says it may still advance',
  )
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
  const mtext = qm.main.append('assistant', 'You are mute. Say nothing.', 'berry')
  qm.main.append('ref', { name: 'text/mute', at: mtext.hash }, 'berry')
  qm.main.append(
    'set',
    { key: 'tools/mute', value: { description: 'says nothing' }, at: 'text/mute' },
    'berry',
  )
  qm.main.append('user', 'go quiet', 'user')
  await qm.turn()
  const mu = qt.blocks.find((b) => b.type === 'result' && b.payload.id === 'mu1')!
  assert.equal(mu.parents.length, 2, 'the empty reply still merges its branch')
  assert.equal(
    mu.payload.output,
    '(empty)',
    'an unsaid reply stays inline — never a quote of the seed',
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
    ym.main.append('set', { key: `tools/${t}`, value: { description: t } }, 'berry')
  ym.main.append('user', 'look', 'user')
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

rmSync(dir, { recursive: true, force: true })
console.log(`smoke: ok (${tape.blocks.length} blocks, batch of 3 in ${elapsed}ms)`)
