/**
 * The birth of a line (spawn.ts): the atomic grant, the charitable grant
 * list, string args opening a line verbatim, the lived name answering its
 * CODE (never its biography), and the argless birth stating itself.
 * Carved from the one smoke monolith along its organ joints; run by
 * tests/run.ts, standalone with `node tests/birth.ts`.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { FsBlobStore } from '../adapters/blobs.ts'
import { nodeDefer } from '../adapters/defer.ts'
import { JsonlStore } from '../adapters/jsonl-store.ts'
import { FsRegisterStore } from '../adapters/registers.ts'
import { sha256 } from '../adapters/sha256.ts'
import { ShellPeripheral } from '../adapters/shell.ts'
import type { Block } from '../core/block.ts'
import { Machine } from '../core/machine.ts'
import { redact } from '../adapters/env.ts'
import { foldImage } from '../core/image.ts'
import { bornTo } from '../core/spawn.ts'
import type { Model, Context, StepOutput } from '../core/ports.ts'
import { Tape } from '../core/tape.ts'
import { call, script, until } from './lib.ts'

const dir = mkdtempSync(join(tmpdir(), 'berry-birth-'))
const work = join(dir, '.berry', 'work')
mkdirSync(work, { recursive: true })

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
    // The grant list as models say it first: a JSON-ENCODED string (the
    // tg-bridge tape: split on commas it refused "[\"bash\"" while listing
    // bash as callable — and the session's first agent spawn died on it).
    {
      text: '',
      calls: [
        call('gs5', 'sys_spawn', {
          at: 'agent/helper',
          name: 'h5',
          args: 'hi',
          tools: '["echo", "sys_kill"]',
          deliver: 'none',
        }),
      ],
    },
    // The glued tail (the ghost tape): the provider leaks an artifact
    // onto the field — a closing tag, a literal "\n" — and the junk must
    // never become a name: the complete array inside the husk IS the list.
    {
      text: '',
      calls: [
        call('gs6', 'sys_spawn', {
          at: 'agent/helper',
          name: 'h6',
          args: 'hi',
          tools: '["echo", "sys_kill"]</tools>',
          deliver: 'none',
        }),
      ],
    },
    {
      text: '',
      calls: [
        call('gs7', 'sys_spawn', {
          at: 'agent/helper',
          name: 'h7',
          args: 'hi',
          tools: '["echo"]\\n',
          deliver: 'none',
        }),
      ],
    },
    {
      text: '',
      calls: [
        call('gs8', 'sys_spawn', {
          at: 'agent/helper',
          name: 'h8',
          args: 'hi',
          tools: { item: 'sys_kill' },
          deliver: 'none',
        }),
      ],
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
  assert.match(
    String(gres('gs5').payload.output),
    /with tools: echo, sys_kill/,
    'a JSON-encoded grant list reads as the list it means — a fault contradicting its own table is unconstructible',
  )
  assert.match(
    String(gres('gs6').payload.output),
    /with tools: echo, sys_kill/,
    'a provider-glued tag after the array never becomes a name — the complete array inside the husk is the list',
  )
  assert.match(
    String(gres('gs7').payload.output),
    /with tools: echo/,
    'a literal backslash-n glued to the array tail never becomes a name',
  )
  assert.match(
    String(gres('gs8').payload.output),
    /with tools: sys_kill/,
    'a schema-dressed grant object reads as the list it means — the dispatcher tape\'s silent "no tools" drop is dead',
  )

  // The grant cells land ON the born line as references through the
  // caller's own key, pinned at the declaring cell — and the born table
  // RESOLVES through them: value and entry point inherited whole.
  const gsite = gt.blocks.find((b) => b.type === 'call' && b.payload.id === 'gs1')!
  const helperLine: Block[] = []
  for (const b of gt.trajectory(gt.heads.get('helper'))) {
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
      if (ctx.system.startsWith('You are the asker'))
        // A life ends only by NAME — one's own included; the bare gesture
        // teaches and lives (the suicide tape).
        return { text: '42', calls: [call('ae1', 'sys_kill', { name: 'asker' })] }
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

// ── a lived name answers its CODE, never its biography ──────────────────────

// The bridge tape: code and line shared one name. The birth ref re-bound
// the name to its own spawn SITE, the kill to the line's finished words —
// and every later spawn over the name ran the biography: a respawn after
// death birthed an AGENT from the line's last words (acked as success), a
// second spawn over the live name ran its head block, and resume declared
// "text is gone" over a healthy script. A spawn at a lived name is the
// next INCARNATION: it re-runs what the birth site resolved (bornTo, as
// of the site) — while a deliberate re-bind, the lawful amendment, stays
// the newest word and wins.
{
  const lfile = join(dir, 'lived-name.jsonl')
  const lt = new Tape(
    new JsonlStore(lfile),
    sha256,
    new FsRegisterStore(lfile + '.regs'),
    new FsBlobStore(lfile + '.blobs'),
  )
  const phases = new Map<string, StepOutput[]>([
    ['go', [{ text: '', calls: [call('b1', 'sys_spawn', { at: 'br', name: 'br', deliver: 'none' })] }, { text: 'first', calls: [] }]],
    ['again', [{ text: '', calls: [call('b2', 'sys_spawn', { at: 'br', name: 'br', deliver: 'none' })] }, { text: 'second', calls: [] }]],
    ['thrice', [{ text: '', calls: [call('b2b', 'sys_spawn', { at: 'br', name: 'br', deliver: 'none' })] }, { text: 'third', calls: [] }]],
    [
      'rebind',
      [
        {
          text: '',
          calls: [call('b3', 'sys_ref', { name: 'br', at: 'CODE2' }), call('b4', 'sys_spawn', { at: 'br', name: 'br', deliver: 'none' })],
        },
        { text: 'third', calls: [] },
      ],
    ],
    [
      'live',
      [
        {
          text: '',
          calls: [
            call('b5', 'sys_spawn', { at: 'livebr', name: 'livebr', deliver: 'none' }),
            call('b6', 'sys_spawn', { at: 'livebr', name: 'livebr', deliver: 'none' }),
          ],
        },
        { text: 'fourth', calls: [] },
      ],
    ],
  ])
  const lmodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      const newest = [...ctx.messages].reverse().find((m) => m.role === 'user')
      const text = newest && 'text' in newest ? newest.text : ''
      const q = phases.get(text)
      if (q?.length) return q.shift()!
      return { text: 'noted', calls: [] }
    },
  }
  const lm = new Machine({
    tape: lt,
    model: lmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  lm.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  lm.root.append('set', { key: 'tools/sys_spawn', value: { description: 'spawn' } }, 'berry')
  lm.root.append('set', { key: 'tools/sys_ref', value: { description: 'ref' } }, 'berry')
  const code1 = lm.root.append('assistant', '#!/bin/sh\necho "bridge-one"', 'berry')
  lm.root.append('ref', { name: 'br', at: code1.hash }, 'berry')
  const code2 = lm.root.append('assistant', '#!/bin/sh\necho "bridge-two"', 'berry')
  const daemon = lm.root.append('assistant', '#!/bin/sh\nwhile read line; do echo "up:$line"; done', 'berry')
  lm.root.append('ref', { name: 'livebr', at: daemon.hash }, 'berry')
  // The scripted ref speaks the real hash — the placeholder resolves here.
  for (const q of phases.get('rebind')!)
    for (const c of q.calls ?? [])
      if (c.args) c.args = c.args.replace('CODE2', code2.hash)

  const lres = (id: string) => lt.blocks.find((b) => b.type === 'result' && b.payload.id === id)!

  lm.root.append('user', 'go', 'user')
  await lm.wake()
  await lm.settled()
  await until(() => !lt.heads.has('br'), 'the one-shot closes; its name binds the finished words')
  assert.match(String(lres('b1').payload.output), /spawned "br" from assistant by berry: "#!\/bin\/sh/)

  // The respawn after death: the closing ref binds the WORDS — the next
  // incarnation still runs the CODE, as a process, under its own name.
  lm.root.append('user', 'again', 'user')
  await lm.wake()
  await lm.settled()
  await until(
    () => lt.blocks.filter((b) => b.type === 'assistant' && b.by === 'br' && /bridge-one/.test(String(b.payload))).length >= 2,
    'the second incarnation re-ran the code',
  )
  const b2out = String(lres('b2').payload.output)
  assert.match(b2out, /spawned "br" from assistant by berry: "#!\/bin\/sh/, 'the respawn found the code through the birth site — never the last words')
  assert.match(b2out, /a process on the peripheral/, 'the next incarnation is a PROCESS — no agent born from a corpse quote')
  assert.ok(!b2out.includes('"br@'), "the respawn IS the name's next incarnation — no suffix")

  // The THIRD incarnation: by now the newest refs for "br" are the second
  // birth and the FIRST closing — lifecycle both. Without the skip in
  // resolveAt, incarnation one's closing words would shadow the code from
  // here on; the biography never answers, however deep it stacks.
  lm.root.append('user', 'thrice', 'user')
  await lm.wake()
  await lm.settled()
  await until(
    () => lt.blocks.filter((b) => b.type === 'assistant' && b.by === 'br' && /bridge-one/.test(String(b.payload))).length >= 3,
    'the third incarnation still runs the code',
  )
  assert.match(String(lres('b2b').payload.output), /spawned "br" from assistant by berry: "#!\/bin\/sh/)

  // The lawful amendment wins: a deliberate re-bind after death is the
  // newest word — the spawn runs the NEW code, not the birth's.
  lm.root.append('user', 'rebind', 'user')
  await lm.wake()
  await lm.settled()
  await until(
    () => lt.blocks.some((b) => b.type === 'assistant' && b.by === 'br' && /bridge-two/.test(String(b.payload))),
    'the re-bound name runs the new code',
  )
  assert.match(String(lres('b4').payload.output), /bridge-two/, 'the ack glimpses the amended text')

  // A spawn over the LIVE name: the incarnation qualifies with the site
  // and runs the same CODE — never an agent born from the head block.
  // (settled() waits for every run's exit — daemons end first.)
  lm.root.append('user', 'live', 'user')
  await lm.wake()
  await until(() => lt.blocks.some((b) => b.type === 'result' && b.payload.id === 'b6'), 'the twin spawn acks')
  const b6out = String(lres('b6').payload.output)
  assert.match(b6out, /spawned "livebr@/, 'a living name is untouchable — the twin qualifies with the site')
  assert.match(b6out, /from assistant by berry: "#!\/bin\/sh/, 'the twin runs the code the line was born to, not its head block')
  assert.match(b6out, /a process on the peripheral/)
  const twin = b6out.match(/spawned "(livebr@[^"]+)"/)![1]!
  lm.end('livebr')
  lm.end(twin)
  await until(() => !lt.heads.has('livebr') && !lt.heads.has(twin), 'both daemons end')
  await lm.settled()
}

// ── the mirror law is dead: a law cell naming the line's own name ───────────

// The bridge tape: system/tg_agent at "tg_agent" — the address is the
// LINE's own name. The fold once resolved heads first, so from its second
// turn the agent's law became whatever its tip happened to be: its own
// newest reply when that was a string, the pinned prompt when it was an
// envelope — a law flickering by block type. Content never reads heads
// and never lifecycle refs: the deliberate ref answers at every fold,
// whatever the line says and however many times it is reborn.
{
  const mfile = join(dir, 'mirror.jsonl')
  const mt = new Tape(
    new JsonlStore(mfile),
    sha256,
    new FsRegisterStore(mfile + '.regs'),
    new FsBlobStore(mfile + '.blobs'),
  )
  const laws: string[] = []
  const mScript = script([
    { text: '', calls: [call('tw1', 'sys_spawn', { at: 'twin', name: 'twin', args: 'first word' })] },
    { text: 'spawned', calls: [] },
    { text: '', calls: [call('tw2', 'sys_out', { text: 'second word', to: 'twin' })] },
    { text: 'sent', calls: [] },
    { text: 'noted', calls: [] },
  ])
  const mmodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      if (ctx.system.startsWith('You are the twin')) {
        laws.push(ctx.system)
        return { text: `reply-${laws.length}`, calls: [] }
      }
      return mScript()
    },
  }
  const mm = new Machine({
    tape: mt,
    model: mmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  mm.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  mm.root.append('set', { key: 'tools/sys_spawn', value: { description: 'spawn' } }, 'core')
  mm.root.append('set', { key: 'tools/sys_out', value: { description: 'say' } }, 'berry')
  const twp = mm.root.append('assistant', 'You are the twin. Reply one word.', 'berry')
  mm.root.append('ref', { name: 'twin', at: twp.hash }, 'berry')
  mm.root.append('user', 'go', 'user')
  await mm.wake()
  await mm.settled()
  await until(() => laws.length >= 2, "the second word earns the twin's second turn")
  await mm.settled()
  assert.equal(laws.length, 2, 'two inputs, two turns')
  assert.ok(
    laws.every((l) => l.startsWith('You are the twin')),
    "the law holds on EVERY turn — never the line's own newest reply (the mirror law is unconstructible)",
  )
  const second = mt.blocks.find((b) => b.type === 'assistant' && b.payload === 'reply-2')
  assert.ok(second, 'the second turn answered under the standing law')
}

// ── the argless birth states itself — "{}" is a lie the agent answers ───────

// The bridge tape, three times in one evening: an argless spawn landed
// "{}" as the opening — a user message that says nothing — and each born
// line's first turn answered the lie ("it looks like you've sent an empty
// message"), the noise delivered to the route. The truth of an argless
// spawn is the birth itself: the opening states it, the agent's first
// turn answers its LAW — and the stall of a never-woken line is equally
// unconstructible.
{
  const bfile = join(dir, 'argless.jsonl')
  const bt = new Tape(
    new JsonlStore(bfile),
    sha256,
    new FsRegisterStore(bfile + '.regs'),
    new FsBlobStore(bfile + '.blobs'),
  )
  const bScript = script([
    { text: '', calls: [call('bg1', 'sys_spawn', { at: 'agent/watcher', name: 'watcher', deliver: 'none' })] },
    { text: 'spawned', calls: [] },
  ])
  const bmodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      if (ctx.system.startsWith('You are the watcher')) return { text: 'watching', calls: [] }
      return bScript()
    },
  }
  const bm = new Machine({
    tape: bt,
    model: bmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  bm.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  bm.root.append('set', { key: 'tools/sys_spawn', value: { description: 'spawn' } }, 'core')
  const bprompt = bm.root.append('assistant', 'You are the watcher. Watch.', 'berry')
  bm.root.append('ref', { name: 'agent/watcher', at: bprompt.hash }, 'berry')
  bm.root.append('user', 'spawn the watcher', 'user')
  await bm.wake()
  await bm.settled()
  await until(
    () => [...bt.trajectory(bt.heads.get('watcher'))].some((b) => b.type === 'assistant' && b.payload === 'watching'),
    'the argless birth still earns the first turn — no inert line',
  )
  const wline = [...bt.trajectory(bt.heads.get('watcher'))]
  assert.ok(
    !wline.some((b) => b.type === 'user' && b.payload === '{}'),
    'no "{}" lands — the empty-object opening is a lie about what the spawner said',
  )
  const wopen = wline.find((b) => b.type === 'user' && b.by === 'berry')!
  assert.match(
    String(wopen.payload),
    /^\[born with no opening words/,
    'the opening states the birth — the truth an argless spawn actually holds',
  )
}

// ── spawn at a peripheral path: the ingest fuses into the birth ─────────────

// Three tapes in a row opened with the same fault: the model writes a
// file and spawns it — "spawn the file I just wrote" is every model's
// first prior — and the mend was the same three-call dance every
// session. An address the tape does not hold reads as a peripheral one
// (agnostic: the machine's own load port, no userland tool's schema):
// the bytes land as a from-stamped data block FIRST — a spawn runs TAPE
// bytes, always — and the birth ref's set-time pin (P2) makes the
// certificate answer at resume, where a path resolves to nothing. Both
// worlds empty still faults, naming both.
{
  const ffile = join(dir, 'file-spawn.jsonl')
  const ft2 = new Tape(
    new JsonlStore(ffile),
    sha256,
    new FsRegisterStore(ffile + '.regs'),
    new FsBlobStore(ffile + '.blobs'),
  )
  writeFileSync(join(work, 'probe_file.sh'), '#!/bin/sh\necho file-probe-ran\n')
  const fsteps = script([
    { text: '', calls: [call('fs1', 'sys_spawn', { at: 'probe_file.sh', name: 'fileprobe' })] },
    { text: '', calls: [call('fs2', 'sys_spawn', { at: 'no/such/file.sh', name: 'ghostprobe' })] },
    { text: 'file spawned', calls: [] },
  ])
  const fmach = new Machine({
    tape: ft2,
    model: {
      id: 'scripted',
      async complete(): Promise<StepOutput> {
        try {
          return fsteps()
        } catch {
          return { text: 'noted', calls: [] }
        }
      },
    },
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  fmach.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  fmach.root.append('set', { key: 'tools/sys_spawn', value: { description: 'sys_spawn' } }, 'core')
  fmach.root.append('user', 'run the file', 'user')
  await fmach.wake()
  await until(() => !ft2.leash.has('fileprobe'), 'the file-born run exits', 15_000)
  await fmach.settled()
  const fres = (id: string) =>
    ft2.blocks.find((b) => b.type === 'result' && (b.payload as any)?.id === id)! as any
  assert.ok(!fres('fs1').payload.fault, 'a path spawn is charity, never the recurring fault')
  assert.match(
    String(fres('fs1').payload.output),
    /bytes landed on the tape first .*re-spawning "probe_file\.sh" after an edit ingests the revision/,
    'the ack states the ingest and the revision law at the act',
  )
  const fdata = ft2.blocks.find(
    (b) => b.type === 'data' && (b.payload as any)?.from === 'probe_file.sh',
  )!
  assert.ok(fdata, 'the bytes land as a from-stamped data block — the tape stays the truth of what ran')
  await until(
    () =>
      ft2.blocks.some(
        (b) => b.by === 'fileprobe' && b.type === 'assistant' && String(b.payload).includes('file-probe-ran'),
      ),
    'the ingested block runs — its words land on the born line',
  )
  const fsite = ft2.blocks.find(
    (b) =>
      b.type === 'call' &&
      (b.payload as any)?.name === 'sys_spawn' &&
      String((b.payload as any)?.args ?? '').includes('probe_file'),
  )!
  assert.equal(
    bornTo(ft2, fsite.hash).at,
    fdata.hash,
    "the birth ref's pin answers where the path cannot — a resume re-runs the ingested bytes, never 'text is gone'",
  )
  assert.ok(fres('fs2').payload.fault, 'a miss in both worlds still faults')
  assert.match(
    String(fres('fs2').payload.output),
    /the peripheral loads no file there/,
    'the both-miss fault names both worlds and the mend',
  )
}


rmSync(dir, { recursive: true, force: true })
