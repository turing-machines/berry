import { test } from "node:test"
import assert from "node:assert/strict"
import type { Llm, LlmConfig, LlmContext, LlmEvent } from "../../ports/llm.ts"
import type { MachineEvent } from "../../machine/types.ts"
import { MAIN, makeRig, testSeed, waitFor, walkPath } from "../helpers/rig.ts"

/**
 * A pass that reasons before it writes is ALIVE, and says so. The live
 * session: four minutes of a generic spinner with zero accumulated text
 * while a reasoning model thought — a surface that cannot tell thinking
 * from hanging shows the same face for both.
 */
class ThinkingLlm implements Llm {
  async *generate(_config: LlmConfig, _context: LlmContext, _signal: AbortSignal): AsyncIterable<LlmEvent> {
    yield { kind: "reasoning", delta: "weighing the options" }
    yield { kind: "reasoning", delta: " a little more" }
    yield { kind: "text", delta: "here is the answer" }
  }
}

test("reasoning moves the reported phase and never becomes a durable word", async () => {
  const rig = makeRig(new ThinkingLlm())
  await rig.machine.start(testSeed())

  await rig.machine.submit(MAIN, "think first")
  await waitFor(async () => rig.events.some((e: MachineEvent) => e.kind === "committed"), 5000)
  await rig.machine.idle()

  const phases = rig.events
    .filter((e: MachineEvent): e is Extract<MachineEvent, { kind: "status" }> => e.kind === "status")
    .map((e) => e.status)
  // The pass reports thinking BEFORE it reports generating its answer, and
  // says it once per stretch rather than per token.
  assert.deepEqual(phases, ["generating", "thinking", "generating", "idle"])

  // Not one reasoning byte is on the record, and none reached the surface's
  // streamed preview: the answer alone is durable.
  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  const said = path.map((entry) => entry.text).join("\n")
  assert.match(said, /here is the answer/)
  assert.doesNotMatch(said, /weighing the options/)
  const streamed = rig.events
    .filter((e: MachineEvent): e is Extract<MachineEvent, { kind: "text" }> => e.kind === "text")
    .map((e) => e.delta)
    .join("")
  assert.equal(streamed, "here is the answer")
  await rig.machine.stop()
})

test("the streamed register keeps the first written word after a thinking stretch", async () => {
  // The class: the register was cleared by the "generating" REPORT, and
  // that report arrives when the thinking stretch ENDS — one event after
  // the first written word. The word was wiped from what a surface
  // re-seeds from, so a reload mid-pass showed a message with its first
  // syllable missing. The boundary of a pass is known where the pass is
  // started, and nowhere else.
  class SlowThinker implements Llm {
    async *generate(): AsyncIterable<LlmEvent> {
      yield { kind: "reasoning", delta: "weighing" }
      yield { kind: "text", delta: "Hel" }
      // The surface reads the register right here, mid-pass — the only
      // moment it ever matters.
      seen.push(rig.machine.activityOf(MAIN).streamed ?? "")
      yield { kind: "text", delta: "lo!" }
      seen.push(rig.machine.activityOf(MAIN).streamed ?? "")
    }
  }
  const seen: string[] = []
  const rig = makeRig(new SlowThinker() as unknown as Llm)
  await rig.machine.start(testSeed())
  await rig.machine.submit(MAIN, "hello")
  await waitFor(async () => rig.events.some((e: MachineEvent) => e.kind === "committed"), 5000)
  await rig.machine.idle()

  assert.deepEqual(seen, ["Hel", "Hello!"], "the first written word survives the phase report")
  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  assert.equal(path[path.length - 1]!.text, "Hello!", "the record keeps every word too")
})

test("a thinking pass reports how much it has thought, on a heartbeat", async () => {
  // The live class: "thinking…" spun for minutes and the user could not
  // tell a model deep in thought from a connection that died mid-thought.
  // Aliveness is a number that MOVES; a spinner alone is not.
  class LongThinker implements Llm {
    async *generate(): AsyncIterable<LlmEvent> {
      yield { kind: "reasoning", delta: "a".repeat(400) }
      seen.push(rig.machine.activityOf(MAIN).thought ?? 0)
      // Within the heartbeat window: the register keeps counting, the
      // channel stays quiet — a long think costs a handful of events, not
      // one per token.
      yield { kind: "reasoning", delta: "b".repeat(600) }
      quiet.push(rig.events.filter((event) => event.kind === "status" && event.status === "thinking").length)
      yield { kind: "text", delta: "here it is" }
    }
  }
  const seen: number[] = []
  const quiet: number[] = []
  const rig = makeRig(new LongThinker() as unknown as Llm)
  await rig.machine.start(testSeed())
  await rig.machine.submit(MAIN, "think hard")
  await waitFor(async () => rig.events.some((e: MachineEvent) => e.kind === "committed"), 5000)
  await rig.machine.idle()

  assert.deepEqual(seen, [400], "the register mirrors the heartbeat a subscriber has been watching")
  assert.deepEqual(quiet, [1], "one report per stretch, not one per token")
  const reported = rig.events
    .filter((event): event is Extract<MachineEvent, { kind: "status" }> => event.kind === "status")
    .filter((event) => event.status === "thinking")
  assert.deepEqual(reported.map((event) => event.thought), [400])

  // Not one reasoning byte became a word, and the count leaves with the pass.
  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  assert.equal(path[path.length - 1]!.text, "here it is")
  assert.equal(rig.machine.activityOf(MAIN).thought, undefined)
})

test("a pass writing a CALL is alive on the same channel, though it says no word", async () => {
  // The live class: the model was writing a game file into a tool call —
  // kilobytes on the wire, not one text delta — and the surface showed a
  // frozen "generating…" that reads exactly like a dead connection.
  class FileWriter implements Llm {
    async *generate(): AsyncIterable<LlmEvent> {
      yield { kind: "drafting", characters: 4000 }
      seen.push(rig.machine.activityOf(MAIN).produced ?? 0)
      yield { kind: "text", delta: "wrote it" }
    }
  }
  const seen: number[] = []
  const rig = makeRig(new FileWriter() as unknown as Llm)
  await rig.machine.start(testSeed())
  await rig.machine.submit(MAIN, "write me a game")
  await waitFor(async () => rig.events.some((e: MachineEvent) => e.kind === "committed"), 5000)
  await rig.machine.idle()

  assert.deepEqual(seen, [4000], "the bytes of a call are counted where nothing else can see them")
  const reported = rig.events
    .filter((event): event is Extract<MachineEvent, { kind: "status" }> => event.kind === "status")
    .filter((event) => event.status === "generating" && event.produced !== undefined)
  assert.ok(reported.length >= 1, "the channel says a number, not a silence")
  // Not one byte of a call became a word, and the count leaves with the pass.
  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  assert.equal(path[path.length - 1]!.text, "wrote it")
  assert.equal(rig.machine.activityOf(MAIN).produced, undefined)
})
