/**
 * Restart pays every debt: the run table re-opens crashed runs, agents
 * replay unseen input, and a fresh stdin receives what the tape holds.
 * Carved from the one smoke monolith along its organ joints; run by
 * tests/run.ts, standalone with `node tests/resume.ts`.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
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
import { closes } from '../core/image.ts'
import type { Model, Context, StepOutput } from '../core/ports.ts'
import { chunkHead } from '../core/aci/protocol.ts'
import { Branch, Tape } from '../core/tape.ts'
import { until } from './lib.ts'

const dir = mkdtempSync(join(tmpdir(), 'berry-resume-'))
const work = join(dir, '.berry', 'work')
mkdirSync(work, { recursive: true })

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

  // A KILLED run's debt: the ending certificate (the result the close
  // lays for an act's ending, mirror of the fault certificate) rides as
  // the closing ref's own first parent — the ref itself binds the
  // finished words, a name answers its biography — and the crash cut
  // only the delivery. resume re-reads the certificate and re-delivers
  // the TRUE ending: it once knew no ended, and a killed run
  // re-delivered as "done".
  const ksite = rmain.append(
    'call',
    { id: 'spK', name: 'sys_spawn', args: JSON.stringify({ at: 'text/sh', name: 'killed-proc' }) },
    'berry',
  )
  rmain.append('ref', { name: 'killed-proc', at: ksite.hash }, 'berry')
  rt.setRun('killed-proc', ksite.hash)
  const kbr = new Branch(rt, ksite.hash, 'killed-proc')
  kbr.append('user', '{}', 'berry')
  const kwork = kbr.append('assistant', 'polling…', 'killed-proc')
  kbr.append(
    'result',
    { id: 'killed-proc', name: 'text/sh', output: 'ended by sys_kill' },
    'killed-proc',
  )
  kbr.append('ref', { name: 'killed-proc', at: kwork.hash }, 'killed-proc')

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

  // THE SHARED NAME: code and line under one word — the bridge tape's own
  // shape. The birth ref re-binds the name to its own SITE, so a restart
  // resolving today's binding lands on the call block and declares "text
  // is gone" over a healthy script — then kills the live daemon it was
  // supposed to revive. resume reads the address AS OF the site (bornTo):
  // the ref laid before the birth still names the code.
  const shc = rmain.append('assistant', '#!/bin/sh\necho "shared-ok"', 'berry')
  rmain.append('ref', { name: 'shared', at: shc.hash }, 'berry')
  const ssite = rmain.append(
    'call',
    { id: 'spS', name: 'sys_spawn', args: JSON.stringify({ at: 'shared', name: 'shared' }) },
    'berry',
  )
  rmain.append('ref', { name: 'shared', at: ssite.hash }, 'berry')
  rt.setRun('shared', ssite.hash)
  new Branch(rt, ssite.hash, 'shared')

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
    ['deg-proc', 'done-proc', 'killed-proc', 'redo-proc', 'shared'],
    'registered runs re-open at start — spawned and degraded leashes alike',
  )
  await rm.settled()

  // The shared name survived the restart: the code was found through the
  // ref laid BEFORE the birth — never today's binding, which the birth
  // ref itself points back at the site.
  const sdel = reborn.blocks.find((b) => b.type === 'user' && b.by === 'shared')!
  assert.ok(sdel, 'the shared-name run resumed and delivered')
  assert.equal(sdel.payload.head, '[process shared done]', 'no "text is gone" grave — the script was healthy')
  assert.match(
    String(reborn.get(sdel.parents[1]!)!.payload),
    /shared-ok/,
    'resume re-ran the CODE the site was born to — the biography never shadowed it',
  )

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
    !reborn.heads.has('redo-proc') &&
      !reborn.heads.has('done-proc') &&
      !reborn.heads.has('deg-proc') &&
      !reborn.heads.has('killed-proc'),
    'delivered runs hold no heads',
  )
  // The killed run's re-delivery wears its TRUE ending — the certificate
  // spoke, one composer spelled it, "done" never lied about a kill.
  const kdel = reborn.blocks.find((b) => b.type === 'user' && b.by === 'killed-proc')!
  assert.equal(
    kdel.payload,
    '[process killed-proc ended] ended by sys_kill',
    'a killed run re-delivers as ended — the certificate outlives the crash',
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
  assert.equal(zdel.payload.head, chunkHead('catd'), 'the answer to a write delivers — the daemon is mid-conversation')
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


rmSync(dir, { recursive: true, force: true })
