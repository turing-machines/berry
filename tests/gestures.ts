/**
 * The systool gestures (systools.ts): faults name the way in, a cell
 * never shadows a name, sys_out speaks, and the revision seam is stated
 * at the ingest and at the run.
 * Carved from the one smoke monolith along its organ joints; run by
 * tests/run.ts, standalone with `node tests/gestures.ts`.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { FsBlobStore } from '../adapters/blobs.ts'
import { nodeDefer } from '../adapters/defer.ts'
import { JsonlStore } from '../adapters/jsonl-store.ts'
import { FsRegisterStore } from '../adapters/registers.ts'
import { sha256 } from '../adapters/sha256.ts'
import { ShellPeripheral } from '../adapters/shell.ts'
import { Machine } from '../core/machine.ts'
import { redact } from '../adapters/env.ts'
import { foldImage } from '../core/image.ts'
import type { Model, Context, StepOutput } from '../core/ports.ts'
import { Tape } from '../core/tape.ts'
import { call, script, until } from './lib.ts'

const dir = mkdtempSync(join(tmpdir(), 'berry-gestures-'))
const work = join(dir, '.berry', 'work')
mkdirSync(work, { recursive: true })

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
        // The mirror: a NEW name over a live cell's key would shadow the
        // cell (names answer first) while the ack claimed a clean bind.
        call('cc4', 'sys_ref', { name: 'tools/sys_set', at: 'system/berry' }),
        // An already-bound name re-binds freely — re-binding is the one
        // lawful amendment, never caught by the mirror.
        call('cc5', 'sys_ref', { name: 'text/x', at: 'system/berry' }),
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
  const cc4 = ct.blocks.find((b) => b.type === 'result' && (b.payload as any)?.id === 'cc4')!
  assert.equal(cc4.payload.fault, true, 'a NEW name over a live cell key refuses — the mirror of set-on-name')
  assert.match(String(cc4.payload.output), /live cell/, 'the refusal names the shadow')
  assert.ok(
    !ct.blocks.some((b) => b.type === 'ref' && (b.payload as any)?.name === 'tools/sys_set'),
    'no shadowing ref landed — the cell stays readable',
  )
  const cc5 = ct.blocks.find((b) => b.type === 'result' && (b.payload as any)?.id === 'cc5')!
  assert.notEqual(cc5.payload.fault, true, 'an already-bound name re-binds — the lawful amendment stays open')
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

// ── the seam at the RUN: spawn and attach state bytes whose source moved on ──

// The tg-bridge tape, second visit: bridge.py EDITED on the peripheral
// after its ingest, the binding silently still on the pre-edit bytes —
// both spawns ran a script that could never write the file the spawner
// then probed four turns for, and the session died on a wrong cwd guess.
// The sys_in note (above) fires only at the NEXT ingest, and the doomed
// path never ingests again: it edits, then runs. So the ingest records
// its source address, and the acts that RUN or ARM the bytes re-read it —
// a changed source is stated AT the act. A statement, never an act: a
// name still moves by sys_ref alone.
{
  const sfile = join(dir, 'run-seam.jsonl')
  const st = new Tape(
    new JsonlStore(sfile),
    sha256,
    new FsRegisterStore(sfile + '.regs'),
    new FsBlobStore(sfile + '.blobs'),
  )
  const sScript = script([
    { text: '', calls: [call('sm1', 'sys_in', { from: 'seam.sh' })] },
    { text: '', calls: [call('sm2', 'sys_ref', { name: 'text/seam' })] },
    { text: '', calls: [call('sm3', 'sys_spawn', { at: 'text/seam', name: 'seam0', deliver: 'none' })] },
    { text: 'bound', calls: [] },
    { text: '', calls: [call('sm4', 'sys_spawn', { at: 'text/seam', name: 'seam1', deliver: 'none' })] },
    { text: '', calls: [call('sm5', 'sys_set', { key: 'tools/seam', at: 'text/seam' })] },
    { text: 'done', calls: [] },
  ])
  const smodel: Model = {
    id: 'scripted',
    async complete(): Promise<StepOutput> {
      return sScript()
    },
  }
  const sm = new Machine({
    tape: st,
    model: smodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  sm.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  for (const t of ['sys_in', 'sys_ref', 'sys_spawn', 'sys_set'])
    sm.root.append('set', { key: `tools/${t}`, value: { description: t } }, 'core')
  writeFileSync(join(work, 'seam.sh'), '#!/bin/sh\necho one\n')
  sm.root.append('user', 'ingest, bind, run', 'user')
  await sm.turn()
  writeFileSync(join(work, 'seam.sh'), '#!/bin/sh\necho two\n')
  sm.root.append('user', 'run again', 'user')
  await sm.turn()
  await sm.settled()
  const sres = (id: string) => st.blocks.find((b) => b.type === 'result' && (b.payload as any)?.id === id)!
  assert.ok(
    st.blocks.some((b) => b.type === 'data' && (b.payload as any)?.from === 'seam.sh'),
    'the ingest records its source address — the provenance the seam re-reads',
  )
  assert.ok(
    !String(sres('sm3').payload.output).includes('NOTE:'),
    'an unchanged source spawns without a note',
  )
  assert.match(
    String(sres('sm4').payload.output),
    /NOTE: "seam\.sh" on the peripheral has changed since this ingest — the OLD bytes are what runs/,
    'a spawn of moved-on bytes states the seam at the act',
  )
  assert.match(String(sres('sm4').payload.output), /a bare sys_ref re-binds/, 'and names the mending act')
  assert.match(
    String(sres('sm5').payload.output),
    /NOTE: "seam\.sh" on the peripheral has changed/,
    'arming a tool with moved-on bytes states the same seam',
  )
}

// ── the ghost day: a re-share is a grant, a tools cell runs what it ─────────
// attaches, and a page opens at the words that name it

// One evening, one cascade (the ghost tape): a model re-shared its own
// bash with sys_set(key: "tools/bash", value: "", at: "tools/bash") —
// read as standing, the empty string ate the schema and un-granted the
// cell; the entry then resolved to a SET block, and the loader spoke the
// system cell standing in the walked span — ANOTHER AGENT'S LAW — so an
// agent named "bash" stepped where a shell was asked, calling bash in
// itself to the depth wall, three confabulated identities on one line.
// The same evening a sys_read(from: "TO MAKE AN AGENT") answered a
// silent "(empty)" and sent the model through recall and three blind
// page walks. The laws that pin the day dead: "" is absence (the
// re-share IS the grant it meant), a tools cell asked to RUN is what it
// attaches (the walk ends at the declared text, never at the span's
// law), an empty ask lands no "{}" block on a callee line, and a
// non-numeric "from" anchors the page at its words — words standing
// nowhere are a statement, never an empty page.
{
  const gfile = join(dir, 'ghost-day.jsonl')
  const gt = new Tape(
    new JsonlStore(gfile),
    sha256,
    new FsRegisterStore(gfile + '.regs'),
    new FsBlobStore(gfile + '.blobs'),
  )
  const LONG = 'PREAMBLE of the law.\n\nTO MAKE AN AGENT\nspawn the pearl at the anchor.\n\nTHE TAIL.'
  const gsteps = script([
    { text: '#!/bin/sh\necho wrench-ran', calls: [call('gh1', 'sys_ref', { name: 'text/wrench' })] },
    {
      text: '',
      calls: [
        call('gh2', 'sys_set', {
          key: 'tools/wrench',
          value: { description: 'turn a bolt', params: { a: 'the bolt' } },
          at: 'text/wrench',
        }),
      ],
    },
    // The re-share, verbatim from the tape: value "" beside the cell's own key.
    { text: '', calls: [call('gh3', 'sys_set', { key: 'tools/wrench', value: '', at: 'tools/wrench' })] },
    { text: '', calls: [call('gh4', 'wrench', { a: 'ok' })] },
    // A full cell whose ADDRESS names a tools cell: runs the attached text too.
    {
      text: '',
      calls: [
        call('gh5', 'sys_set', { key: 'tools/wrench2', value: { description: 'the same wrench, aliased' }, at: 'tools/wrench' }),
      ],
    },
    { text: '', calls: [call('gh6', 'wrench2', {})] },
    { text: 'You are the oracle. Answer with one word.', calls: [call('gh7', 'sys_ref', { name: 'text/oracle' })] },
    { text: '', calls: [call('gh8', 'sys_set', { key: 'tools/oracle', value: { description: 'ask the oracle' }, at: 'text/oracle' })] },
    { text: '', calls: [call('gh9', 'oracle', {})] },
    { text: LONG, calls: [call('gh10', 'sys_ref', { name: 'text/long' })] },
    { text: '', calls: [call('gh11', 'sys_read', { at: 'text/long', from: 'TO MAKE AN AGENT' })] },
    { text: '', calls: [call('gh12', 'sys_read', { at: 'text/long', from: 'NO SUCH WORDS' })] },
    { text: 'done', calls: [] },
  ])
  const gmodel: Model = {
    id: 'scripted',
    async complete(ctx: Context): Promise<StepOutput> {
      if (ctx.system.startsWith('You are the oracle')) return { text: 'yes', calls: [] }
      return gsteps()
    },
  }
  const gm = new Machine({
    tape: gt,
    model: gmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  gm.root.append('set', { key: 'system/berry', value: 'You are the ghost root.' }, 'core')
  for (const t of ['sys_ref', 'sys_set', 'sys_read'])
    gm.root.append('set', { key: `tools/${t}`, value: { description: t } }, 'core')
  gm.root.append('user', 'go', 'user')
  await gm.turn()
  await gm.settled()
  const gres = (id: string) =>
    gt.blocks.find((b) => b.type === 'result' && (b.payload as any)?.id === id)! as any
  const ganswer = (id: string) => {
    const r = gres(id)
    return r.payload.output !== undefined
      ? String(r.payload.output)
      : String(gt.get(r.parents[1])?.payload ?? '')
  }

  // "" is absence: the re-share left a GRANT, and the table still holds
  // the schema and the entry whole — nothing was eaten.
  const gtools = foldImage(gt, gm.root.tip).tools
  assert.equal(
    (gtools['wrench']!.value as { description?: string }).description,
    'turn a bolt',
    'a re-share with value: "" is the grant it meant — the standing schema survives',
  )
  assert.ok(!gres('gh3').payload.fault, 'the re-share is a lawful gesture, not a fault')
  // The class pin: the call after the re-share RUNS THE SCRIPT — a
  // process answered; no agent ever stepped on the tool's line.
  assert.match(ganswer('gh4'), /wrench-ran/, 'the re-shared tool still runs its declared text')
  assert.match(
    ganswer('gh6'),
    /wrench-ran/,
    'an entry addressing a tools CELL runs what the cell attaches — never the span’s law',
  )
  // The empty ask on a prompt tool: the callee's opening states the
  // truth; a bare "{}" block never lands anywhere on the tape.
  assert.match(ganswer('gh9'), /yes/, 'the argless prompt tool answered')
  assert.ok(
    gt.blocks.some((b) => b.type === 'user' && String(b.payload).startsWith('[called with no args')),
    'an argless call opens with the statement, not a lie',
  )
  assert.ok(
    !gt.blocks.some((b) => b.type === 'user' && b.payload === '{}'),
    'a bare "{}" block never lands on a callee line',
  )
  // The page anchors at its words — and absent words are a statement.
  assert.ok(
    String(gres('gh11').payload.output).startsWith('TO MAKE AN AGENT'),
    'a non-numeric "from" opens the page at the words that name it',
  )
  assert.match(String(gres('gh11').payload.output), /pearl at the anchor/)
  assert.match(
    String(gres('gh12').payload.output),
    /occurs nowhere in this content .* pages by char offset, or by the words/,
    'words standing nowhere are a plain statement, never a silent empty page',
  )
}

// ── bare sys_kill is the empty reply, never a terminator ────────────────────

// The terminator tapes: the root ended EVERY turn with sys_kill({}), and
// the machine rewarded the habit — "read as: done — this turn ends here"
// plus an ended turn taught a terminator no law has. The gesture is the
// EMPTY REPLY in sayable form, lawful exactly where the empty reply
// would ratify: covered mail stands and this turn laid no words of its
// own. Anywhere else the ack teaches, the turn runs on, and the reply
// ends it by itself.
{
  const kfile = join(dir, 'terminator.jsonl')
  const kt = new Tape(
    new JsonlStore(kfile),
    sha256,
    new FsRegisterStore(kfile + '.regs'),
    new FsBlobStore(kfile + '.blobs'),
  )
  const ksteps = script([
    // The habit: words laid, then the ceremony kill riding the same step.
    { text: 'the answer you asked for', calls: [call('t1', 'sys_kill', {})] },
    // The lesson did not end the turn — the loop runs on; the empty
    // reply is what ends it.
    { text: '', calls: [] },
    // The lawful moment: covered mail, no words of this turn's own — the
    // bare gesture alone ratifies and ends the turn (no further step).
    { text: '', calls: [call('t2', 'sys_kill', {})] },
  ])
  const kmodel: Model = {
    id: 'scripted',
    async complete(): Promise<StepOutput> {
      return ksteps()
    },
  }
  const km = new Machine({
    tape: kt,
    model: kmodel,
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  km.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  km.root.append('set', { key: 'tools/sys_kill', value: { description: 'kill' } }, 'core')
  km.root.append('user', 'answer me', 'user')
  await km.turn()

  const kres = (id: string) => kt.blocks.find((b) => b.type === 'result' && (b.payload as any)?.id === id)!
  assert.match(
    String((kres('t1').payload as any).output),
    /A turn is NEVER ended by a gesture.*This call changed nothing/s,
    'the ceremony kill is taught, not rewarded',
  )
  assert.match(
    String((kres('t1').payload as any).output),
    /the reply you laid this turn already answers the mail/,
    'the ack names what actually answers',
  )
  assert.ok(kt.heads.has('berry'), 'the root line lives on')

  // The ratify state, built the way the machine reads it: unseen input
  // with the line's own words already standing above it.
  km.root.append('user', 'a late ask the reply above already covers', 'user')
  const covering = km.root.append('assistant', 'the standing reply covering it', 'berry')
  await km.turn()
  const t2 = kres('t2')
  assert.match(
    String((t2.payload as any).output),
    /^RATIFIED — the standing reply stays the one answer/,
    'over covered mail with no words of its own, the bare gesture ratifies',
  )
  assert.ok(
    (kt.indexOf(kt.sawOf('berry')!) ?? -1) >= (kt.indexOf(covering.hash) ?? 0) - 1,
    'the ratifying turn consumed the covered span — the eye stands over it',
  )
  assert.throws(() => ksteps(), /script exhausted/, 'the ratify turn ended at the gesture — no extra step was begged')
}

rmSync(dir, { recursive: true, force: true })
