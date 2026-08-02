import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { FsBlobStore } from '../src/adapters/blobs.ts'
import { redact } from '../src/adapters/env.ts'
import { JsonlStore } from '../src/adapters/jsonl-store.ts'
import { FsRefStore } from '../src/adapters/refs.ts'
import { sha256 } from '../src/adapters/sha256.ts'
import { resetTape } from '../src/adapters/reset.ts'
import { materializeSeed, readSeed } from '../src/adapters/seed.ts'
import { ShellPeripheral } from '../src/adapters/shell.ts'
import { boot } from '../src/core/genesis.ts'
import { foldImage } from '../src/core/image.ts'
import { BUDGETS, transcript } from '../src/core/view.ts'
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
      call('b1', 'sys_put', { file: 'note.txt' }),
      call('n1', 'sys_ref', { name: 'note' }),
      call('b2', 'sys_put', { file: 'src.bin' }),
      call('n2', 'sys_ref', { name: 'bin' }),
      call('b3', 'sys_put', { file: 'leak.txt' }),
      call('n3', 'sys_ref', { name: 'leak' }),
      // The file prior made whole: a script written to a file crosses to
      // the tape with put and runs from its data block.
      call('b4', 'sys_put', { file: 'tool.sh' }),
      call('n4', 'sys_ref', { name: 'text/disk' }),
    ],
  },
  {
    text: '',
    calls: [
      call('g1', 'sys_read', { at: 'note' }),
      call('g2', 'sys_export', { at: 'bin', file: 'out.bin' }),
      call('g3', 'sys_read', { at: 'leak' }),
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
  { text: 'the verse arrived', calls: [] }, // the wake turn: one flush delivered the reply
])

const poetScript = script([
  // The callee sets a tool on its own branch: it must not leak to the caller.
  { text: '', calls: [call('s1', 'sys_set', { key: 'tools/secret', value: { description: 'x' } })] },
  { text: 'a verse about the sea', calls: [] },
])

let sawBytes = false
const model: Model = {
  id: 'scripted',
  // The scripted processor declares sight: a put text file must reach a
  // later step as bytes, not just a header.
  modalities: ['text/'],
  async complete(input: Context): Promise<StepOutput> {
    for (const it of input.transcript)
      if (it.kind === 'data' && it.bytes && it.media === 'text/plain') sawBytes = true
    // The idempotence test below amends system/core to 'my own law' — still main.
    if (input.system.includes('You are berry') || input.system.includes('my own law'))
      return mainScript()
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
      const opening = input.transcript.find((it) => it.kind === 'user')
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

// A secret in the environment, leaked into a file: bytes must survive the
// DMA bit-exact, but the value must never surface as tape text.
const SECRET = 'sk-smoke-supersecret-42'
process.env.SMOKE_API_KEY = SECRET
writeFileSync(join(work, 'leak.txt'), `token=${SECRET}\n`)

const tape = new Tape(
  new JsonlStore(file),
  sha256,
  new FsRefStore(file + '.refs'),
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
// enter the owner's transcript, not be filtered as a foreign act.
machine.main.append('data', { blob: 'f'.repeat(64), size: 3, media: 'image/png', name: 'cat.png' }, 'user')
assert.ok(
  transcript(tape, machine.main.tip, 'berry', BUDGETS).some(
    (it) => it.kind === 'data' && /cat\.png/.test(it.text),
  ),
  'a user attachment enters the transcript',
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

const named = tape.refs.get('answer')
assert.ok(named)
assert.equal(String(tape.get(named!)!.payload), 'branching out')

// ── put/export: the DMA roundtrip ───────────────────────────────────────────────

// A text data block: read decodes the blob behind the reference.
assert.ok(byId('g1').result.payload.output.includes('hello, tape'))
const note = tape.get(tape.refs.get('note')!)!
assert.equal(note.type, 'data')
assert.equal(note.payload.size, 11)

// Reading a blob that holds a secret: the bytes stay raw in the blob store,
// but the text that becomes a block passes the redactor.
assert.ok(byId('g3').result.payload.output.includes('$SMOKE_API_KEY'), 'secret value replaced by name')
assert.ok(!readFileSync(file, 'utf8').includes(SECRET), 'no secret value anywhere on the tape')
const leak = tape.get(tape.refs.get('leak')!)!
assert.ok(readFileSync(join(file + '.blobs', leak.payload.blob), 'utf8').includes(SECRET), 'blob bytes stay bit-exact')

// A binary data block: export writes it back bit-exact.
const bin = tape.get(tape.refs.get('bin')!)!
assert.equal(bin.payload.size, 512)
assert.ok(readFileSync(join(work, 'out.bin')).equals(srcBytes), 'binary roundtrip is bit-exact')

// The tape file carries references, not bytes: blobs live beside it.
assert.ok(/^[0-9a-f]{64}$/.test(bin.payload.blob), 'a data block references its blob by hash')
assert.ok(readFileSync(join(file + '.blobs', bin.payload.blob)).equals(srcBytes))
assert.ok(!readFileSync(file, 'utf8').includes(srcBytes.toString('base64')), 'no base64 in the tape file')

// ── persistence: reload and land on the same machine ─────────────────────────

const reloaded = new Tape(new JsonlStore(file), sha256, new FsRefStore(file + '.refs'))
assert.equal(reloaded.refs.get('main'), machine.main.tip, 'main resumes from the ref table')
assert.deepEqual([...reloaded.refs].sort(), [...tape.refs].sort())
assert.deepEqual(
  Object.keys(foldImage(reloaded, reloaded.refs.get('main')).tools).sort(),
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
const lawBlock = tape.get(tape.refs.get('text/core')!)!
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
assert.ok(tape.refs.get('star-job'), 'the job is named at birth')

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
  [...tape.chain(tape.refs.get('quiet-job')!)].some((b) =>
    String(b.payload).includes('a verse about silence'),
  ),
)

// The ref-only agent ran from the disk: no tools cell anywhere, the ref
// was the entry point, and its work lives on its named branch.
assert.ok(
  [...tape.chain(tape.refs.get('courier-job')!)].some((b) =>
    String(b.payload).includes('delivered'),
  ),
  'a bare ref is a complete agent — spawned by name, equipped by its span',
)

// ── the operator's hard reset: the tape FILE is the single source of truth ──

// Rewind to the poet's call site: everything after it — blocks, names,
// blobs — must be derived away, and a world reloaded from the files must
// see exactly the tape as of that block.
const cutAt = poet.call.hash
const whole = tape.blocks.length
const stats = resetTape(file, cutAt)
const wound = new Tape(new JsonlStore(file), sha256, new FsRefStore(file + '.refs'))
assert.equal(wound.blocks.length + stats.dropped, whole, 'kept + dropped = the whole tape')
assert.equal(wound.blocks.at(-1)!.hash, cutAt, 'the chosen block is the new tip')
assert.equal(wound.refs.get('main'), cutAt, 'main moved to the chosen block')
assert.ok(!wound.refs.has('answer') && !wound.refs.has('star-job'), 'names bound after the cut are gone')
assert.ok(wound.refs.has('text/echo'), 'names bound before the cut survive')
assert.ok(foldImage(wound, cutAt).tools['echo'], 'the fold sees the world as of the cut — the later clearing never happened')
const surviving = readdirSync(file + '.blobs')
assert.ok(!surviving.includes(String(bin.payload.blob)), 'blobs referenced only after the cut are swept')
assert.ok(surviving.includes(String(lawBlock.payload.blob)), 'seed blobs put before the cut survive')
assert.throws(() => resetTape(file, 'f'.repeat(64)), /nothing to reset/, 'an unknown block refuses loudly')

rmSync(dir, { recursive: true, force: true })
console.log(`smoke: ok (${tape.blocks.length} blocks, batch of 3 in ${elapsed}ms)`)
