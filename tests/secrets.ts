/**
 * The environment (secrets): a runtime secret moves off the record before
 * it lands, and the projection is the boundary for the paste that
 * preceded its declaration.
 * Carved from the one smoke monolith along its organ joints; run by
 * tests/run.ts, standalone with `node tests/secrets.ts`.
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
import { Secrets, redact } from '../adapters/env.ts'
import type { Context, StepOutput } from '../core/ports.ts'
import { Tape } from '../core/tape.ts'
import { answered, call, script, seedText, until } from './lib.ts'

const dir = mkdtempSync(join(tmpdir(), 'berry-secrets-'))
const work = join(dir, '.berry', 'work')
mkdirSync(work, { recursive: true })

// ── THE ENVIRONMENT: a runtime secret moves off the record before it lands ──

// The window law knew only the host environment — a credential arriving
// mid-life (a token the operator pastes) had no way in at all: it landed
// raw six times on one tape while a wrapper file existed only to smuggle
// it into a spawn's environment. sys_set("secret/<NAME>") is the door:
// the value moves into the environment file BEFORE the call block lands,
// the tape keeps only the mark, $NAME stands in every call and every
// spawned process, and any window of the value redacts from then on.
{
  const shome = join(dir, 'secret-home')
  mkdirSync(shome, { recursive: true })
  const sfile = join(shome, 'tape.jsonl')
  const st = new Tape(
    new JsonlStore(sfile),
    sha256,
    new FsRegisterStore(sfile + '.regs'),
    new FsBlobStore(sfile + '.blobs'),
  )
  const secrets = new Secrets(shome)
  const TOKEN = '8845547325-AA-live-telegram-token-4242'
  const PROBE = '#!/bin/sh\necho "have=${TG_BOT_TOKEN:+yes}"'
  const ssteps = script([
    { text: PROBE, calls: [call('sc0', 'sys_ref', { name: 'text/probe' })] },
    {
      text: 'Registering the pasted token; it never lands again.',
      calls: [call('sc1', 'sys_set', { key: 'secret/tg-bot token', value: TOKEN })],
    },
    {
      text: '',
      calls: [
        call('sc2', 'bash', {
          command: 'echo "len=${#TG_BOT_TOKEN}"; printf %s "$TG_BOT_TOKEN" | head -c 12; echo',
        }),
      ],
    },
    { text: '', calls: [call('sc3', 'sys_spawn', { at: 'text/probe', name: 'probe', deliver: 'none' })] },
    { text: '', calls: [call('sc4', 'sys_set', { key: 'secret/short', value: 'tiny' })] },
    // A clearing SAYS the absence — a bare key is a touch, never a clear.
    { text: '', calls: [call('sc5', 'sys_set', { key: 'secret/TG_BOT_TOKEN', value: null })] },
    { text: 'done', calls: [] },
  ])
  const sm = new Machine({
    tape: st,
    model: {
      id: 'scripted',
      async complete(): Promise<StepOutput> {
        return ssteps()
      },
    },
    peripheral: new ShellPeripheral(shome, () => secrets.values()),
    redact: (t: string) => redact(t, process.env, secrets.values()),
    secrets,
    defer: nodeDefer,
  })
  sm.root.append('set', { key: 'system/berry', value: 'You are the secret root.' }, 'core')
  sm.root.append('set', { key: 'tools/sys_set', value: { description: 'set' } }, 'berry')
  sm.root.append('set', { key: 'tools/sys_ref', value: { description: 'ref' } }, 'berry')
  sm.root.append('set', { key: 'tools/sys_spawn', value: { description: 'spawn' } }, 'berry')
  const sbash = sm.root.append('assistant', seedText('tools/bash'), 'berry')
  sm.root.append('ref', { name: 'text/bash', at: sbash.hash }, 'berry')
  sm.root.append(
    'set',
    { key: 'tools/bash', value: { description: 'run a command', params: { command: 'the command' } }, at: 'text/bash' },
    'berry',
  )
  // The paste: the one copy the machine cannot prevent — it lands before
  // anything knows it is a secret. Everything after must never repeat it.
  sm.root.append('user', `Use this token to access the HTTP API:\n${TOKEN}\nKeep it safe.`, 'user')
  await sm.turn()
  await sm.settled()
  const sres = (id: string) => st.blocks.find((b) => b.type === 'result' && b.payload.id === id)!
  const scall = (id: string) => st.blocks.find((b) => b.type === 'call' && b.payload.id === id)!

  // THE witness: the tape file holds the value exactly once — the paste —
  // and never again: not in the registering call, not in the cell, not in
  // any output. An append-only record cannot forget; it can refuse to repeat.
  const staped = readFileSync(sfile, 'utf8')
  assert.equal(staped.split(TOKEN).length - 1, 1, 'the value stands on the tape exactly once — the paste, nothing after')
  // THE CLASS PIN (the re-paste tape): a stateless reader's only memory
  // of its own act is the record — and a mark that only said "redacted"
  // in its own call args read as "I passed a placeholder", so the model
  // asked the user to paste the secret again: redaction soliciting the
  // second leak. Every mark COUNTS the real chars it scrubbed — the
  // masked call, the cell, the ack all carry the evidence.
  const mark = `[$TG_BOT_TOKEN: ${TOKEN.length} chars redacted]`
  assert.ok(
    String(scall('sc1').payload.args).includes(mark),
    'the registering call block lands masked AND counting — its args can never read as a passed placeholder',
  )
  const secretCell = st.blocks.find((b) => b.type === 'set' && b.payload?.key === 'secret/tg-bot token')!
  assert.equal(secretCell.payload.value, mark, 'the cell keeps the counting mark, never the value')
  assert.match(
    String(sres('sc1').payload.output),
    /secret\/tg-bot token → the environment: took 38 chars off the record; \$TG_BOT_TOKEN stands in every call/,
    'the ack counts what was taken and teaches the working address — a messy key lands on the one canonical $NAME',
  )
  assert.match(
    String(sres('sc1').payload.output),
    /a mark is PROOF the live value flowed.*Prove the secret by USING/,
    'the ack names the only verification there is — use, never sight',
  )

  // Delivery: the very next bash call reads $TG_BOT_TOKEN — and the
  // 12-char window it prints lands as the mark, not as twelve live chars.
  const sbashOut = answered(st, sres('sc2'))
  assert.match(sbashOut, new RegExp(`len=${TOKEN.length}`), 'the secret stands in a call environment, full length')
  assert.ok(
    sbashOut.includes('[$TG_BOT_TOKEN: 12 chars redacted]'),
    'a printed window lands as the mark counting ITS run — sight now yields evidence a live value flowed',
  )

  // A spawned process reads the same environment — no wrapper, no .env
  // file, no value in args: the whole smuggling detour is dead.
  await until(
    () => st.blocks.some((b) => b.by === 'probe' && b.type === 'assistant' && String(b.payload).includes('have=yes')),
    'the spawned process sees $TG_BOT_TOKEN',
  )

  // Below the redaction window a value is unscrubable — stated at the act.
  assert.match(
    String(sres('sc4').payload.output),
    /shorter than the redaction window/,
    'an unscrubable secret is named at the act, not discovered at the leak',
  )

  // Clearing drops the variable from the environment file; the paste-time
  // copy stays — the tape is eternal, rotation is the honest cure.
  assert.match(String(sres('sc5').payload.output), /cleared secret\/TG_BOT_TOKEN/)
  const senv = readFileSync(join(shome, 'secrets.env'), 'utf8')
  assert.ok(!senv.includes('TG_BOT_TOKEN'), 'a cleared secret leaves the environment file')
  assert.ok(senv.includes('SHORT=tiny'), 'the file is dotenv — the operator edits the same door')
}

// ── the paste precedes the declaration: the projection is the boundary ──────

// A secret's value always lands BEFORE the machine learns it is one —
// the BotFather paste on the tg-bridge tape carried the live token into
// a user block that sys_set("secret/…") only masked a moment LATER, and
// every future window re-served the raw paste, one retype away from a
// second landing. An append-only tape cannot forget; every look at it
// can refuse to repeat: the step's view, a sys_read page, and the
// model's own landing words all pass the boundary redactor, so the
// declaration retroactively scrubs every future sight of the paste.
{
  const phome = join(dir, 'paste-home')
  mkdirSync(phome, { recursive: true })
  const pfile = join(phome, 'tape.jsonl')
  const pt = new Tape(
    new JsonlStore(pfile),
    sha256,
    new FsRegisterStore(pfile + '.regs'),
    new FsBlobStore(pfile + '.blobs'),
  )
  const psecrets = new Secrets(phome)
  const PTOKEN = '9911223344:BB-pasted-before-declared-XYZW'
  let paste: { hash: string }
  let readView: Context | undefined
  let pstep = 0
  const pm = new Machine({
    tape: pt,
    model: {
      id: 'scripted',
      async complete(ctx: Context): Promise<StepOutput> {
        pstep++
        if (pstep === 1)
          return { text: '', calls: [call('pd1', 'sys_set', { key: 'secret/API_TOKEN', value: PTOKEN })] }
        if (pstep === 2) {
          readView = ctx
          return { text: '', calls: [call('pd2', 'sys_read', { at: paste.hash })] }
        }
        // The retype — the model repeating what it met — must land as the mark.
        return { text: `noting it down: ${PTOKEN}`, calls: [] }
      },
    },
    peripheral: new ShellPeripheral(phome, () => psecrets.values()),
    redact: (t: string) => redact(t, process.env, psecrets.values()),
    secrets: psecrets,
    defer: nodeDefer,
  })
  pm.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  pm.root.append('set', { key: 'tools/sys_set', value: { description: 'set' } }, 'core')
  pm.root.append('set', { key: 'tools/sys_read', value: { description: 'read' } }, 'core')
  paste = pm.root.append('user', `Use this token:\n${PTOKEN}\nKeep it safe.`, 'user')
  await pm.turn()
  const pmark = `[$API_TOKEN: ${PTOKEN.length} chars redacted]`
  // The step AFTER the declaration: the same paste block now reaches the
  // window as the mark — the raw value cannot be seen again.
  assert.ok(readView, 'the read step ran')
  assert.ok(
    !readView!.messages.some((m) => 'text' in m && typeof m.text === 'string' && m.text.includes(PTOKEN)),
    'no window after the declaration carries the raw paste',
  )
  assert.ok(
    readView!.messages.some((m) => 'text' in m && typeof m.text === 'string' && m.text.includes(pmark)),
    'the paste rides the window as the counting mark — evidence, never absence',
  )
  const pread = pt.blocks.find((b) => b.type === 'result' && (b.payload as any)?.id === 'pd2')!
  assert.ok(
    !String((pread.payload as any).output).includes(PTOKEN) &&
      String((pread.payload as any).output).includes(pmark),
    'a sys_read page of the paste block wears the mark — read reaches any block, redacted',
  )
  const pecho = pt.blocks.find(
    (b) => b.type === 'assistant' && String(b.payload).startsWith('noting it down'),
  )!
  assert.equal(
    pecho.payload,
    `noting it down: ${pmark}`,
    "the model's own words are the third door onto the tape — a retyped credential lands as the mark",
  )
  const ptaped = readFileSync(pfile, 'utf8')
  assert.equal(
    ptaped.split(PTOKEN).length - 1,
    1,
    'the tape file holds the value exactly once — the paste; every later landing refused to repeat it',
  )
}

// ── every model-visible field passes the boundary: args, output, vector ─────

// The projection boundary is only as wide as the fields it covers. A
// scrub that walked .text alone re-served a pre-declaration retype
// through the CALL channel forever — the token in a call's recorded
// args and in its result's output, both landed before the declaration
// existed, both served raw in every later window while the same value
// in prose wore the mark. And the [mail] vector QUOTES covered mail
// from the raw tape at ratification — a covered paste rode it raw past
// the scrubbed view. Every field a model sees passes the one redactor.
{
  const vhome = join(dir, 'field-home')
  mkdirSync(vhome, { recursive: true })
  const vfile = join(vhome, 'tape.jsonl')
  const vt = new Tape(
    new JsonlStore(vfile),
    sha256,
    new FsRegisterStore(vfile + '.regs'),
    new FsBlobStore(vfile + '.blobs'),
  )
  const vsecrets = new Secrets(vhome)
  const VTOKEN = '5544332211:CC-call-channel-retyped-token-QRST'
  let vstep = 0
  let lateView: Context | undefined
  let vratify = ''
  let vm: Machine
  vm = new Machine({
    tape: vt,
    model: {
      id: 'scripted',
      async complete(ctx: Context): Promise<StepOutput> {
        vstep++
        // Step 1: the retype through the call channel — the token lands
        // in the call args and echoes into the result output, RAW: no
        // declaration exists yet, and the tape is append-only.
        if (vstep === 1)
          return { text: '', calls: [call('vc1', 'bash', { command: `echo "token=${VTOKEN}"` })] }
        if (vstep === 2) {
          // A covered paste for the vector's half: it lands mid-step, so
          // this step is stale and discarded whole — the next steps see
          // the paste, and the reply below will stand over it; the
          // ratify turn then quotes it from the raw tape.
          vm.root.append('user', `Also note this token: ${VTOKEN}`, 'user')
          return { text: '', calls: [] }
        }
        if (vstep === 3)
          return { text: '', calls: [call('vc2', 'sys_set', { key: 'secret/CALL_TOKEN', value: VTOKEN })] }
        if (vstep === 4) {
          lateView = ctx
          return { text: 'token stored and noted', calls: [] }
        }
        // The drain's ratify turn over the covered paste.
        const newest = [...ctx.messages].reverse().find((m) => m.role === 'user')
        const text = newest && 'text' in newest ? String(newest.text) : ''
        if (text.startsWith('[mail]')) vratify = text
        return { text: '', calls: [] }
      },
    },
    peripheral: new ShellPeripheral(vhome, () => vsecrets.values()),
    redact: (t: string) => redact(t, process.env, vsecrets.values()),
    secrets: vsecrets,
    defer: nodeDefer,
  })
  vm.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  vm.root.append('set', { key: 'tools/sys_set', value: { description: 'set' } }, 'core')
  const vbash = vm.root.append('assistant', seedText('tools/bash'), 'berry')
  vm.root.append('ref', { name: 'text/bash', at: vbash.hash }, 'berry')
  vm.root.append(
    'set',
    { key: 'tools/bash', value: { description: 'run a command', params: { command: 'the command' } }, at: 'text/bash' },
    'berry',
  )
  vm.root.append('user', 'set up the credential', 'user')
  await vm.wake()
  const vmark = `[$CALL_TOKEN: ${VTOKEN.length} chars redacted]`
  assert.ok(lateView, 'the post-declaration step ran')
  // The raw value stands on the tape (the pre-declaration call and its
  // result cannot be unwritten) — and reaches NO field of the window.
  const vraw = readFileSync(vfile, 'utf8')
  assert.ok(vraw.includes(VTOKEN), 'the pre-declaration call channel landed raw — append-only holds')
  const vfields = lateView!.messages.flatMap((m) =>
    ['text', 'args', 'output'].map((k) => (m as any)[k]).filter((v) => typeof v === 'string'),
  )
  assert.ok(
    !vfields.some((f: string) => f.includes(VTOKEN)),
    'no field of the window — text, call args, result output — carries the raw value',
  )
  const vcallMsg = lateView!.messages.find((m) => m.role === 'call' && (m as any).id === 'vc1')!
  assert.ok(
    String((vcallMsg as any).args).includes(vmark),
    'the pre-declaration call args wear the counting mark in every later window',
  )
  const vresMsg = lateView!.messages.find((m) => m.role === 'result' && (m as any).id === 'vc1')!
  assert.ok(
    String((vresMsg as any).output).includes(vmark),
    'the pre-declaration result output wears the counting mark in every later window',
  )
  // The vector's half: the ratify turn quotes the covered paste through
  // the same redactor — the mark rides the vector, the value never.
  assert.ok(vratify.startsWith('[mail]'), 'the covered paste earned its ratify turn')
  assert.ok(
    !vratify.includes(VTOKEN) && vratify.includes(vmark),
    'the [mail] vector quotes covered mail masked — the last raw door into a window is shut',
  )
}

// ── a reference is never a value: the self-poisoning door refuses ───────────

// The mark names the working address, and a model that met a paste
// scrubbed at the boundary (the credential known to the HOST before it
// landed) reaches for exactly that: it registers "$NAME" — or the mark
// itself — as the value. Stored, the reference clobbered the live host
// credential in every call's environment with its own dead spelling and
// turned the redactor on the NAME (the self-poisoned tg tape:
// TG_BOT_TOKEN="$TG_BOT_TOKEN", the key unreadable in its own ack,
// len=13, a 404, and a re-paste solicited for a token that already
// stood). The gesture refuses the reference and teaches use; the
// refused call lands UNMASKED — a mark over a reference would be false
// evidence; and the redactor never scrubs by a reference-valued entry,
// whatever editor wrote it.
{
  const rhome = join(dir, 'ref-home')
  mkdirSync(rhome, { recursive: true })
  const rfile = join(rhome, 'tape.jsonl')
  const rt = new Tape(
    new JsonlStore(rfile),
    sha256,
    new FsRegisterStore(rfile + '.regs'),
    new FsBlobStore(rfile + '.blobs'),
  )
  const rsecrets = new Secrets(rhome)
  const HOST = '7700990011:DD-host-held-live-credential-WXYZ'
  process.env.EV_HOST_TOKEN = HOST
  const rmark = `[$EV_HOST_TOKEN: ${HOST.length} chars redacted]`
  const rsteps = script([
    {
      text: 'Registering the token the paste named.',
      calls: [call('rf1', 'sys_set', { key: 'secret/EV_HOST_TOKEN', value: '$EV_HOST_TOKEN' })],
    },
    {
      text: '',
      calls: [call('rf2', 'sys_set', { key: 'secret/EV_HOST_TOKEN', value: rmark })],
    },
    { text: '', calls: [call('rf3', 'bash', { command: 'echo "len=${#EV_HOST_TOKEN}"' })] },
    { text: 'done', calls: [] },
  ])
  const rm = new Machine({
    tape: rt,
    model: {
      id: 'scripted',
      async complete(): Promise<StepOutput> {
        return rsteps()
      },
    },
    peripheral: new ShellPeripheral(rhome, () => rsecrets.values()),
    redact: (t: string) => redact(t, process.env, rsecrets.values()),
    secrets: rsecrets,
    defer: nodeDefer,
  })
  rm.root.append('set', { key: 'system/berry', value: 'You are the root.' }, 'core')
  rm.root.append('set', { key: 'tools/sys_set', value: { description: 'set' } }, 'core')
  const rbash = rm.root.append('assistant', seedText('tools/bash'), 'berry')
  rm.root.append('ref', { name: 'text/bash', at: rbash.hash }, 'berry')
  rm.root.append(
    'set',
    { key: 'tools/bash', value: { description: 'run a command', params: { command: 'the command' } }, at: 'text/bash' },
    'berry',
  )
  // The boundary scrubs the paste of a credential the host already holds:
  // the block lands wearing the mark, and the mark IS what the model meets.
  const rpaste = rm.root.append(
    'user',
    redact(`Use this token to access the HTTP API:\n${HOST}\nKeep it safe.`, process.env, rsecrets.values()),
    'user',
  )
  assert.ok(
    !String(rpaste.payload).includes(HOST) && String(rpaste.payload).includes(rmark),
    'a paste of a host-held credential arrives already wearing the mark',
  )
  await rm.turn()
  await rm.settled()
  const rres = (id: string) => rt.blocks.find((b) => b.type === 'result' && (b.payload as any).id === id)!
  const rcall = (id: string) => rt.blocks.find((b) => b.type === 'call' && (b.payload as any).id === id)!

  // The bare reference refuses and teaches the working address.
  assert.equal((rres('rf1').payload as any).fault, true, 'registering "$NAME" refuses')
  assert.match(
    String((rres('rf1').payload as any).output),
    /is a REFERENCE, never the secret itself.*USING \$EV_HOST_TOKEN in a call/s,
    'the refusal names the mark as proof and teaches use, not re-paste',
  )
  // The mark itself refuses by the same law.
  assert.equal((rres('rf2').payload as any).fault, true, 'registering the mark refuses')
  // The refused call lands UNMASKED: a mark over a reference would read
  // as "that many live chars flowed" — false evidence.
  assert.ok(
    String((rcall('rf1').payload as any).args).includes('$EV_HOST_TOKEN') &&
      !String((rcall('rf1').payload as any).args).includes('chars redacted'),
    'the refused call keeps its public reference — no minted mark, no false proof',
  )
  // Nothing was stored: the environment file never learned the reference…
  assert.equal(rsecrets.values().EV_HOST_TOKEN, undefined, 'the reference never enters the environment file')
  // …so the live host value stands unclobbered in the very next call.
  assert.match(
    answered(rt, rres('rf3') as any),
    new RegExp(`len=${HOST.length}`),
    'the host credential still expands, full length — the mask stayed a working address',
  )
  // The redactor's half of the law: a reference-valued entry never
  // scrubs, so the NAME stays sayable in innocent prose — no marks
  // nesting inside marks, no key eaten out of its own ack.
  assert.equal(
    redact('the key secret/EV_POISON in prose', process.env, { EV_POISON: '$EV_POISON' }),
    'the key secret/EV_POISON in prose',
    'a reference is not a value — the redactor refuses to scrub by it',
  )
  delete process.env.EV_HOST_TOKEN
}

rmSync(dir, { recursive: true, force: true })
