import assert from "node:assert/strict"
import test from "node:test"
import { setImmediate as tick } from "node:timers/promises"
import { Machine } from "../machine.ts"
import { World } from "../world/world.ts"
import { Recordings } from "../world/recordings.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import { edgeSet } from "../memory/block.ts"
import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { Context, LiveEvent } from "../model.ts"
import type { SpeechEvent, SpeechStream, SpeechStreamOptions, SpeechStreams } from "../world/audio.ts"
import { contextDescriptorData, readContextDescriptor } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { decodeJson, jsonObject } from "../utils/json.ts"
import { Recorders, CAPTURE_SOURCE } from "../composition/recorders.ts"
import { recordingModel, recordingTranscript } from "../composition/recording-model.ts"
import { compileSeed, seedOffer } from "../composition/seed.ts"
import { readSource } from "../composition/source.ts"
import { IndependentExecution } from "../composition/execution.ts"
import { decodeContent } from "../processor/record.ts"
import { Conversation, recordingsAt, resolveRecording, transcriptPage } from "../server/conversation.ts"

const descriptor = (memory: Memory, name: string, tools: readonly Address[] = []) => {
  const system = memory.append(Buffer.from(name), [])
  const edges = edgeSet([system, ...tools])
  return memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object" } }, edges.findIndex(edge => edge.equals(system))), edges)
}
const valueAt = (memory: Memory, address: Address) => jsonObject(decodeJson(memory.get(address)!.data()), "test value")
const summary = (memory: Memory, text: string) => {
  const file = memory.append(Buffer.from(text), [])
  const artifact = appendValue(memory, { title: "Recording report", content: `sha256:${file}`, mediaType: "text/markdown" })
  return { ...ScriptedModel.say(JSON.stringify({ text, artifact: `sha256:${artifact}` })), made: [artifact.toString()] }
}
const until = async (condition: () => boolean) => {
  for (let n = 0; n < 500; n++) { if (condition()) return; await tick() }
  throw new Error("condition timed out")
}
const model = `sha256:${"b".repeat(64)}`
const utterance = (sequence: number, text: string, owner?: unknown): SpeechEvent => ({ kind: "utterance", utterance: { sequence, start: sequence * 16_000, end: sequence * 16_000 + 8_000, text, model, ...(owner === undefined ? {} : { owner: owner as never }) } })

async function fixture(pipeline = false) {
  const memory = volatileMemory(), heads = new VolatileHead()
  let world!: World
  const recordings = new Recordings(memory, () => world, { entries: 128, valueBytes: 65536 })
  const root = descriptor(memory, "root", [appendValue(memory, recordings.definition)])
  const source = readSource(new URL("../seed", import.meta.url).pathname)
  const routine = pipeline ? importBundle(memory, compileSeed(source, "transcribe", seedOffer(source))) : undefined
  const summaries: Context[] = []
  const machine = new Machine({ memory, heads, resultBytes: 16000, tools: [recordings], model: target => routine?.equals(target) === true ? recordingModel(memory, recordings, () => world) : { generate: async context => {
    if (readContextDescriptor(memory, target).name === "recording-summary") { summaries.push(context); return summary(memory, "Done") }
    return ScriptedModel.say("Done")
  } } })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  world = new World(machine, { maxSteps: 20 })
  const streams = { opened: [] as SpeechStreamOptions[], closed: 0, heard: 0, listener: undefined as ((event: SpeechEvent) => void) | undefined, refuse: undefined as Error | undefined }
  const speech: SpeechStreams = { open: async options => {
    if (streams.refuse) throw streams.refuse
    streams.opened.push(options)
    streams.listener = options.onEvent
    const stream: SpeechStream = { input: pcm => { streams.heard += pcm.byteLength }, close: () => { streams.closed++ } }
    return stream
  } }
  let clock = 0
  const utcNow = () => new Date(Date.UTC(2026, 8, 17, 12, 0, clock++)).toISOString()
  const recorders = new Recorders(recordings, speech, memory, world, utcNow, undefined, routine)
  const events: LiveEvent[] = []
  return { memory, world, heads, routine, summaries, recordings, recorders, speech, streams, events, onEvent: (event: LiveEvent) => { events.push(event) },
    manifest: (id: string) => recordingsAt(world).find(recording => recording.id === id)!,
    close: () => world.shutdown() }
}

test("capture attaches to an already invoked speech routine and returns its report once", { timeout: 5000 }, async t => {
  const f = await fixture(true); t.after(f.close)
  const sessid = await f.world.launch(f.routine!, appendValue(f.memory, {}))
  const capture = await f.recorders.start({ sessid: `sha256:${sessid}`, onEvent: f.onEvent })
  await capture.ready
  assert.equal(f.manifest(capture.id).caller, f.world.sessions({ ended: true })[0]!.sessid.toString(), "the capture projects its invocation's caller")
  assert.equal(f.world.sessions({ ended: true }).length, 2)
  f.streams.listener!(utterance(0, "Publish on Monday", { label: "owner" }))
  await tick()
  const closing = capture.close()
  f.streams.listener!({ kind: "end" })
  await closing
  assert.equal(f.manifest(capture.id).caller, f.world.sessions({ ended: true })[0]!.sessid.toString(), "closing retains the caller for navigation")
  await f.world.resume()
  assert.equal(f.summaries.length, 1)
  assert.equal(f.world.execution(sessid)?.status, "terminal")
  assert.ok(f.world.compile().messages.some(message => message.role === "user" && message.origin?.via === "runtime:return"))
  const before = f.world.head
  await tick()
  await assert.rejects(f.recorders.start({ sessid: `sha256:${sessid}`, onEvent: f.onEvent }), /open recording invocation/)
  assert.ok(f.world.head.equals(before))
})

test("capture completion follows recording.md into a nested summary; empty capture makes no generation", async t => {
  const f = await fixture(true); t.after(f.close)
  for (const words of ["A decision was made.", ""]) {
    const capture = await f.recorders.start({ onEvent: f.onEvent })
    await capture.ready
    if (words) f.streams.listener!(utterance(0, words, { label: "owner" }))
    await tick()
    assert.equal(f.summaries.length, words ? 0 : 1, "capture has not stopped yet")
    const closed = capture.close()
    f.streams.listener!({ kind: "end" })
    await closed
    await f.world.resume()
    if (words) assert.equal(f.summaries.length, 1, JSON.stringify(f.world.trace().events.flatMap(({ event }) => event.kind === "return" ? decodeContent(f.memory.get(event.value)!).map(part => part.kind === "data" ? new TextDecoder().decode(f.memory.get(part.address)!.data()) : part.text) : [])))
  }
  assert.equal(f.summaries.length, 1)
  const argument = JSON.parse(f.summaries[0]!.argument!.text)
  assert.deepEqual(argument.transcript, ["0:00 you: A decision was made."])
  assert.equal(Object.hasOwn(argument, "link"), false)
  assert.equal(f.world.sessions({ ended: true }).length, 3, "each capture owns one invocation; summary is a child")
  const ended = f.world.sessions({ ended: true }).slice(1)
  assert.ok(ended.every(session => session.status === "terminal"))
  assert.equal((new IndependentExecution(f.memory, () => f.world, ended.at(-1)!.sessid).ending()?.data as { text: string }).text, "Done")
})

test("recovery closes a lost capture and resumes its recorded continuation without starting another recording", async t => {
  const f = await fixture(true); t.after(f.close)
  const capture = await f.recorders.start({ onEvent: f.onEvent })
  await capture.ready
  f.streams.listener!(utterance(0, "Retained words.", { label: "owner" }))
  await until(() => f.manifest(capture.id).count === 1)
  await f.world.shutdown()
  let world!: World, summaries = 0
  const recordings = new Recordings(f.memory, () => world, { entries: 128, valueBytes: 65536 })
  const machine = new Machine({ memory: f.memory, heads: f.heads, resultBytes: 16000, tools: [recordings], model: target => target.equals(f.routine!) ? recordingModel(f.memory, recordings, () => world) : { generate: async context => {
    if (readContextDescriptor(f.memory, target).name === "recording-summary") {
      summaries++
      assert.match(context.argument!.text, /Retained words/)
      return summary(f.memory, "Recovered summary")
    }
    return ScriptedModel.say("Recovered summary")
  } } })
  await machine.start()
  world = new World(machine, { maxSteps: 20 }); t.after(() => world.shutdown())
  const recovery = new Recorders(recordings, { open: async () => { throw new Error("must not recapture") } }, f.memory, world, () => "2026-09-20T12:00:00Z")
  await recovery.recover()
  await world.resume()
  await world.resume()
  assert.equal(summaries, 1)
  assert.equal(f.streams.opened.length, 1)
  assert.equal(world.sessions({ ended: true }).length, 2)
  assert.equal(world.sessions({ ended: true })[1]!.status, "terminal")
})

test("a recording session opens one captured recording, appends every settled utterance and gap in sequence, and closes it after the flush", async t => {
  const f = await fixture(); t.after(f.close)
  assert.equal(f.recorders.offered, true)
  const recording = await f.recorders.start({ onEvent: f.onEvent })
  assert.deepEqual(await recording.ready, { input: 16_000, output: 16_000 })
  assert.equal(f.streams.opened[0]?.owner, true, "owner evidence is always asked for")
  assert.equal(f.recorders.active, true)
  await assert.rejects(f.recorders.start({ onEvent: f.onEvent }), /already active/)
  const shown = f.manifest(recording.id)
  assert.equal(shown.status, "open")
  assert.equal(shown.source, CAPTURE_SOURCE)
  assert.equal(shown.began, "2026-09-17T12:00:00.000Z")
  assert.equal(shown.count, 0)
  recording.input(new Uint8Array(640))
  assert.equal(f.streams.heard, 640)
  f.streams.listener!(utterance(0, "First words.", { label: "owner", revision: "r1", model: "sha256:" + "a".repeat(64), policy: "p".repeat(64), similarity: 0.9 }))
  f.streams.listener!({ kind: "dropped", sequence: 1, start: 16_000, end: 30_000, reason: "inference_unavailable" })
  f.streams.listener!(utterance(2, "Second.", { label: "unknown", revision: "none", reason: "not_offered" }))
  f.streams.listener!(utterance(3, "   "))
  await until(() => f.manifest(recording.id).count === 3)
  const feed = new Conversation(f.world).page(f.world.head, [], {}, recordingsAt(f.world))
  const chips = feed.messages.filter(message => message.recording !== undefined)
  assert.equal(chips.length, 1, "the opening publication is the one feed item; chunks and closes are not")
  assert.equal(chips[0]!.recording!.count, 3)
  const closing = recording.close()
  assert.equal(f.streams.closed, 1)
  f.streams.listener!(utterance(4, "The last one.", undefined))
  f.streams.listener!({ kind: "end" })
  assert.equal(await closing, true)
  assert.equal(f.recorders.active, false)
  assert.deepEqual(f.events, [{ kind: "end" }])
  const done = f.manifest(recording.id)
  assert.equal(done.status, "closed")
  assert.equal(done.count, 4, "words settled by the flush are chunks, not a loss; a wordless utterance is none")
  assert.equal(done.ended, "2026-09-17T12:00:01.000Z")
  const transcript = recordingTranscript(f.memory, Address.parse(done.head))
  assert.equal(transcript["source"], `sha256:${done.head}`)
  assert.equal(transcript["began"], "2026-09-17T12:00:00.000Z")
  assert.equal(Object.hasOwn(transcript, "link"), false)
  assert.deepEqual(transcript["transcript"], ["0:00 you: First words.", "0:01–0:02 [not heard: inference_unavailable]", "0:02 unknown voice: Second.", "0:04 unknown voice: The last one."], "with the transcript as lines, so the routine loads no chunk")
  const listed = recordingsAt(f.world)
  assert.equal(resolveRecording(f.world, listed, done.id)?.id, done.id, "by id")
  assert.equal(resolveRecording(f.world, listed, `sha256:${done.head}`)?.id, done.id, "by the snapshot the summary names")
  assert.equal(resolveRecording(f.world, listed, done.head.slice(0, 12))?.id, done.id, "by the window's short spelling")
  assert.equal(resolveRecording(f.world, listed, "sha256:" + "0".repeat(64)), undefined)
  assert.throws(() => recording.input(new Uint8Array(2)), /closed/)
  const page = transcriptPage(f.world, done)
  assert.deepEqual(page.messages.map(message => [message.content[0]?.kind === "text" ? message.content[0].text : null, message.speaker, message.gap?.reason, message.time]), [
    ["First words.", "owner", undefined, "2026-09-17T12:00:00.000Z"],
    [null, undefined, "inference_unavailable", "2026-09-17T12:00:01.000Z"],
    ["Second.", "unknown", undefined, "2026-09-17T12:00:02.000Z"],
    ["The last one.", undefined, undefined, "2026-09-17T12:00:04.000Z"],
  ])
  assert.equal(page.older, undefined)
  const newest = transcriptPage(f.world, done, { limit: 2 })
  assert.deepEqual(newest.messages.map(message => message.content[0]?.kind === "text" ? message.content[0].text : null), ["Second.", "The last one."])
  const older = transcriptPage(f.world, done, { limit: 2, before: Address.parse(newest.older!) })
  assert.deepEqual(older.messages.map(message => message.content[0]?.kind === "text" ? message.content[0].text : "[gap]"), ["First words.", "[gap]"])
  assert.equal(older.older, undefined)
  const since = transcriptPage(f.world, done, { since: Address.parse(newest.messages[0]!.id) })
  assert.deepEqual(since.messages.map(message => message.id), newest.messages.map(message => message.id), "since reads the chunk named and what followed it")
  assert.equal(since.head, f.world.head.toString(), "a transcript page stands under the machine's head, like a conversation page")
  assert.equal(transcriptPage(f.world, done, { since: Address.parse(page.messages[0]!.address!), limit: 1 }).stale, true, "a since that is no chunk of this recording starts the reader over")
  const chunk = valueAt(f.memory, Address.parse(page.messages[0]!.address!))
  assert.equal(chunk.kind, "utterance")
  assert.deepEqual(chunk.owner, { label: "owner", revision: "r1", model: "a".repeat(64), policy: "p".repeat(64), similarity: 0.9 }, "digests are bare hex in a retained value: a sha256: spelling is a graph reference")
  assert.equal(chunk.model, "b".repeat(64))
})

test("a lost road closes the recording with its cause, recovery closes captures left open but not the model's own recordings, and a refused stream leaves no open recording", async t => {
  const f = await fixture(); t.after(f.close)
  const recording = await f.recorders.start({ onEvent: f.onEvent })
  await recording.ready
  f.streams.listener!(utterance(0, "…"))
  const lost = new Error("speech_access_ended")
  f.streams.listener!({ kind: "end", error: lost })
  await until(() => f.events.length === 1)
  assert.deepEqual(f.events, [{ kind: "end", error: lost }])
  assert.equal(f.streams.closed, 0, "a stream that ended is not closed again")
  await until(() => f.manifest(recording.id).status === "closed")
  assert.equal(f.manifest(recording.id).count, 1)
  assert.equal(await recording.close(), true, "a second close is the same end")
  // A capture whose process died leaves an open manifest; the model's own recording stays open through recovery.
  const orphan = await f.recorders.start({ onEvent: () => {} })
  await orphan.ready
  const own = await f.recordings.open({ purpose: "the model's notes" })
  const idle = new Recorders(f.recordings, f.speech, f.memory, f.world, () => "2026-09-17T13:00:00.000Z")
  await idle.recover()
  assert.equal(f.manifest(orphan.id).status, "closed")
  assert.equal(f.manifest(orphan.id).ended, "2026-09-17T13:00:00.000Z")
  const ownId = valueAt(f.memory, own).id as string
  assert.equal(f.manifest(ownId).status, "open")
  assert.equal(f.manifest(ownId).source, undefined)
  await assert.rejects(f.recorders.recover(), /idle/)
  const stopping = orphan.close()
  f.streams.listener!({ kind: "end" })
  await stopping
  f.streams.refuse = new Error("speech_unreachable")
  const before = recordingsAt(f.world).length
  await assert.rejects(f.recorders.start({ onEvent: () => {} }), /speech_unreachable/)
  assert.equal(recordingsAt(f.world).filter(recording => recording.status === "open" && recording.source === CAPTURE_SOURCE).length, 0)
  assert.equal(recordingsAt(f.world).length, before + 1, "the refused capture's recording stands closed, with its clocks")
  assert.equal(new Recorders(f.recordings, undefined, f.memory, f.world, () => "now").offered, false)
  await assert.rejects(new Recorders(f.recordings, undefined, f.memory, f.world, () => "now").start({ onEvent: () => {} }), /unavailable/)
})
