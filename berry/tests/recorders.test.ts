import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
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
import { LiveFault, type Context, type LiveEvent } from "../model.ts"
import type { RecordingSounds, SpeechEvent, SpeechStream, SpeechStreamOptions, SpeechStreams } from "../world/audio.ts"
import { SoundFiles } from "../adapters/audio/sound-files.ts"
import { BerryServer } from "../server/server.ts"
import { contextDescriptorData, readContextDescriptor } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { decodeJson, jsonObject } from "../utils/json.ts"
import { Recorders, CAPTURE_SOURCE } from "../composition/recorders.ts"
import { recordingModel, recordingTranscript } from "../composition/recording-model.ts"
import { compileSeed, seedOffer } from "../composition/seed.ts"
import { readSource } from "../composition/source.ts"
import { IndependentExecution } from "../composition/execution.ts"
import { decodeContent } from "../processor/record.ts"
import { Conversation, RecordingList, resolveRecording, transcriptPage } from "../server/conversation.ts"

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
  const deadline = Date.now() + 5000
  while (!condition()) { if (Date.now() > deadline) throw new Error("condition timed out"); await new Promise(resolve => setTimeout(resolve, 2)) }
}
const model = `sha256:${"b".repeat(64)}`
const utterance = (sequence: number, text: string, owner?: unknown): SpeechEvent => ({ kind: "utterance", utterance: { sequence, start: sequence * 16_000, end: sequence * 16_000 + 8_000, text, model, ...(owner === undefined ? {} : { owner: owner as never }) } })

async function fixture(pipeline = false, sounds?: RecordingSounds) {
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
  const streams = { opened: [] as SpeechStreamOptions[], closed: 0, heard: 0, given: [] as number[], listener: undefined as ((event: SpeechEvent) => void) | undefined, refuse: undefined as Error | undefined, gate: undefined as Promise<void> | undefined }
  const speech: SpeechStreams = { open: async options => {
    await streams.gate
    if (streams.refuse) throw streams.refuse
    streams.opened.push(options)
    streams.listener = options.onEvent
    const index = streams.given.push(0) - 1
    const stream: SpeechStream = { input: pcm => { streams.heard += pcm.byteLength; streams.given[index]! += pcm.byteLength }, close: () => { streams.closed++ } }
    return stream
  } }
  let clock = 0
  const utcNow = () => new Date(Date.UTC(2026, 8, 17, 12, 0, clock++)).toISOString()
  const recorders = new Recorders(recordings, speech, sounds, memory, world, utcNow, undefined, routine, async () => {})
  const events: LiveEvent[] = []
  const listed = new RecordingList(() => world)
  return { memory, world, heads, routine, summaries, recordings, recorders, speech, streams, events, onEvent: (event: LiveEvent) => { events.push(event) },
    recorded: () => listed.at(),
    manifest: (id: string) => listed.at().find(recording => recording.id === id)!,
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
  const recovery = new Recorders(recordings, { open: async () => { throw new Error("must not recapture") } }, undefined, f.memory, world, () => "2026-09-20T12:00:00Z")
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
  recording.input(new Uint8Array(640), "microphone")
  assert.equal(f.streams.heard, 640)
  f.streams.listener!(utterance(0, "First words.", { label: "owner", revision: "r1", model: "sha256:" + "a".repeat(64), policy: "p".repeat(64), similarity: 0.9 }))
  f.streams.listener!({ kind: "dropped", sequence: 1, start: 16_000, end: 30_000, reason: "inference_unavailable" })
  f.streams.listener!(utterance(2, "Second.", { label: "unknown", revision: "none", reason: "not_offered" }))
  f.streams.listener!(utterance(3, "   "))
  await until(() => f.manifest(recording.id).count === 3)
  const feed = new Conversation(f.world).page(f.world.head, [], {}, f.recorded())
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
  const listed = f.recorded()
  assert.equal(resolveRecording(f.world, listed, done.id)?.id, done.id, "by id")
  assert.equal(resolveRecording(f.world, listed, `sha256:${done.head}`)?.id, done.id, "by the snapshot the summary names")
  assert.equal(resolveRecording(f.world, listed, done.head.slice(0, 12))?.id, done.id, "by the window's short spelling")
  assert.equal(resolveRecording(f.world, listed, "sha256:" + "0".repeat(64)), undefined)
  assert.throws(() => recording.input(new Uint8Array(2), "microphone"), /closed/)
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

test("a stream lost to its road is reopened from the last settled span: the new stream is handed what the lost one never settled, its spans stand on the capture's clock, and repeated losses end the capture with their cause", { timeout: 60_000 }, async t => {
  const f = await fixture(); t.after(f.close)
  const recording = await f.recorders.start({ onEvent: f.onEvent })
  await recording.ready
  const second = new Uint8Array(32_000)
  for (let n = 0; n < 3; n++) recording.input(second, "microphone")
  // Three seconds heard, only the first second settled: two seconds are kept for whoever settles them.
  f.streams.listener!({ kind: "utterance", utterance: { sequence: 0, start: 0, end: 16_000, text: "One.", model } })
  f.streams.listener!({ kind: "end", error: new LiveFault("speech_access_ended") })
  await until(() => f.streams.opened.length === 2)
  await until(() => f.streams.given[1] === 64_000)
  assert.equal(f.recorders.active, true, "a lost stream is no lost recording")
  recording.input(second, "microphone")
  await until(() => f.streams.given[1] === 96_000)
  f.streams.listener!({ kind: "utterance", utterance: { sequence: 0, start: 8_000, end: 24_000, text: "Two.", model } })
  await until(() => f.manifest(recording.id).count === 2)
  const spans = () => transcriptPage(f.world, f.manifest(recording.id)).messages.map(message => message.content[0]?.kind === "text" ? message.content[0].text : `[${message.gap?.reason}]`)
  assert.deepEqual(spans(), ["One.", "Two."])
  const chunk = valueAt(f.memory, Address.parse(transcriptPage(f.world, f.manifest(recording.id)).messages[1]!.address!))
  assert.deepEqual([chunk.start, chunk.end], [24_000, 40_000], "the reopened stream's spans stand where it began on the capture's clock")
  // Every loss in a row reopens again until the bound, and the capture ends with the last cause.
  const cause = new Error("speech connection closed")
  for (let attempt = 2; attempt <= 9; attempt++) {
    await until(() => f.streams.opened.length === attempt)
    f.streams.listener!({ kind: "end", error: cause })
  }
  await until(() => f.events.length === 1)
  assert.deepEqual(f.events, [{ kind: "end", error: cause }])
  assert.equal(f.manifest(recording.id).status, "closed")
})

test("the computer's sound is a lane of its own: no owner is asked of it, its words land as played, and the microphone hearing the same words through the speakers is no second line", async t => {
  const f = await fixture(); t.after(f.close)
  const recording = await f.recorders.start({ onEvent: f.onEvent })
  await recording.ready
  recording.input(new Uint8Array(3200), "microphone")
  recording.input(new Uint8Array(3200), "system")
  await until(() => f.streams.opened.length === 2)
  const [microphone, system] = f.streams.opened as [SpeechStreamOptions, SpeechStreamOptions]
  assert.equal(microphone.owner, true)
  assert.equal(system.owner, false, "the computer's sound is never the person: no voice is compared")
  system.onEvent({ kind: "utterance", utterance: { sequence: 0, start: 0, end: 16_000, text: "Greater spire plus defiler mound.", model } })
  microphone.onEvent({ kind: "utterance", utterance: { sequence: 0, start: 0, end: 16_000, text: "greater spire plus the defiler mound", model } })
  microphone.onEvent({ kind: "utterance", utterance: { sequence: 1, start: 24_000, end: 40_000, text: "Pause the video, please.", model } })
  const closing = recording.close()
  await until(() => f.streams.closed === 2)
  microphone.onEvent({ kind: "end" })
  system.onEvent({ kind: "end" })
  assert.equal(await closing, true)
  const done = f.manifest(recording.id)
  const transcript = recordingTranscript(f.memory, Address.parse(done.head))["transcript"] as string[]
  assert.deepEqual(transcript.map(line => line.replace(/^\d+:\d\d /, "")), ["computer: Greater spire plus defiler mound.", "unknown voice: Pause the video, please."])
  assert.deepEqual(transcriptPage(f.world, done).messages.map(message => message.speaker), ["computer", undefined], "Glass marks what the computer played")
})

test("a recording keeps each lane's sound beside its transcript, the samples its streams heard on the capture's clock, and a line is heard again from its span", async t => {
  const directory = mkdtempSync(join(tmpdir(), "berry-sound-")); t.after(() => rmSync(directory, { recursive: true, force: true }))
  const sounds = new SoundFiles(directory)
  const f = await fixture(false, sounds); t.after(f.close)
  const recording = await f.recorders.start({ onEvent: f.onEvent })
  await recording.ready
  const pcm = (samples: number, value: number) => { const bytes = new Uint8Array(samples * 2); new DataView(bytes.buffer).setInt16(0, value, true); for (let index = 1; index < samples; index++) bytes.copyWithin(index * 2, 0, 2); return bytes }
  recording.input(pcm(16_000, 3), "microphone")
  recording.input(pcm(8_000, 4), "system")
  recording.input(pcm(16_000, 5), "microphone")
  await until(() => f.streams.opened.length === 2)
  const [microphone, system] = f.streams.opened as [SpeechStreamOptions, SpeechStreamOptions]
  microphone.onEvent({ kind: "utterance", utterance: { sequence: 0, start: 16_000, end: 32_000, text: "Hello there.", model } })
  system.onEvent({ kind: "utterance", utterance: { sequence: 0, start: 0, end: 8_000, text: "A played line.", model } })
  const closing = recording.close()
  await until(() => f.streams.closed === 2)
  microphone.onEvent({ kind: "end" })
  system.onEvent({ kind: "end" })
  assert.equal(await closing, true)
  const done = f.manifest(recording.id)
  const page = transcriptPage(f.world, done, {}, source => sounds.has(done.id, source))
  const heard = page.messages.find(message => message.speaker === undefined)!, played = page.messages.find(message => message.speaker === "computer")!
  assert.deepEqual(heard.sound, { source: "microphone", start: 16_000, end: 32_000 }, "a line names its lane and its span")
  assert.equal(played.sound?.source, "system")
  assert.equal(transcriptPage(f.world, done).messages.some(message => message.sound !== undefined), false, "no kept sound, no sound on the line")

  const server = new BerryServer({ world: f.world, sounds })
  t.after(() => server.close())
  await server.listen(0)
  const base = `http://127.0.0.1:${server.address()!.port}/recording/sound?id=${encodeURIComponent(done.id)}`
  const line = await fetch(`${base}&source=microphone&start=16000&end=32000`)
  assert.equal(line.status, 200)
  assert.equal(line.headers.get("content-type"), "audio/wav")
  const wav = new Uint8Array(await line.arrayBuffer())
  assert.equal(wav.byteLength, 44 + 32_000)
  const view = new DataView(wav.buffer, 44)
  assert.ok([0, 7_999, 15_999].every(index => view.getInt16(index * 2, true) === 5), "the line's own samples, the second second of the microphone")
  const computer = new Uint8Array(await (await fetch(`${base}&source=system&start=${played.sound!.start}&end=${played.sound!.end}`)).arrayBuffer())
  assert.equal(new DataView(computer.buffer, 44).getInt16(0, true), 4, "the computer's lane stands where its first frame arrived")
  assert.equal((await fetch(`${base}&source=camera&start=0&end=10`)).status, 400)
  assert.equal((await fetch(`${base}&source=microphone&start=10&end=5`)).status, 400)
  assert.equal((await fetch(`${base}&source=microphone&start=0&end=${16_000 * 601}`)).status, 400, "one line's sound is bounded")
  assert.equal((await fetch(`${base}&source=microphone&start=64000&end=70000`)).status, 404, "past what was kept")
  assert.equal((await fetch(`http://127.0.0.1:${server.address()!.port}/recording/sound?id=sha256:${"c".repeat(64)}&source=microphone&start=0&end=10`)).status, 404)
})

test("sound that outgrew the keeping while no stream stood is a gap in the transcript, never silence", { timeout: 60_000 }, async t => {
  const f = await fixture(); t.after(f.close)
  const recording = await f.recorders.start({ onEvent: f.onEvent })
  await recording.ready
  let open!: () => void
  f.streams.gate = new Promise(resolve => { open = resolve })
  f.streams.listener!({ kind: "end", error: new LiveFault("speech_unavailable") })
  const second = new Uint8Array(32_000)
  for (let n = 0; n < 70; n++) recording.input(second, "microphone")
  open()
  await until(() => f.manifest(recording.id).count === 1)
  const gap = transcriptPage(f.world, f.manifest(recording.id)).messages[0]!.gap
  assert.deepEqual(gap, { start: 0, end: 160_000, reason: "speech_reconnect" }, "ten seconds beyond the minute kept")
  await until(() => f.streams.given[1]! > 0)
  assert.ok(f.streams.given[1]! < 60 * 32_000, "the kept minute is handed over at the pace, never in one burst")
})

test("a lost road closes the recording with its cause, recovery closes captures left open but not the model's own recordings, and a refused stream leaves no open recording", async t => {
  const f = await fixture(); t.after(f.close)
  const recording = await f.recorders.start({ onEvent: f.onEvent })
  await recording.ready
  f.streams.listener!(utterance(0, "…"))
  const lost = new LiveFault("speech_access_refused")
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
  const idle = new Recorders(f.recordings, f.speech, undefined, f.memory, f.world, () => "2026-09-17T13:00:00.000Z")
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
  const before = f.recorded().length
  await assert.rejects(f.recorders.start({ onEvent: () => {} }), /speech_unreachable/)
  assert.equal(f.recorded().filter(recording => recording.status === "open" && recording.source === CAPTURE_SOURCE).length, 0)
  assert.equal(f.recorded().length, before + 1, "the refused capture's recording stands closed, with its clocks")
  assert.equal(new Recorders(f.recordings, undefined, undefined, f.memory, f.world, () => "now").offered, false)
  await assert.rejects(new Recorders(f.recordings, undefined, undefined, f.memory, f.world, () => "now").start({ onEvent: () => {} }), /unavailable/)
})
