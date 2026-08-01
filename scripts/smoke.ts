import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { FsBlobStore } from '../src/adapters/blobs.ts'
import { redact } from '../src/adapters/env.ts'
import { JsonlStore } from '../src/adapters/jsonl-store.ts'
import { FsRefStore } from '../src/adapters/refs.ts'
import { sha256 } from '../src/adapters/sha256.ts'
import { ShellPeripheral } from '../src/adapters/shell.ts'
import { boot, INVENTORY } from '../src/core/genesis.ts'
import { foldImage } from '../src/core/image.ts'
import { BUDGETS, transcript } from '../src/core/view.ts'
import { Machine } from '../src/core/kernel.ts'
import type { Model, StepInput, StepOutput } from '../src/core/ports.ts'
import { Tape } from '../src/core/tape.ts'

/**
 * The machine run offline: a scripted processor instead of a provider.
 * Proves the call convention — call sites on the caller's line, callees on
 * forked branches stepping in parallel, results merging back with the callee
 * tip as second parent, and no mount leaking across a merge.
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

const mainScript = script([
  {
    text: '',
    calls: [
      call('m1', 'mount', {
        region: 'tools',
        key: 'echo',
        value: {
          description: 'echo a value, slowly',
          params: { a: 'the value' },
          body: '#!/bin/sh\nsleep 0.4\necho "out:$A"',
        },
      }),
      call('m2', 'mount', {
        region: 'tools',
        key: 'poet',
        value: {
          description: 'write a verse',
          params: { topic: 'the theme' },
          // Gates are granted like any tool (§6): a callee calls only what
          // its descriptor lists plus what it mounts on its own branch.
          tools: ['ref', 'mount'],
          body: 'You are a poet writing about ${topic}.',
        },
      }),
    ],
  },
  {
    text: 'branching out',
    calls: [
      call('e1', 'echo', { a: '1' }),
      call('e2', 'echo', { a: '2' }),
      call('p1', 'poet', { topic: 'sea' }),
    ],
  },
  { text: '', calls: [call('r1', 'ref', { name: 'answer' })] },
  {
    text: '',
    calls: [
      call('b1', 'put', { file: 'note.txt', name: 'note' }),
      call('b2', 'put', { file: 'src.bin', name: 'bin' }),
      call('b3', 'put', { file: 'leak.txt', name: 'leak' }),
    ],
  },
  {
    text: '',
    calls: [
      call('g1', 'read', { addr: 'note' }),
      call('g2', 'export', { addr: 'bin', file: 'out.bin' }),
      call('g3', 'read', { addr: 'leak' }),
    ],
  },
  // Providers force mount.value to be an object, so removal arrives as {}.
  { text: '', calls: [call('m3', 'mount', { region: 'tools', key: 'echo', value: {} })] },
  { text: 'done', calls: [] },
  // The detached call: spawn returns at once; the reply arrives as a message.
  {
    text: '',
    calls: [
      call('sp1', 'spawn', { tool: 'poet', args: { topic: 'stars' }, name: 'star-job' }),
      call('sp2', 'spawn', { tool: 'bash', args: { command: 'true' } }),
      call('sp3', 'spawn', { tool: 'poet', args: { topic: 'silence' }, name: 'quiet-job', deliver: 'none' }),
    ],
  },
  { text: 'spawned', calls: [] },
  { text: 'the verse arrived', calls: [] }, // the wake turn: one flush delivered the reply
])

const poetScript = script([
  // The callee mounts a tool on its own branch: it must not leak to the caller.
  { text: '', calls: [call('s1', 'mount', { region: 'tools', key: 'secret', value: { body: 'x' } })] },
  { text: 'a verse about the sea', calls: [] },
])

let sawBytes = false
const model: Model = {
  id: 'scripted',
  // The scripted processor declares sight: a put text file must reach a
  // later step as bytes, not just a header.
  modalities: ['text/'],
  async complete(input: StepInput): Promise<StepOutput> {
    for (const it of input.transcript)
      if (it.kind === 'data' && it.bytes && it.media === 'text/plain') sawBytes = true
    // The idempotence test below amends system/core to 'my own law' — still main.
    if (input.system.includes('You are berry') || input.system.includes('my own law'))
      return mainScript()
    if (input.system.startsWith('You are a poet')) {
      // A gate listed in the descriptor is declared to the callee.
      assert.ok(input.tools.some((t) => t.name === 'ref'), 'poet holds the ref gate')
      if (input.system.includes('about stars')) return { text: 'a verse about stars', calls: [] }
      if (input.system.includes('about silence')) return { text: 'a verse about silence', calls: [] }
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

// A secret in the environment, leaked into a file: bytes must survive the
// DMA bit-exact, but the value must never surface as tape text.
const SECRET = 'sk-smoke-supersecret-42'
process.env.SMOKE_API_KEY = SECRET
writeFileSync(join(work, 'leak.txt'), `token=${SECRET}\n`)

const tape = new Tape(new JsonlStore(file), sha256, new FsRefStore(file + '.refs'))
const machine = new Machine({
  tape,
  blobs: new FsBlobStore(file + '.blobs'),
  model,
  peripheral: new ShellPeripheral(join(dir, '.berry')),
  redact,
})

const seeded = boot(machine.main)
assert.ok(seeded >= 2, 'genesis seeds the system prompt, bash')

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
assert.ok(!mainImage.tools['echo'], 'mounting {} removes the key — the provider-shaped null')
assert.ok(!mainImage.tools['secret'], 'a callee mount must die with its branch')

const calleeImage = foldImage(tape, calleeTip)
assert.ok(calleeImage.tools['secret'], 'the callee sees its own mount')
assert.ok(calleeImage.tools['echo'], 'the callee inherits the image at its fork point')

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

assert.equal(boot(machine.main), 0, 'a second boot writes nothing')
machine.main.append('mount', { region: 'system', key: 'core', value: 'my own law' }, 'berry')
assert.equal(boot(machine.main), 0, 'what the machine amended is never overwritten')

// ── surface-visible tools: a screen event calls, no model step ───────────────

machine.main.append(
  'mount',
  {
    region: 'tools',
    key: 'ping',
    value: { description: 'pong', visibility: ['surface'], body: '#!/bin/bash\necho pong' },
  },
  'berry',
)
assert.match(await machine.invoke('ping', {}), /pong/, 'the periphery calls a surface tool')
assert.match(
  await machine.invoke('bash', { command: 'true' }),
  /fault:.*surface/,
  'a model-only tool refuses screen events',
)

// ── file tools: the edit contract, exercised on the real peripheral ──────────

const aci = new ShellPeripheral(join(dir, 'aci'))
const inv = INVENTORY as Record<string, { body: string }>
await aci.run('write_file', inv.write_file!.body, {
  file: 'a.py',
  content: 'def f():\n    return 1\n\ndef g():\n    return 1\n',
})
assert.match(await aci.run('read_file', inv.read_file!.body, { file: 'a.py' }), /1\tdef f/)
await assert.rejects(
  aci.run('edit_file', inv.edit_file!.body, { file: 'a.py', old: '    return 1', new: 'x' }),
  /found 2 matches.*lines 2, 5/s,
  'ambiguity names the collisions',
)
assert.match(
  await aci.run('edit_file', inv.edit_file!.body, {
    file: 'a.py',
    old: 'def f():\n    return 1',
    new: 'def f():\n    return 2',
  }),
  /replaced 1 occurrence.*2\tdef f|replaced 1 occurrence/s,
  'a unique edit lands and shows a snippet',
)
await assert.rejects(
  aci.run('edit_file', inv.edit_file!.body, {
    file: 'a.py',
    old: 'def g():',
    new: 'def g(:',
  }),
  /syntax error.*NOT changed/s,
  'the lint gate rejects without applying',
)
await assert.rejects(
  aci.run('edit_file', inv.edit_file!.body, { file: 'a.py', old: 'def h():', new: 'x' }),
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
assert.ok(poetScreen, 'a prompt-bodied call is a screen of its own')
assert.equal(poetScreen!.parent, 'main')
assert.ok(poetScreen!.done, 'the merge completes the screen')
assert.ok(![...scr.all.values()].some((w) => w.tool === 'echo'), 'code tools spawn no screen')
assert.ok(!scr.rows.get('main')!.some((b) => b.by === 'poet'), 'branch blocks stay off the root')

// ── the sixth gate: spawn — the detached call ────────────────────────────────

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

// A code body has no steps to detach.
const sp2 = find('sp2')
assert.equal(sp2.result.payload.fault, true)
assert.match(sp2.result.payload.output, /code body/)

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

rmSync(dir, { recursive: true, force: true })
console.log(`smoke: ok (${tape.blocks.length} blocks, batch of 3 in ${elapsed}ms)`)
