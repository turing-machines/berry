/**
 * The pipe-line (runs.ts): the corpse speaks, the exit is the completion
 * signal, per-frame delivery, chunk coalescing, wire weather, the sync
 * budget degrade, the flood budget, the operator cancel of a callee.
 * Carved from the one smoke monolith along its organ joints; run by
 * tests/run.ts, standalone with `node tests/runs.ts`.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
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
import type { Model, Context, StepOutput } from '../core/ports.ts'
import { chunkHead } from '../core/aci/protocol.ts'
import { Tape } from '../core/tape.ts'
import { answered, call, script, seedText, until } from './lib.ts'

const dir = mkdtempSync(join(tmpdir(), 'berry-runs-'))
const work = join(dir, '.berry', 'work')
mkdirSync(work, { recursive: true })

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
        (b) => b.type === 'user' && b.by === 'day-run' && (b.payload as { head?: unknown })?.head === chunkHead('day-run'),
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
        (b) => b.type === 'user' && b.by === 'pump-stream' && (b.payload as { head?: unknown })?.head === chunkHead('pump-stream'),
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

// ── a stamped repeat thins its wakes; every chunk still lands ───────────────

// The 409-conflict tape: a bridge stamped wall-clock time onto one
// repeating "poll err: HTTP Error 409: Conflict" — every eight seconds
// for eight minutes — and exact equality read every stamp as news: each
// "distinct" frame woke the deliver target, the target's replies woke
// the spawner, and half a session's tape restated one fact. A streak of
// chunks equal modulo digit runs earns thinning attention — the first
// eight deliver whole (a bridge's "[tg] chat=<id>: <digits>" template
// gist-matches across REAL user messages; a short run of look-alikes
// is mail, never noise), then the powers of two, the frame-delivery
// twin of the re-wake backoff — while EVERY chunk still lands: a
// digit-varying repeat is not provably empty, so the record stays
// whole and only the wakes thin.
{
  const sfile = join(dir, 'stamped.jsonl')
  const stape = new Tape(
    new JsonlStore(sfile),
    sha256,
    new FsRegisterStore(sfile + '.regs'),
    new FsBlobStore(sfile + '.blobs'),
  )
  const STAMPED = [1, 9, 17, 25, 33, 41, 49, 57, 65, 73, 81]
    .map((s) => `echo "[00:00:${String(s).padStart(2, '0')}] poll err: HTTP Error 409: Conflict"; sleep 0.8`)
    .concat(['111', '222', '333', '444'].map((n) => `echo ${n}; sleep 0.8`))
    .join('\n')
  const ssteps = script([
    {
      // Gaps must outlast the pipe's settle window (SETTLE_MS) or the
      // whole script arrives as one chunk and nothing repeats.
      text: `#!/bin/sh\n${STAMPED}\n`,
      calls: [call('st1', 'sys_ref', { name: 'text/stamped' })],
    },
    { text: '', calls: [call('st2', 'sys_spawn', { at: 'text/stamped', name: 'stampproc', deliver: 'here' })] },
    { text: 'stamped', calls: [] },
  ])
  const smachine = new Machine({
    tape: stape,
    model: {
      id: 'scripted',
      async complete(): Promise<StepOutput> {
        try {
          return ssteps()
        } catch {
          return { text: 'noted', calls: [] }
        }
      },
    },
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  smachine.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  for (const t of ['sys_spawn', 'sys_ref'])
    smachine.root.append('set', { key: `tools/${t}`, value: { description: t } }, 'core')
  smachine.root.append('user', 'spin stamped', 'user')
  await smachine.wake()
  await until(() => !stape.runs.has('stampproc'), 'the stamped process exits', 15_000)
  await smachine.settled()
  const landed = stape.blocks
    .filter((b) => b.by === 'stampproc' && b.type === 'assistant')
    .map((b) => String(b.payload).trim())
  assert.equal(landed.length, 15, 'every stamped repeat still lands — the record is whole, nothing coalesced away')
  assert.ok(
    landed.every((t) => /poll err/.test(t) || /^\d+$/.test(t)),
    'the landed chunks are the frames themselves, never a count statement',
  )
  // Stamped streaks 0..10: 0..7 all deliver (the humane window), 8 is a
  // power of two, 9 and 10 thin — nine wakes of eleven; the pure-number
  // chunks carry no letter, so no streak grows: each is data and each
  // wakes — thirteen envelopes in all, never one per stamp. Two due
  // frames landing inside one grace window share an envelope under
  // load, so the floor allows one merge; the old always-thin law's nine
  // stays red either way.
  const wakes = stape.blocks.filter(
    (b) =>
      b.type === 'user' &&
      b.by === 'stampproc' &&
      (b.payload as { head?: unknown })?.head === chunkHead('stampproc'),
  )
  assert.ok(
    wakes.length >= 12 && wakes.length <= 13,
    `a stamped streak delivers whole for eight, then at the powers of two; a pure-number stream never thins (${wakes.length} envelopes)`,
  )
}

// ── a look at a silent line SAYS it is silent ───────────────────────────────

// The compacted-ready tape: a bridge's startup blocked thirty seconds in
// a drain long-poll, the model sys_read the line, met a window with no
// output — and filled the silence with "the ready line was delivered
// and compacted away", then reported a send an unread error had
// refused. The silence is stated where the model looks: a live process
// line that has said nothing wears it in the status; a line that has
// spoken does not.
{
  const hfile = join(dir, 'hush.jsonl')
  const htape = new Tape(
    new JsonlStore(hfile),
    sha256,
    new FsRegisterStore(hfile + '.regs'),
    new FsBlobStore(hfile + '.blobs'),
  )
  const hsteps = script([
    { text: '#!/bin/sh\nsleep 30', calls: [call('hu1', 'sys_ref', { name: 'text/hush' })] },
    { text: '#!/bin/sh\necho hello-once\nsleep 30', calls: [call('hu2', 'sys_ref', { name: 'text/chatty' })] },
    { text: '#!/bin/sh\nsleep 1', calls: [call('hu3', 'sys_ref', { name: 'text/nap' })] },
    { text: '', calls: [call('hu4', 'sys_set', { key: 'tools/nap', value: { description: 'nap' }, at: 'text/nap' })] },
    {
      text: '',
      calls: [
        call('hu5', 'sys_spawn', { at: 'text/hush', name: 'hushproc' }),
        call('hu6', 'sys_read', { at: 'hushproc' }),
        call('hu7', 'sys_spawn', { at: 'text/chatty', name: 'chattyproc' }),
      ],
    },
    // The nap outlasts the settle window: chatty's first words land meanwhile.
    { text: '', calls: [call('hu8', 'nap', {})] },
    { text: '', calls: [call('hu9', 'sys_read', { at: 'chattyproc' })] },
    { text: '', calls: [call('hu10', 'sys_kill', { name: 'hushproc' }), call('hu11', 'sys_kill', { name: 'chattyproc' })] },
    { text: 'silence stated', calls: [] },
  ])
  const hmachine = new Machine({
    tape: htape,
    model: {
      id: 'scripted',
      async complete(): Promise<StepOutput> {
        try {
          return hsteps()
        } catch {
          return { text: 'noted', calls: [] }
        }
      },
    },
    peripheral: new ShellPeripheral(join(dir, '.berry')),
    redact,
    defer: nodeDefer,
  })
  hmachine.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  for (const t of ['sys_spawn', 'sys_ref', 'sys_read', 'sys_set', 'sys_kill'])
    hmachine.root.append('set', { key: `tools/${t}`, value: { description: t } }, 'core')
  hmachine.root.append('user', 'state the silence', 'user')
  await hmachine.wake()
  await until(
    () => !htape.runs.has('hushproc') && !htape.runs.has('chattyproc'),
    'both probes end by the act',
    20_000,
  )
  await hmachine.settled()
  const hres = (id: string) =>
    htape.blocks.find((b) => b.type === 'result' && (b.payload as any)?.id === id)! as any
  assert.match(
    String(hres('hu6').payload.output),
    /it has SAID NOTHING yet — not one chunk has settled from it/,
    'a silent process line states its silence at the look',
  )
  assert.doesNotMatch(
    String(hres('hu9').payload.output),
    /SAID NOTHING/,
    'a line that has spoken never wears the silence clause',
  )
  assert.match(
    String(hres('hu9').payload.output),
    /hello-once/,
    'the spoken words stand in the window the look returns',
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
    [...ftape.trajectory(ftape.names.get('flooder')!)].some(
      (b) => b.type === 'result' && b.by === 'flooder' && b.payload?.fault === true,
    ),
    'the fault lands on the line — the record of how it died',
  )
  assert.ok(!ftape.heads.has('flooder'), 'the kill closes the line')
  assert.equal(ftape.runs.size, 0, 'and clears the leash')
  await fm.settled()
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
  om.abort()
  await orun
  const ocr = ot.blocks.find((b) => b.type === 'result' && b.payload?.id === 'oc1')!
  assert.equal(ocr.payload.fault, true, 'the cancelled call is a fault, on the record')
  assert.match(String(ocr.payload.output), /cancelled by the operator/, "the kill names the operator's hand")
  assert.equal(om.procs.length, 0, 'no orphan process survives the cancel')
  assert.equal(ot.runs.size, 0, 'and nothing leashed — the anonymous callee dies with its turn')
}


rmSync(dir, { recursive: true, force: true })
