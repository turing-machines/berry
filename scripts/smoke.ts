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
import { foldImage } from '../src/core/image.ts'
import { BUDGETS, messages } from '../src/core/view.ts'
import { Machine } from '../src/core/machine.ts'
import type { Model, Context, StepOutput } from '../src/core/ports.ts'
import { Tape } from '../src/core/tape.ts'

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
  // system/core: that key is main's own law). The tools cell points "at"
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
      // put moves bytes; ref binds the name — one mechanism per concept.
      // Systools run in emission order, and a bare ref names the data just
      // put, so the pairs interleave.
      call('b1', 'sys_put', { from: 'note.txt' }),
      call('n1', 'sys_ref', { name: 'note' }),
      call('b2', 'sys_put', { from: 'src.bin' }),
      call('n2', 'sys_ref', { name: 'bin' }),
      call('b3', 'sys_put', { from: 'leak.txt' }),
      call('n3', 'sys_ref', { name: 'leak' }),
      // The file prior made whole: a script written to a file crosses to
      // the tape with put and runs from its data block.
      call('b4', 'sys_put', { from: 'tool.sh' }),
      call('n4', 'sys_ref', { name: 'text/disk' }),
      call('b5', 'sys_put', { from: 'long.txt' }),
      call('n5', 'sys_ref', { name: 'long' }),
    ],
  },
  {
    text: '',
    calls: [
      call('g1', 'sys_read', { at: 'note' }),
      call('g2', 'sys_export', { at: 'bin', to: 'out.bin' }),
      call('g3', 'sys_read', { at: 'leak' }),
      // A bare-link cell key is an address: the thin system/core cell has
      // no value, only an address — it must resolve, not play dead.
      call('g4', 'sys_read', { at: 'system/core' }),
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
  // The detached call: spawn returns at once; the reply arrives as a message.
  {
    text: '',
    calls: [
      call('sp1', 'sys_spawn', { at: 'poet', args: { topic: 'stars' }, name: 'star-job' }),
      call('sp2', 'sys_spawn', { at: 'bash', args: { command: 'echo bg-ok' }, name: 'bg-job' }),
      call('sp3', 'sys_spawn', { at: 'poet', args: { topic: 'silence' }, name: 'quiet-job', deliver: 'none' }),
      call('sp4', 'sys_spawn', { at: 'agent/courier', name: 'courier-job', deliver: 'none' }),
    ],
  },
  { text: 'spawned', calls: [] },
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
  // The scripted processor declares sight: a put text file must reach a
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
    // The idempotence test below amends system/core to 'my own law' — still main.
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
assert.equal(byId('d1').result.parents.length, 1, 'a put script steps no model')

// The stale-tool class is dead by construction: "at" held a NAME, the name
// was re-bound to a new text, and the very next call runs the new text.
assert.equal(String(byId('e4').result.payload.output).trim(), 'new:4')

// The said-head agent stepped as prose with the span's table (asserted
// inside the scripted model) and merged back like any callee.
assert.equal(byId('sc1').result.payload.output, 'scribe-ok')
assert.equal(byId('sc1').result.parents.length, 2, 'a prose head steps on a branch')

// The prompt tool merged a real branch: first parent the caller's line,
// second the callee's tip, and the callee's chain leads back to the call site.
const poet = byId('p1')
assert.equal(poet.result.parents.length, 2)
assert.equal(poet.result.payload.output, 'a verse about the sea')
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

// The display name of put bytes is the peripheral's own report — the core
// never parses an address; what it names is the peripheral's affair.
assert.equal(note.payload.name, 'note.txt')

// Read shows the edges: parents ride in every block's header, so the
// merge topology — a result's second parent is the callee tip — is
// auditable from inside, by the machine's own gesture.
assert.match(String(byId('g1').result.payload.output), /← [0-9a-f]{64}/)

// A cell key is an address wherever its cell is alive: the thin
// system/core cell (no value, an address) resolves to its set block —
// the fold and the resolver share one liveness rule.
const coreRead = byId('g4').result
assert.notEqual(coreRead.payload.fault, true, 'a bare-link cell key resolves')
assert.match(String(coreRead.payload.output), /system\/core/)

// Read reaches ANY length: the tail of a blob far past the block budget
// is still a page — nothing is clipped before paging.
assert.ok(
  String(byId('g5').result.payload.output).includes('THE-TAIL-MARKER'),
  "a long blob's tail is reachable by paging",
)

// The continuation hint carries the whole question — address, depth,
// offset — or page two would walk a different history.
assert.match(String(byId('g6').result.payload.output), /sys_read\("long", \{depth: 2, from: \d+\}\)/)

// The reply of a bare-link set states a live cell, never a clearing.
assert.match(String(byId('m8').result.payload.output), /tools\/disk → /)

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

// The law is content from the disk: a data block bound at text/core, and
// re-binding the name amends the machine wholesale — the cell never
// changes, and a binding by anyone but the core is never overwritten.
const lawBlock = tape.get(tape.names.get('text/core')!)!
assert.equal(lawBlock.type, 'data', 'the seed law is a data block — put from the disk')
assert.ok(tape.text(lawBlock.hash)!.startsWith('You are berry'), 'the tape speaks the law from its blob')

// A seed file edited on disk is a revision by the core's own hand: boot
// re-puts and re-binds — two blocks, nothing else — and the fold speaks
// the new text through the unchanged cell.
const revised = seed.map((s) =>
  s.key === 'system/core'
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
machine.main.append('ref', { name: 'text/core', at: rebound.hash }, 'berry')
assert.ok(
  [...foldImage(tape, machine.main.tip).system.values()].join('').includes('my rebound law'),
  'the fold speaks the newly bound text on the very next step',
)
assert.equal(boot(machine.main, seed), 0, 'a user-rebound law is never overwritten — even against the stock seed')

machine.main.append('set', { key: 'system/core', value: 'my own law' }, 'berry')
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
    all: Map<string, { tool: string; parent: string; done: boolean }>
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
assert.ok(tape.names.get('star-job') && tape.heads.get('star-job'), 'the job is named at birth — a birth ref, and a living head')

// Code detaches like anything else — one background mechanism, no ad-hoc
// shell backgrounding: the run lands on the job branch, the reply delivers.
const sp2 = find('sp2')
assert.match(sp2.result.payload.output, /spawned "bg-job"/)

await machine.settled()

// The delivery: a message from the job, merging its branch into main.
const delivery = tape.blocks.find((b) => b.type === 'user' && b.by === 'star-job')!
assert.ok(delivery, 'the reply arrives as a message')
assert.equal(delivery.parents.length, 2, 'the delivery merges the job branch')
assert.match(String(delivery.payload), /\[job star-job done\] a verse about stars/)
const jobChain = [...tape.chain(delivery.parents[1]!)].map((b) => b.hash)
assert.ok(jobChain.includes(sp1.call.hash), 'the job branch roots at its call site')

// The wake: the owner turned on the delivery.
const lastSaid = [...tape.chain(machine.main.tip)].find(
  (b) => b.type === 'assistant' && b.by === 'berry',
)!
assert.equal(String(lastSaid.payload), 'the verse arrived')

// The code job delivered: its run is a block on its named branch.
const bgDelivery = tape.blocks.find((b) => b.type === 'user' && b.by === 'bg-job')!
assert.ok(bgDelivery, 'the code job delivers as a message')
assert.match(String(bgDelivery.payload), /\[job bg-job done\] bg-ok/)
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
  [...tape.chain(tape.heads.get('quiet-job')!)].some((b) =>
    String(b.payload).includes('a verse about silence'),
  ),
)

// The ref-only agent ran from the disk: no tools cell anywhere, the ref
// was the entry point, and its work lives on its named branch.
assert.ok(
  [...tape.chain(tape.heads.get('courier-job')!)].some((b) =>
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
assert.ok(surviving.includes(String(lawBlock.payload.blob)), 'seed blobs put before the cut survive')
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

rmSync(dir, { recursive: true, force: true })
console.log(`smoke: ok (${tape.blocks.length} blocks, batch of 3 in ${elapsed}ms)`)
