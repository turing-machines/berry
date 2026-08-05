import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { WebSocket } from 'ws'

import { FsBlobStore } from '../adapters/blobs.ts'
import { DeviceBus, type DeviceRun } from '../adapters/devices.ts'
import { nodeDefer } from '../adapters/defer.ts'
import { redact } from '../adapters/env.ts'
import { geminiVoice, type GeminiConnect } from '../adapters/gemini-live.ts'
import { FsRegisterStore } from '../adapters/registers.ts'
import { JsonlStore } from '../adapters/jsonl-store.ts'
import { STOCK_SEED, readSeed } from '../adapters/seed.ts'
import { sha256 } from '../adapters/sha256.ts'
import { ShellPeripheral } from '../adapters/shell.ts'
import { boot } from '../core/genesis.ts'
import { Machine } from '../core/machine.ts'
import type { Model, Context, StepOutput } from '../core/ports.ts'
import { Tape } from '../core/tape.ts'
import { voiceDoor, type Voice, type VoiceInput, type VoiceWires } from '../voice.ts'

/**
 * The voice path run offline: a scripted dialect instead of a vendor, a
 * fake socket instead of a browser. Proves the call-is-a-line contract —
 * a `call` block and a seeded, named line open on dial; utterances commit
 * to that line only; a handed task merges onto the root line and its reply
 * merges back; a dispatched agent delivers onto the call line by itself; a
 * result completes the screen on hang — and the Gemini dialect's mapping,
 * against a scripted session.
 */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// ── a machine with a scripted processor ──────────────────────────────────────

const call = (id: string, tool: string, args: unknown) => ({ id, tool, args: JSON.stringify(args) })
let lineName = '' // set once the dial opens the call line; the dispatcher aims deliver at it
let mainSteps = 0
const model: Model = {
  id: 'scripted',
  async complete(input: Context): Promise<StepOutput> {
    if (input.system.startsWith('You are a poster finder'))
      return { text: 'found three posters', calls: [] }
    assert.ok(input.system.includes('You are berry'), 'the task turn runs on the machine itself')
    mainSteps++
    if (mainSteps === 1) return { text: 'the site stands — built and served', calls: [] }
    if (mainSteps === 2) return { text: 'the second report', calls: [] }
    if (mainSteps === 3)
      // The dispatcher shape: say the worker's text, name it, and spawn
      // the name with deliver aimed at the call line — the disk runs
      // without a table entry.
      return {
        text: 'You are a poster finder.',
        calls: [
          call('r1', 'sys_ref', { name: 'poster' }),
          call('s1', 'sys_spawn', { at: 'poster', name: 'posters', deliver: lineName }),
        ],
      }
    if (mainSteps === 4) return { text: 'started the poster task', calls: [] }
    return { text: 'both tasks dispatched', calls: [] }
  },
}

const dir = mkdtempSync(join(tmpdir(), 'berry-voice-smoke-'))
const file = join(dir, 'tape.jsonl')
const tape = new Tape(
  new JsonlStore(file),
  sha256,
  new FsRegisterStore(file + '.regs'),
  new FsBlobStore(file + '.blobs'),
)
const devices = new Map<string, DeviceRun>()
const machine = new Machine({
  tape,
  model,
  peripheral: new DeviceBus(new ShellPeripheral(join(dir, '.berry')), devices),
  redact,
  defer: nodeDefer,
})
boot(machine.root, readSeed(STOCK_SEED))

// The port, miniature: acts land at the act — the door writes asks to the
// tape itself — and the port only wakes the machine. The reactive law
// lives inside the core: wakes carry no identity, collapse by
// construction, and a wake over a seen line earns nothing.
let door!: ReturnType<typeof voiceDoor>
const wake = () => machine.wake().then(() => door.turned())

// ── the fake dialect and the fake socket ─────────────────────────────────────

const sessionSent: VoiceInput[] = []
let sessionClosed = false
let connects = 0
let wires!: VoiceWires
const fakeVoice: Voice = {
  id: 'fake-live',
  voice: 'Kore',
  async connect(opts, w) {
    connects++
    assert.ok(
      opts.system.includes('voice of berry'),
      'the instruction is the tool text — the voice image assembles from the tape',
    )
    assert.deepEqual(
      opts.tools.map((t) => t.name),
      ['task', 'bye'],
      'the session holds the hand and the farewell — nothing more',
    )
    assert.equal(opts.language, 'en-US', 'the dialed language rides from the tool args')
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

door = voiceDoor({ machine, voice: fakeVoice, redact, wake, changed: () => {} })
// The pipe dress the port wears too: the dial's answer is the one chunk.
devices.set('voice', (text, args, io) => {
  door.dial(text, args).then(
    (said) => {
      io.chunk(said)
      io.exit({ code: 0 })
    },
    (e) => io.exit({ code: null, cause: String((e as Error)?.message ?? e) }),
  )
  return { write: () => {}, kill: () => {} }
})
// The port feeds the organ every appended block — the observer's wire.
tape.onAppend = (b) => door.onBlock(b)

// Dialing is a tool: the button is a surface call, the agent a step — one
// path through the core's own dispatch to the voice device on the bus.
// The ring opens the line on the tape; the vendor leg waits for the pickup.
const rang = await machine.invoke('voice_call', { language: 'en-US' })
assert.ok(rang.includes('ringing'), 'voice_call rings')
assert.ok(door.status().ringing, 'the device says so')
assert.equal(connects, 0, 'no vendor session burns while the call rings')

// The ring opened the line in the callee shape: call site on main, named
// ref, a seed whose first parent is the site, provenance on the line.
const site = tape.blocks.find(
  (b) => b.type === 'call' && b.by === 'port' && b.payload?.name === 'voice',
)!
assert.ok(site, 'the call site lands on main')
lineName = `voice@${site.hash.slice(0, 12)}`
assert.ok(tape.heads.has(lineName), 'the line is a living head')
assert.ok(tape.names.has(lineName), 'and its birth ref is on the tape')

// The pickup: a display attaches its media — only now the vendor dials.
door.connection(fakeWs, new URL('http://berry/voice'))
await sleep(10)
assert.equal(connects, 1, 'the vendor leg dials at the pickup')
assert.ok(door.status().live && !door.status().ringing, 'the ring became the call')
assert.ok(jsonSent().some((m) => m.type === 'ready' && m.rate.hear === 16000), 'ready announces the rates')
const seed = tape.blocks.find((b) => b.type === 'user' && b.by === 'port' && b.parents[0] === site.hash)!
assert.ok(seed, 'the seed opens the screen: user-typed, not by the outside user, parented at the call')
const voiceCfg = tape.blocks.find(
  (b) => b.type === 'set' && b.payload?.key === 'config/voice',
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
wires.event({ kind: 'heard', text: 'hello, my key is sk-voice-supersecret-77' })
const heard = tape.blocks.at(-1)!
assert.equal(heard.type, 'user')
assert.equal(heard.by, 'user')
assert.ok(onLine(heard.hash), 'the caller speaks on the call line, not on main')
assert.ok(!JSON.stringify(heard.payload).includes('supersecret'), 'a spoken secret never reaches the tape')

// The voice speaks — mouth attribution is structural: by "voice", on the line.
wires.event({ kind: 'turn', open: true })
wires.event({ kind: 'spoke', item: 't1', text: 'hello there!' })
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
assert.ok(
  String(ask.payload).startsWith(`[voice → ${lineName} — `) &&
    String(ask.payload).includes(`deliver: "${lineName}"`) &&
    String(ask.payload).endsWith('] build a site'),
  'the ask lands marked: the arrow names the call line and the head carries the dispatch protocol at the point of use',
)
assert.equal(ask.parents.length, 2, 'the ask is a merge: main continues, the call moment attaches')
assert.ok(!onLine(ask.hash), 'the ask sits on main')
assert.ok(onLine(ask.parents[1]!), 'its second parent names the call line')
const worked = tape.blocks.find((b) => b.type === 'assistant' && b.by === 'berry' && String(b.payload).includes('the site stands'))!
assert.ok(worked && !onLine(worked.hash), 'the machine answers on main, undisturbed')
const report = tape.blocks.find((b) => b.type === 'user' && b.by === 'berry' && b.payload?.head === '[report]')!
assert.ok(report, 'the reply lands on the call line as a quoting report')
assert.ok(onLine(report.hash), 'the report sits on the call line')
assert.equal(report.parents[1], worked.hash, 'its second parent IS the machine reply — quoted, never copied')
const dress = sessionSent.find((i) => i.kind === 'text')
assert.ok(dress && dress.kind === 'text' && dress.text.includes('the site stands'), 'the reply is dressed back')
const lastNote = sessionSent.filter((i) => i.kind === 'note').at(-1)!
assert.ok(
  lastNote.kind === 'note' && lastNote.text.includes('reports delivered: 1'),
  'the state note follows the tape: the delivered report is counted',
)
assert.ok(
  lastNote.kind === 'note' && lastNote.text.includes('running now:'),
  'the state note states what runs — the voice never has to guess',
)

// A report never interrupts open speech: it waits for the turn to close.
wires.event({ kind: 'turn', open: true })
const dressed = sessionSent.filter((i) => i.kind === 'text').length
wires.event({ kind: 'ask', id: 'a2', name: 'task', input: { text: 'another' } })
await sleep(50)
assert.equal(sessionSent.filter((i) => i.kind === 'text').length, dressed, 'the dress holds while speech is open')
wires.event({ kind: 'turn', open: false })
assert.equal(sessionSent.filter((i) => i.kind === 'text').length, dressed + 1, 'the turn close speaks it')

// Dispatch: the machine names the worker, spawns it as an AGENT with
// deliver aimed at the call line, and reports the start; the agent's reply
// lands on the line by itself and the observer speaks it — no machine turn
// wakes for it, and the agent lives on, a resident of the channel.
wires.event({ kind: 'ask', id: 'a3', name: 'task', input: { text: 'find posters' } })
await sleep(50)
// Each dress provokes a spoken generation; the scripted session mimes the
// turns so the pump moves the queue the way a live wire would.
wires.event({ kind: 'turn', open: true })
wires.event({ kind: 'turn', open: false })
await machine.settled()
await sleep(10)
wires.event({ kind: 'turn', open: true })
wires.event({ kind: 'turn', open: false })
assert.ok(
  sessionSent.some((i) => i.kind === 'text' && i.text.includes('started the poster task')),
  'the dispatch reply is spoken',
)
const taskReply = tape.blocks.find((b) => b.type === 'user' && b.by === 'posters')!
assert.ok(taskReply, 'the agent delivers onto the call line')
assert.ok(onLine(taskReply.hash), 'the delivery sits on the call line')
assert.equal(taskReply.parents.length, 2, 'a delivery merges: the line continues, the agent attaches')
assert.equal(
  taskReply.payload?.head,
  '[posters — the line WAITS: it acts again only when input lands on it]',
  'the delivery is a quoting envelope, stating the waiting truth',
)
assert.ok(
  String(tape.get(taskReply.parents[1]!)!.payload).includes('found three posters'),
  'the reply lives once — on the agent line the delivery quotes',
)
assert.ok(
  tape.heads.has('posters'),
  'the delivery ended a turn, never the life — the dispatched agent waits on its channel',
)
assert.ok(
  sessionSent.some((i) => i.kind === 'text' && i.text.includes('found three posters')),
  'the observer dresses the delivery to be spoken',
)
assert.equal(mainSteps, 4, 'the dispatch took two steps and the delivery woke no further turn')
const noteAfterTask = sessionSent.filter((i) => i.kind === 'note').at(-1)!
assert.ok(
  noteAfterTask.kind === 'note' && noteAfterTask.text.includes('running now: (nothing)'),
  'a waiting agent is not running work — the note carries the register truth',
)

// The class-death proof: two asks in one breath earn ONE turn and ONE
// report — wakes carry no identity, coverage is the machine's register. A stale
// wake over a seen line earns nothing at all.
const reportsBefore = tape.blocks.filter(
  (b) => b.type === 'user' && b.by === 'berry' && b.payload?.head === '[report]',
).length
wires.event({ kind: 'ask', id: 'a4', name: 'task', input: { text: 'news of the day' } })
wires.event({ kind: 'ask', id: 'a5', name: 'task', input: { text: 'remind that document' } })
await sleep(50)
const reportsAfter = tape.blocks.filter(
  (b) => b.type === 'user' && b.by === 'berry' && b.payload?.head === '[report]',
).length
assert.equal(mainSteps, 5, 'two asks in one breath earn one turn')
assert.equal(reportsAfter, reportsBefore + 1, 'one covering turn, one report — never one per ask')
await wake()
assert.equal(mainSteps, 5, 'a wake over a line already seen is a no-op')

// The caller's mic crosses as opaque bytes.
fire('message', Buffer.from([9, 9]), true)
assert.ok(sessionSent.some((i) => i.kind === 'audio'), 'mic frames reach the session')

// The farewell: the voice says goodbye and calls bye in the same turn; the
// parting rides the wire at the turn's close, and the far end — owner of
// the playback clock — hangs when the last words fall silent.
wires.event({ kind: 'turn', open: true })
wires.event({ kind: 'ask', id: 'b1', name: 'bye', input: {} })
const farewell = sessionSent.filter((i) => i.kind === 'answer').at(-1)!
assert.ok(farewell.kind === 'answer' && farewell.text.includes('goodbye'), 'bye is acknowledged')
assert.ok(!jsonSent().some((m) => m.type === 'parting'), 'the parting waits for the goodbye turn to close')
wires.event({ kind: 'spoke', item: 't9', text: 'talk soon — bye!' })
wires.event({ kind: 'turn', open: false })
assert.ok(jsonSent().some((m) => m.type === 'parting'), 'the turn close sends the parting')

// The client played the goodbye out and hangs; the screen completes on main.
fire('message', Buffer.from(JSON.stringify({ type: 'hang' })), false)
assert.ok(sessionClosed, 'hanging closes the vendor session')
assert.ok(jsonSent().some((m) => m.type === 'closed' && m.cause === 'parted'), 'the end is said as a parting')
assert.ok(
  jsonSent().every((m) => ['ready', 'cut', 'parting', 'closed', 'fault', 'refused'].includes(m.type)),
  'the wire carries only what the tape cannot — sound and time, never words',
)

// A refused ring folds back as a declined result — the vendor never dialed.
const rangAgain = await machine.invoke('voice_call', {})
assert.ok(rangAgain.includes('ringing'), 'the machine can ring again after a call')
door.decline()
// The declined line closes like a finished run: the result folds back on
// main, then a closing ref re-binds the name and the head retires.
const closing = tape.blocks.at(-1)!
assert.equal(closing.type, 'ref', 'the declined line closes — the name outlives the head')
assert.equal(
  closing.by,
  String(closing.payload.name),
  'the line signs its own closing — the one signature every reader recognizes',
)
assert.ok(!tape.heads.has(String(closing.payload.name)), 'the dead line holds no head')
const declined = tape.blocks.at(-2)!
assert.equal(declined.type, 'result')
assert.ok(String(declined.payload.output).includes('declined'), 'the refusal is on the tape')
assert.equal(connects, 1, 'a declined ring never dialed the vendor')
assert.ok(!door.status().ringing, 'the ring is gone')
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
  { system: 'a scripted call', tools: [{ name: 'task', description: 'the hand', params: { type: 'object' } }], language: 'en-US' },
  { event: (e) => events.push(e), close: (e) => ends.push(e) },
)
const wire = () => dials.at(-1)!

// Incremental speech text settles into utterances; audio wears the minted
// item; a leaked text part on the audio wire is not speech.
wire().cb.onmessage({ serverContent: { inputTranscription: { text: 'hel' } } })
wire().cb.onmessage({ serverContent: { inputTranscription: { text: 'lo' } } })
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
assert.equal(events[0].text, 'hello')
assert.equal(events[2].item, 't1')
wire().cb.onmessage({ serverContent: { outputTranscription: { text: 'hej' }, turnComplete: true } })
const said = events.find((e) => e.kind === 'spoke')
assert.ok(said && said.item === 't1' && said.text === 'hej hej', 'one spoke per turn')
assert.ok(!said.text.includes('}'), 'a leaked text part never enters the record')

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
