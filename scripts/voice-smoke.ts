import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { WebSocket } from 'ws'

import { FsBlobStore } from '../src/adapters/blobs.ts'
import { redact } from '../src/adapters/env.ts'
import { geminiVoice, type GeminiConnect } from '../src/adapters/gemini-live.ts'
import { JsonlStore } from '../src/adapters/jsonl-store.ts'
import { FsRefStore } from '../src/adapters/refs.ts'
import { sha256 } from '../src/adapters/sha256.ts'
import { ShellPeripheral } from '../src/adapters/shell.ts'
import { boot } from '../src/core/genesis.ts'
import { Machine } from '../src/core/kernel.ts'
import type { Model, StepInput, StepOutput } from '../src/core/ports.ts'
import { Tape } from '../src/core/tape.ts'
import { voiceDoor, type Voice, type VoiceInput, type VoiceJob, type VoiceWires } from '../src/voice.ts'

/**
 * The voice path run offline: a scripted dialect instead of a vendor, a
 * fake socket instead of a browser. Proves the call-is-a-line contract —
 * a `call` block and a seeded, named branch open on dial; utterances commit
 * to that line only; a handed task merges onto main and its reply merges
 * back; a result completes the screen on hang — and the Gemini dialect's
 * mapping, against a scripted session.
 */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// ── a machine with a scripted processor ──────────────────────────────────────

const replies = ['the site stands — built and served', 'the second report']
let reply = 0
const model: Model = {
  id: 'scripted',
  async complete(input: StepInput): Promise<StepOutput> {
    assert.ok(input.system.includes('You are berry'), 'the task turn runs on the machine itself')
    return { text: replies[reply++] ?? 'done', calls: [] }
  },
}

const dir = mkdtempSync(join(tmpdir(), 'berry-voice-smoke-'))
const file = join(dir, 'tape.jsonl')
const tape = new Tape(new JsonlStore(file), sha256, new FsRefStore(file + '.refs'))
const machine = new Machine({
  tape,
  blobs: new FsBlobStore(file + '.blobs'),
  model,
  peripheral: new ShellPeripheral(join(dir, '.berry')),
  redact,
})
boot(machine.main)

// The port's inbox, miniature: serialized jobs, merged asks, replies back.
const queue: VoiceJob[] = []
let running = false
const drain = async () => {
  if (running) return
  running = true
  while (queue.length) {
    const job = queue.shift()!
    const text = redact(job.text)
    if (text.trim()) machine.main.append('user', text, job.by)
    const out = await machine.turn()
    job.deliver?.(out, machine.main.tip)
  }
  running = false
}
const enqueue = (job: VoiceJob) => {
  queue.push(job)
  void drain()
  return true
}

// ── the fake dialect and the fake socket ─────────────────────────────────────

const sessionSent: VoiceInput[] = []
let sessionClosed = false
let wires!: VoiceWires
const fakeVoice: Voice = {
  id: 'fake-live',
  voice: 'Kore',
  async connect(opts, w) {
    assert.ok(opts.system.includes('voice of berry'), 'the voice reads its standing instruction')
    assert.equal(opts.tools.length, 1)
    assert.equal(opts.tools[0]!.name, 'task', 'the session holds exactly one hand')
    assert.equal(opts.language, 'ru-RU', 'the caller language rides the dial')
    wires = w
    return {
      rate: { hear: 16000, speak: 24000 },
      send: (i) => sessionSent.push(i),
      close: () => {
        sessionClosed = true
      },
    }
  },
}

const wsSent: Array<string | Uint8Array> = []
const handlers = new Map<string, Array<(...args: any[]) => void>>()
const fakeWs = {
  readyState: 1,
  OPEN: 1,
  send(d: string | Uint8Array) {
    wsSent.push(d)
  },
  close() {
    /* the door already said closed */
  },
  on(event: string, fn: (...args: any[]) => void) {
    const a = handlers.get(event) ?? []
    a.push(fn)
    handlers.set(event, a)
  },
} as unknown as WebSocket
const fire = (event: string, ...args: any[]) => {
  for (const h of handlers.get(event) ?? []) h(...args)
}
const jsonSent = () => wsSent.filter((d): d is string => typeof d === 'string').map((d) => JSON.parse(d))

// ── the organ: dial opens a line, utterances stay on it, the hand crosses ────

process.env.SMOKE_VOICE_KEY = 'sk-voice-supersecret-77'

const door = voiceDoor({ machine, voice: fakeVoice, redact, enqueue })
door(fakeWs, new URL('http://berry/voice?lang=ru-RU'))
await sleep(10)

assert.ok(jsonSent().some((m) => m.type === 'ready' && m.rate.hear === 16000), 'ready announces the rates')

// Dial opened the line in the callee shape: call site on main, named ref,
// a seed whose first parent is the site, provenance on the line itself.
const site = tape.blocks.find((b) => b.type === 'call' && b.by === 'port')!
assert.ok(site, 'the call site lands on main')
assert.equal(site.payload.name, 'voice')
const lineName = `voice@${site.hash.slice(0, 12)}`
assert.ok(tape.refs.has(lineName), 'the line is a named branch')
const seed = tape.blocks.find((b) => b.type === 'user' && b.by === 'port' && b.parents[0] === site.hash)!
assert.ok(seed, 'the seed opens the screen: user-typed, not by the outside user, parented at the call')
const voiceCfg = tape.blocks.find(
  (b) => b.type === 'mount' && b.payload?.region === 'config' && b.payload?.key === 'voice',
)!
assert.equal(voiceCfg.by, 'port')
assert.equal(voiceCfg.parents[0], seed.hash, 'provenance is scoped to the call line')

/**
 * Which line a block sits on. The call site itself is a main-line block —
 * the call line is everything whose first-parent walk passes the SEED
 * before it reaches the site.
 */
const onLine = (hash: string): boolean => {
  for (let b = tape.get(hash); b; b = b.parents[0] ? tape.get(b.parents[0]) : undefined) {
    if (b.hash === seed.hash) return true
    if (b.hash === site.hash) return false
  }
  return false
}

// The caller speaks — with a secret in the words: the port's admission duty.
wires.event({ kind: 'heard', text: 'привет, мой ключ sk-voice-supersecret-77' })
const heard = tape.blocks.at(-1)!
assert.equal(heard.type, 'user')
assert.equal(heard.by, 'user')
assert.ok(onLine(heard.hash), 'the caller speaks on the call line, not on main')
assert.ok(!JSON.stringify(heard.payload).includes('supersecret'), 'a spoken secret never reaches the tape')

// The voice speaks — mouth attribution is structural: by "voice", on the line.
wires.event({ kind: 'turn', open: true })
wires.event({ kind: 'spoke', item: 't1', text: 'привет!' })
wires.event({ kind: 'turn', open: false })
const spoke = tape.blocks.at(-1)!
assert.equal(spoke.type, 'assistant')
assert.equal(spoke.by, 'voice')
assert.ok(onLine(spoke.hash), 'the voice speaks on the call line')

// Sound is relayed, never journaled.
const before = tape.blocks.length
wires.event({ kind: 'audio', item: 't2', data: new Uint8Array([1, 2, 3, 4]) })
const framed = wsSent.at(-1) as Uint8Array
assert.ok(typeof framed !== 'string' && framed[0] === 2, 'a speech frame carries its item name')
assert.equal(tape.blocks.length, before, 'frames never become blocks')
wires.event({ kind: 'cut', item: 't2' })
assert.ok(jsonSent().some((m) => m.type === 'cut' && m.item === 't2'), 'barge-in reaches the far end')

// The hand: the ACT lands on the tape at the moment it happens — before
// any turn runs — then the machine works on main, the reply merges back
// onto the line and is dressed to be spoken.
wires.event({ kind: 'ask', id: 'a1', name: 'task', input: { text: 'build a site' } })
const ask = tape.blocks.find((b) => b.type === 'user' && b.by === 'voice')!
assert.ok(ask, 'the act is on the tape synchronously with the hand, not when the mailbox reaches it')
const answer = sessionSent.find((i) => i.kind === 'answer')
assert.ok(answer && answer.kind === 'answer' && answer.text.includes('on the tape'), 'the ack names the landed act')
assert.ok(
  sessionSent.some((i) => i.kind === 'note' && i.text.includes('"build a site"')),
  'the machine-state note fills the session view at the act',
)
await sleep(50)
assert.ok(String(ask.payload).startsWith('[voice] build a site'), 'the ask lands marked, by the voice')
assert.equal(ask.parents.length, 2, 'the ask is a merge: main continues, the call moment attaches')
assert.ok(!onLine(ask.hash), 'the ask sits on main')
assert.ok(onLine(ask.parents[1]!), 'its second parent names the call line')
const worked = tape.blocks.find((b) => b.type === 'assistant' && b.by === 'berry' && String(b.payload).includes('the site stands'))!
assert.ok(worked && !onLine(worked.hash), 'the machine answers on main, undisturbed')
const report = tape.blocks.find((b) => b.type === 'user' && b.by === 'berry' && String(b.payload).startsWith('[report]'))!
assert.ok(report, 'the reply lands on the call line as a report')
assert.ok(onLine(report.hash), 'the report sits on the call line')
assert.equal(report.parents[1], worked.hash, 'its second parent is the machine reply it relays')
const dress = sessionSent.find((i) => i.kind === 'text')
assert.ok(dress && dress.kind === 'text' && dress.text.includes('the site stands'), 'the reply is dressed back')
const lastNote = sessionSent.filter((i) => i.kind === 'note').at(-1)!
assert.ok(
  lastNote.kind === 'note' && lastNote.text.includes('running: (nothing)') && lastNote.text.includes('reported'),
  'the state note follows the tape: the hand moved from running to reported',
)

// A report never interrupts open speech: it waits for the turn to close.
wires.event({ kind: 'turn', open: true })
const dressed = sessionSent.filter((i) => i.kind === 'text').length
wires.event({ kind: 'ask', id: 'a2', name: 'task', input: { text: 'another' } })
await sleep(50)
assert.equal(sessionSent.filter((i) => i.kind === 'text').length, dressed, 'the dress holds while speech is open')
wires.event({ kind: 'turn', open: false })
assert.equal(sessionSent.filter((i) => i.kind === 'text').length, dressed + 1, 'the turn close speaks it')

// The caller's mic crosses as opaque bytes.
fire('message', Buffer.from([9, 9]), true)
assert.ok(sessionSent.some((i) => i.kind === 'audio'), 'mic frames reach the session')

// Hang: one author for the end; the screen completes on main.
fire('message', Buffer.from(JSON.stringify({ type: 'hang' })), false)
assert.ok(sessionClosed, 'hanging closes the vendor session')
assert.ok(jsonSent().some((m) => m.type === 'closed' && m.cause === 'hung'), 'the end is said')
const done = tape.blocks.find((b) => b.type === 'result' && b.payload?.id === site.payload.id)!
assert.ok(done, 'a result completes the call screen')
assert.equal(done.by, 'port')
assert.equal(done.parents.length, 2, 'the call folds back: main continues, the line attaches')
assert.ok(onLine(done.parents[1]!), 'its second parent is the call line tip')

// ── the dialect: the Gemini mapping against a scripted session ───────────────

process.env.GEMINI_API_KEY = 'offline-test'
process.env.BERRY_VOICE_MODEL = 'gemini-test-live'
delete process.env.BERRY_VOICE

type Scripted = { sent: Array<[string, any]>; cb: any; closed: boolean }
const dials: Scripted[] = []
const connect: GeminiConnect = async ({ config, callbacks }) => {
  const s: Scripted = { sent: [], cb: callbacks, closed: false }
  dials.push(s)
  assert.ok(config.systemInstruction, 'the instruction rides the config')
  return {
    sendClientContent: (p: any) => s.sent.push(['content', p]),
    sendRealtimeInput: (p: any) => s.sent.push(['realtime', p]),
    sendToolResponse: (p: any) => s.sent.push(['tool', p]),
    close: () => {
      s.closed = true
      callbacks.onclose?.({ reason: 'closed' })
    },
  }
}

const dialect = geminiVoice(connect)!
assert.equal(dialect.id, 'gemini-test-live')
const events: any[] = []
const ends: Array<{ cause: string | null; message?: string }> = []
const session = await dialect.connect(
  { system: 'a scripted call', tools: [{ name: 'task', description: 'the hand', params: { type: 'object' } }], language: 'ru-RU' },
  { event: (e) => events.push(e), close: (e) => ends.push(e) },
)
const wire = () => dials.at(-1)!

// Incremental transcripts settle into utterances; audio wears the minted
// item; a leaked text part on the audio wire is not speech.
wire().cb.onmessage({ serverContent: { inputTranscription: { text: 'при' } } })
wire().cb.onmessage({ serverContent: { inputTranscription: { text: 'вет' } } })
wire().cb.onmessage({
  serverContent: {
    modelTurn: { parts: [{ inlineData: { data: Buffer.from([0, 1]).toString('base64') } }, { text: '}' }] },
    outputTranscription: { text: 'hej ' },
  },
})
assert.deepEqual(
  events.map((e) => e.kind),
  ['heard', 'turn', 'audio'],
  'the world settles first, then the turn opens',
)
assert.equal(events[0].text, 'привет')
assert.equal(events[2].item, 't1')
wire().cb.onmessage({ serverContent: { outputTranscription: { text: 'hej' }, turnComplete: true } })
const said = events.find((e) => e.kind === 'spoke')
assert.ok(said && said.item === 't1' && said.text === 'hej hej', 'one spoke per turn')
assert.ok(!said.text.includes('}'), 'a leaked text part never enters the transcript')

// A tool ask carries the vendor identity back on the answer.
wire().cb.onmessage({ toolCall: { functionCalls: [{ id: 'fc9', name: 'task', args: { text: 'x' } }] } })
const asked = events.find((e) => e.kind === 'ask')
assert.ok(asked && asked.id === 'fc9')
session.send({ kind: 'answer', id: 'fc9', name: 'task', text: 'handed' })
const toolMsg = wire().sent.find(([k]) => k === 'tool')
assert.ok(toolMsg && toolMsg[1].functionResponses[0].id === 'fc9', 'the vendor-minted id rides the response')

// Barge-in: the interrupted item is cut, its later frames drop.
wire().cb.onmessage({ serverContent: { modelTurn: { parts: [{ inlineData: { data: 'AAA=' } }] } } })
wire().cb.onmessage({ serverContent: { interrupted: true } })
assert.ok(events.some((e) => e.kind === 'cut' && e.item === 't2'), 'the vendor cut is named')
const audioCount = events.filter((e) => e.kind === 'audio').length
wire().cb.onmessage({ serverContent: { modelTurn: { parts: [{ inlineData: { data: 'AAA=' } }] } } })
assert.equal(events.filter((e) => e.kind === 'audio').length, audioCount, 'a cut item plays no further frames')
wire().cb.onmessage({ serverContent: { turnComplete: true } })

// A note is context without generation: turnComplete stays false.
session.send({ kind: 'note', text: '[machine state] running: (nothing)' })
const noted = wire().sent.filter(([k]) => k === 'content').at(-1)!
assert.equal(noted[1].turnComplete, false, 'a note never triggers a generation')

// The mic coalesces: small chunks hold, the batch flushes as one message.
session.send({ kind: 'audio', data: new Uint8Array(500) })
assert.ok(!wire().sent.some(([k]) => k === 'realtime'), 'a lone small chunk waits')
session.send({ kind: 'audio', data: new Uint8Array(1500) })
const rt = wire().sent.find(([k]) => k === 'realtime')
assert.ok(rt && rt[1].audio.mimeType === 'audio/pcm;rate=16000', 'one message carries the batch')

// The wire is mortal, the call is not: goAway rotates to a resumed session.
wire().cb.onmessage({ sessionResumptionUpdate: { resumable: true, newHandle: 'h1' } })
const oldWire = wire()
oldWire.cb.onmessage({ goAway: {} })
await sleep(10)
assert.equal(dials.length, 2, 'goAway dials a fresh wire')
assert.ok(oldWire.closed, 'the superseded wire is closed')
assert.equal(ends.length, 0, 'the call above never learns the seam')
session.send({ kind: 'text', text: 'still here' })
assert.ok(wire().sent.some(([k]) => k === 'content'), 'the fresh wire carries on')

session.close()
assert.equal(ends.length, 1, 'the close is said exactly once')
assert.equal(ends[0]!.cause, 'stopped')

rmSync(dir, { recursive: true, force: true })
console.log(`voice smoke: ok (${tape.blocks.length} blocks, ${dials.length} wires)`)
