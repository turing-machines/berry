/**
 * The peripheral computer (shell.ts): the clock device, argv dialects,
 * the flags tail, UTF-8 across chunks, the script file name, the daemon
 * pipe.
 * Carved from the one smoke monolith along its organ joints; run by
 * tests/run.ts, standalone with `node tests/peripheral.ts`.
 */
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { FsBlobStore } from '../adapters/blobs.ts'
import { clockDevice } from '../adapters/clock.ts'
import { DeviceBus } from '../adapters/devices.ts'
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
import { Line, Tape } from '../core/tape.ts'
import { call, exec, script, until } from './lib.ts'

const dir = mkdtempSync(join(tmpdir(), 'berry-peripheral-'))
const work = join(dir, '.berry', 'work')
mkdirSync(work, { recursive: true })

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
    String([...kt.trajectory(kt.heads.get('berry'))].find((b) => b.type === 'assistant')!.payload),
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
  const dmain = new Line(dt, undefined, 'berry')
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
  new Line(dt, asite.hash, 'overdue').append('user', JSON.stringify({ at: overdue }), 'berry')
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

// ── a flags-tail string splits shell-style; the ask stays one positional ────

// The tg-bridge tape: args "--offset-file ./tg.offset --poll-timeout 25"
// arrived as ONE positional, argparse died at birth, and the model grew a
// preprocess_argv() workaround inside its own tool whose "=" split glued
// three flags into one value — so the offset file it then polled for
// never existed. No ask starts with a dash: a dash-opening string is a
// command tail and reads as one.
{
  const fp = new ShellPeripheral(join(dir, '.berry'))
  const show = '#!/bin/sh\necho "1=$1 2=$2 3=$3"'
  assert.equal(
    (await exec(fp, 'flagtail', show, '--a 1 "x y"')).trim(),
    '1=--a 2=1 3=x y',
    'a string opening with "-" is a flags tail — shell-split into argv, quotes grouping',
  )
  assert.equal(
    (await exec(fp, 'oneword', show, 'hello world')).trim(),
    '1=hello world 2= 3=',
    'a string NOT opening with "-" stays the ask itself — one positional',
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

  // Each vector speaks its own dialect — the tg_send tape: a JSON key
  // "chat_id" met a script declaring "--chat-id" (the spelling argparse
  // authors write), two identical usage-faults, and the tool grew an
  // accept-both workaround for the machine's own projection. The flag
  // hyphenates; the environment keeps the identifier spelling.
  const hy = await exec(
    p,
    'hyphen-tool',
    '#!/usr/bin/env python3\nimport argparse\nq = argparse.ArgumentParser()\nq.add_argument("--chat-id")\nq.add_argument("--reply-to")\na = q.parse_args()\nprint(f"{a.chat_id}/{a.reply_to}")\n',
    { chat_id: 42, reply_to: 7 },
  )
  assert.equal(hy.trim(), '42/7', 'a JSON key speaks GNU in argv — chat_id arrives as --chat-id')
  const dial = await exec(p, 'dialect-tool', '#!/bin/sh\necho "$1 $CHAT_ID"', { chat_id: 'x' })
  assert.equal(dial.trim(), '--chat-id x', 'the flag hyphenates; the environment keeps the identifier')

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

// ── the environment is constructed, never inherited — the grant law at exec ─

// A run holds exactly what was handed: the host shell's exported world
// once rode `{ ...process.env }` into every run wholesale — state nobody
// granted, leaving through channels redaction never sees (redaction
// guards the tape; an exfiltration happens in the world). Past the
// interpreter's basis, a run's environment is exactly redaction's
// domain: a host variable wearing the credential convention rides (the
// mask must stay a working address) AND redacts; what would not redact
// does not ride, and stops at the port.
{
  process.env.CANARY_FROM_HOST = 'leaked-by-inheritance'
  process.env.CANARY_HOST_TOKEN = 'a-host-held-credential'
  try {
    const p = new ShellPeripheral(join(dir, 'peri'), () => ({ DECLARED: 'a-declared-value' }))
    const out = await exec(
      p,
      'env-law',
      '#!/bin/sh\necho "canary:${CANARY_FROM_HOST:-absent} cred:${CANARY_HOST_TOKEN:-absent} declared:$DECLARED home:${BERRY_HOME:+set} path:${PATH:+set}"',
      {},
    )
    assert.equal(
      out.trim(),
      'canary:absent cred:a-host-held-credential declared:a-declared-value home:set path:set',
      'a host export never enters a run; the credential convention, the declared, and the basis stand',
    )
  } finally {
    delete process.env.CANARY_FROM_HOST
    delete process.env.CANARY_HOST_TOKEN
  }
}

// ── the write-scope: past the workshop, the filesystem is read-only ─────────

// The grant law's projection onto the OS boundary: the machine's own
// substance is protected by not being handed — a run writes its
// workshop, never the tape (the one-writer law made mechanical) — and
// the wall names itself in `how`, quoted at every died fault. On a host
// without bubblewrap the run stays bare and `how` claims nothing: the
// scope is never asserted where it does not stand.
{
  const sdir = join(dir, 'scope')
  const p = new ShellPeripheral(sdir)
  const armed = spawnSync('bwrap', ['--version'], { stdio: 'ignore' }).status === 0
  let how = ''
  await new Promise<void>((resolve) => {
    how = p.open('scope-how', '#!/bin/sh\ntrue', {}, { chunk: () => {}, exit: () => resolve() }).how ?? ''
  })
  if (armed) {
    assert.match(how, /writable: \$BERRY_HOME\/work \(the cwd\) and \/tmp/, 'the wall names itself in how')
    // The contract names the script's OWN directory as read-only —
    // "write beside my own file" is the deepest script-writer prior, and
    // a wall listing only the writable places lets it die as an
    // unexplained EROFS (the state-file tape: three bridge revisions, a
    // Read-only crash on Path(__file__).parent, and a confabulated bwrap
    // theory while bash proved the workshop writable one block later).
    assert.match(
      how,
      /the script's own directory INCLUDED: state lands under the cwd or \/tmp, never beside the script/,
      'the wall names the beside-the-script prior before it dies',
    )
    assert.equal(
      (await exec(p, 'scope-in', '#!/bin/sh\necho ok > allowed.txt && cat allowed.txt', {})).trim(),
      'ok',
      'the workshop stays writable',
    )
    await assert.rejects(
      exec(p, 'scope-out', '#!/bin/sh\necho x >> "$BERRY_HOME/tape.jsonl"', {}),
      /Read-only file system/i,
      'a run cannot write the tape — the one-writer law is mechanical',
    )
    // And the pipe proves the stated wall exactly: beside the script
    // dies, under the cwd lives.
    await assert.rejects(
      exec(p, 'scope-beside', '#!/bin/sh\ncd "$(dirname "$0")" && echo x > beside.txt', {}),
      /Read-only file system/i,
      'a write beside the script dies — the prior the contract now names',
    )
    assert.ok(!existsSync(join(sdir, 'tape.jsonl')), 'the substance stayed untouched')
  } else {
    assert.ok(!how.includes('writable:'), 'no bubblewrap — the scope is never claimed')
  }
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
      'shape it',
      [
        { text: '', calls: [call('pd8', 'sys_out', { text: 'first line\n\nthird line', to: 'listener' })] },
        { text: 'shaped', calls: [] },
      ],
    ],
    [
      'twin it',
      [
        { text: '', calls: [call('pd9', 'sys_spawn', { at: 'text/hush', name: 'listener' })] },
        { text: 'twinned', calls: [] },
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

  // The birth ack states the pipe: the line, the stdin, the exit — and a
  // GLIMPSE of the very text it runs, so a spawn resolving the wrong
  // block is visible at the act, not at the first garbled answer.
  const pd2 = ptape.blocks.find((b) => b.type === 'result' && b.payload?.id === 'pd2')!
  assert.match(
    String(pd2.payload.output),
    /spawned "listener" from assistant by berry: "#!\/bin\/sh[^]*— a process on the peripheral, on its own line/,
  )
  assert.match(String(pd2.payload.output), /writes into its stdin/)
  // The OS identity rides the birth ack: the peripheral runs the script
  // under the RUN's name, and a ps by the source filename meets nothing
  // — a model once read that empty answer as death and launched a rogue
  // second poller against its own live daemon (the 409 tape).
  assert.match(
    String(pd2.payload.output),
    /OS pid \d+ — its argv wears the name "listener", never the source file's; sys_kill\("listener"\) is its lawful end/,
    'the birth ack states the OS identity — the false-grave class is dead at the act',
  )
  // The OPENING rides the birth ack, in the peripheral's own words (the
  // one spelling the died fault also quotes): "no args arrived" is read
  // at the spawn, never first learned from the corpse (the argless-spawn
  // tape: three identical spawns, each omitting args, each learning it
  // only from exit 2).
  assert.match(
    String(pd2.payload.output),
    /no args arrived — argv past the script is empty/,
    'the birth ack states the opening the process will see',
  )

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
    () => ptape.blocks.some((b) => b.type === 'user' && b.by === 'listener' && b.payload?.head === chunkHead('listener')),
    "the daemon's answer delivers",
  )
  const ldel = ptape.blocks.find((b) => b.type === 'user' && b.by === 'listener')!
  assert.equal(ldel.parents.length, 2, 'the answer delivers as a quoting merge')
  assert.match(String(ptape.get(ldel.parents[1]!)!.payload), /heard:ping-1/, 'the words live once, on the daemon line')
  assert.ok(
    [...ptape.trajectory(ptape.heads.get('listener')!)].some(
      (b) => b.type === 'assistant' && b.by === 'listener' && /heard:ping-1/.test(String(b.payload)),
    ),
    "the settled chunk is the daemon's own block on its own line",
  )
  assert.ok(ptape.heads.has('listener') && ptape.runs.has('listener'), 'an answer ends no life — the daemon waits on')

  // The shape of the write: a multi-line text into a process line acks
  // the LINE COUNT — to a line-reading process it is several inputs, and
  // "N bytes said" hid that a two-paragraph message arrived as two
  // commands, the second silently eaten by the process's own protocol
  // (the split-paragraph tape: half a reply never reached the bridged
  // user, and nobody said so).
  pm.root.append('user', 'shape it', 'user')
  await pm.turn()
  const pd8 = ptape.blocks.find((b) => b.type === 'result' && b.payload?.id === 'pd8')!
  assert.match(
    String(pd8.payload.output),
    /in 3 lines said → line "listener" — a process reads its stdin line by line/,
    'the ack states the shape the pipe will carry, not only the count',
  )
  // And the pipe proves the shape: the process answered LINE BY LINE.
  await until(
    () =>
      [...ptape.trajectory(ptape.heads.get('listener')!)].some(
        (b) => b.type === 'assistant' && /heard:third line/.test(String(b.payload)),
      ),
    'the multi-line write reached the daemon as separate lines',
  )

  // A qualified birth name states its cause — the living holder: silently
  // renamed, the spawner believes the old line dead and stacks a second
  // run against the first's port and state (the twin-bridge tape: a
  // mis-parsing bridge stayed alive holding its port, the fresh spawn
  // qualified without a word, died on "Address already in use", and the
  // model explained the corpse with PID-namespace fiction).
  pm.root.append('user', 'twin it', 'user')
  await pm.turn()
  const pd9 = ptape.blocks.find((b) => b.type === 'result' && b.payload?.id === 'pd9')!
  assert.match(
    String(pd9.payload.output),
    /^spawned "listener@/,
    'the living name is untouchable — the fresh run wears the qualified name',
  )
  assert.match(
    String(pd9.payload.output),
    /"listener" is a LIVING line[^]*sys_kill\("listener"\) ends the live holder/,
    'the qualification states its cause and the mending act',
  )
  assert.ok(ptape.heads.has('listener') && ptape.runs.has('listener'), 'the live holder is untouched by the twin')

  // The kill: sys_read states the process law, sys_kill is the lawful end.
  pm.root.append('user', 'wrap up', 'user')
  await pm.turn()
  const pd6 = ptape.blocks.find((b) => b.type === 'result' && b.payload?.id === 'pd6')!
  assert.match(String(pd6.payload.output), /a process runs on it/)
  assert.match(String(pd6.payload.output), /sys_out\(at, to: "listener"\) writes into its stdin/)
  assert.match(
    String(pd6.payload.output),
    /OS pid \d+; its argv wears the line's name "listener", never the source file's/,
    'the liveness read states the OS identity too — every look tells the same truth',
  )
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
    /heard:third line/,
    'the closing ref re-binds the name to the finished work',
  )
  assert.equal(ptape.runs.size, 0, 'the leash clears with the delivery')
  await pm.settled() // quiescence is reachable again once the daemon is gone
  assert.equal(pm.procs.length, 0, 'nothing runs')
}

// ── a run dies with its machine — the register is the only survivor ─────────

// The hostage tapes, twice in one morning: a wiped tape's bridge
// outlived its machine (detached, no death tie), held the bot's one
// getUpdates slot, and the fresh session's bridge died on 409 three
// times while the model hunted webhooks and CLOSE-WAIT ghosts. The law:
// a run's OS life is confined to its machine's — resume() RE-OPENS from
// the register, it never re-attaches — so the scoped spawn ties the
// sandbox to its parent (--die-with-parent) and even a SIGKILL'd
// machine takes its runs with it. Scoped weather only: the bare host
// states its degradation elsewhere.
{
  const scoped = spawnSync('bwrap', ['--version'], { stdio: 'ignore' }).status === 0
  if (scoped) {
    const childSrc = `import { ShellPeripheral } from ${JSON.stringify(
      new URL('../adapters/shell.ts', import.meta.url).href,
    )}
const p = new ShellPeripheral(process.argv[2])
const pipe = p.open('orphan-probe', '#!/bin/sh\\nsleep 300', {}, { chunk: () => {}, exit: () => {} })
console.log(JSON.stringify({ pid: pipe.pid }))
setInterval(() => {}, 1000)
`
    const childFile = join(dir, 'orphan-child.mjs')
    writeFileSync(childFile, childSrc)
    const machine = spawn(process.execPath, [childFile, join(dir, 'orphan-home')], {
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    let out = ''
    machine.stdout!.on('data', (d) => (out += d))
    await until(() => out.includes('"pid"'), 'the child machine reports its run', 15_000)
    const pid = JSON.parse(out.trim().split('\n')[0]!).pid as number
    assert.ok(pid > 0, 'the run has an OS pid')
    machine.kill('SIGKILL')
    await until(
      () => {
        try {
          process.kill(pid, 0)
          return false
        } catch {
          return true
        }
      },
      'the run dies with its machine — no orphan survives a SIGKILL',
      10_000,
    )
  }
}

rmSync(dir, { recursive: true, force: true })
