import { test } from "node:test"
import assert from "node:assert/strict"
import { fault } from "../../core/fault.ts"
import type { Llm, LlmConfig, LlmContext, LlmEvent } from "../../ports/llm.ts"
import type { MachineEvent } from "../../machine/types.ts"
import { MAIN, makeRig, testSeed, waitFor, walkPath } from "../helpers/rig.ts"

/**
 * Accepted input is answered input. The live tape: one pass died on a
 * provider error, the scheduler broke its loop, and the user's message
 * stood in the queue forever while the machine reported itself idle.
 */
class FailingLlm implements Llm {
  private failures: number
  readonly attempts: string[] = []

  constructor(failures: number) {
    this.failures = failures
  }

  async *generate(_config: LlmConfig, _context: LlmContext, _signal: AbortSignal): AsyncIterable<LlmEvent> {
    this.attempts.push("pass")
    if (this.failures > 0) {
      this.failures -= 1
      throw new Error("provider unavailable")
    }
    yield { kind: "text", delta: "answered at last" }
  }
}

test("a Step that dies on a transient error is retried while its input stays queued", async () => {
  const llm = new FailingLlm(2)
  const rig = makeRig(llm, undefined, testSeed(), undefined, { retryBaseMs: 20 })
  await rig.machine.start(testSeed())

  await rig.machine.submit(MAIN, "answer me")
  // No further ingress, no further wake: only the retry can settle this.
  await waitFor(async () => llm.attempts.length >= 3, 10_000)
  await waitFor(async () => (await rig.machine.head(MAIN))!.inputQueue.length === 0, 10_000)
  await rig.machine.idle()

  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  assert.equal(path[path.length - 1]!.text, "answered at last")
  await rig.machine.stop()
})

test("a failure with an empty queue stays quiet: only queued input arms a retry", async () => {
  const llm = new FailingLlm(1)
  const rig = makeRig(llm, undefined, testSeed(), undefined, { retryBaseMs: 20 })
  await rig.machine.start(testSeed())

  // Wake a Head that owes nothing; the pass fails and must not spin.
  rig.machine.wake(MAIN)
  await waitFor(async () => llm.attempts.length >= 1, 5000)
  await new Promise((resolve) => setTimeout(resolve, 200))
  await rig.machine.idle()
  assert.equal(llm.attempts.length, 1, "an empty queue never arms a retry")
  await rig.machine.stop()
})

/**
 * The live class this kills, read straight off a tape: the model ran a
 * command, the result settled ok — and the next pass came back EMPTY. The
 * machine read that as "nothing to do", put the Head to sleep, and the
 * user waited for a game that nobody was coming to make. An empty pass is
 * not a lawful ending: the work that woke the Head still stands.
 */
class EmptyThenAnswer implements Llm {
  attempts = 0
  async *generate(): AsyncIterable<LlmEvent> {
    this.attempts += 1
    if (this.attempts === 1) {
      yield { kind: "text", delta: "checking the workspace" }
      yield { kind: "tool_call", tool: "sys_ref", input: { name: "note/one" } }
      return
    }
    // The continuation after the result: nothing at all, twice over.
    if (this.attempts <= 3) return
    yield { kind: "text", delta: "here is the game" }
  }
}

test("a pass that produced NOTHING is a failure the machine comes back for", async () => {
  const llm = new EmptyThenAnswer()
  const rig = makeRig(llm, undefined, testSeed(), undefined, { retryBaseMs: 20 })
  await rig.machine.start(testSeed())

  await rig.machine.submit(MAIN, "make me a game")
  // The queue empties as soon as the first pass lands its input: only the
  // retry ladder can carry this to an answer.
  await waitFor(async () => {
    const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
    return path[path.length - 1]!.text === "here is the game"
  }, 10_000)
  await rig.machine.idle()

  assert.ok(llm.attempts >= 4, `the empty passes were retried, saw ${String(llm.attempts)} attempts`)
  // The silence was never silent: each empty pass said so where a surface
  // can show it.
  const faults = rig.events.filter(
    (event: MachineEvent) => event.kind === "fault" && event.fault.code === "llm_empty_output",
  )
  assert.ok(faults.length >= 2, "an empty completion is reported, not swallowed")
  // And nothing empty reached the record: the tape holds acts, not silences.
  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  assert.ok(!path.some((entry) => entry.role === "assistant" && entry.text === ""))
  await rig.machine.stop()
})

test("a second failure over the same window changes it: the fault becomes input", async () => {
  // THE CLASS, off a live tape: a model reasoned for five minutes and
  // produced nothing, the pass failed on the thinking wall, and the machine
  // ran the IDENTICAL window again — which could only end the identical
  // way, for another five minutes, while the user watched a spinner. A
  // retry over an unchanged window is a repetition. The first failure is a
  // hiccup and costs only a delay; from the second, the machine states what
  // happened where the model reads it, so the next pass is a different one.
  const seen: LlmContext[] = []
  const llm: Llm = {
    // eslint-disable-next-line require-yield
    async *generate(_config: LlmConfig, context: LlmContext): AsyncIterable<LlmEvent> {
      seen.push(context)
      if (seen.length <= 2) throw new Error("the provider kept reasoning without producing any output")
      yield { kind: "text", delta: "smaller step" }
    },
  }
  const rig = makeRig(llm, undefined, testSeed(), undefined, { retryBaseMs: 20 })
  await rig.machine.start(testSeed())
  await rig.machine.submit(MAIN, "make a 3d game")
  await waitFor(async () => seen.length >= 3, 10_000)
  await rig.machine.idle()

  const asText = (context: LlmContext): string =>
    context.messages
      .flatMap((message) => ("parts" in message ? message.parts : []))
      .map((part) => (part.kind === "text" ? part.text : part.kind === "json" ? JSON.stringify(part.value) : ""))
      .join("\n")
  // The first retry is a plain one: nothing had proven itself repeatable.
  assert.equal(asText(seen[1]!).includes("the pass before this one died"), false)
  // The second carries the fault the machine could not go on hiding.
  const taught = asText(seen[2]!)
  assert.match(taught, /the pass before this one died without settling anything/)
  assert.match(taught, /take a SMALLER first step/)
  assert.match(taught, /your input is still standing unanswered/)
  await rig.machine.stop()
})

test("a window-determined failure is taught from the FIRST: no silent rerun of a rumination", async () => {
  // THE CLASS, off a live tape: the thinking wall stopped a stream that was
  // ALIVE and producing nothing — a failure the window itself determines —
  // and the ladder's silent first retry ran the identical window into the
  // identical wall (39.8k then 39.6k reasoned characters, 135 seconds paid
  // twice). The wire's one silent retry absorbs a wire hiccup; it must not
  // be extended to a failure that can only repeat.
  const seen: LlmContext[] = []
  const llm: Llm = {
    // eslint-disable-next-line require-yield
    async *generate(_config: LlmConfig, context: LlmContext): AsyncIterable<LlmEvent> {
      seen.push(context)
      if (seen.length === 1) {
        throw fault("llm_no_progress", { thinkingLimitMs: 10, detail: "the stream stayed alive without producing any output" })
      }
      yield { kind: "text", delta: "a smaller step, settled" }
    },
  }
  const rig = makeRig(llm, undefined, testSeed(), undefined, { retryBaseMs: 20 })
  await rig.machine.start(testSeed())
  await rig.machine.submit(MAIN, "make a 3d game")
  await waitFor(async () => seen.length >= 2, 10_000)
  await rig.machine.idle()

  const asText = (context: LlmContext): string =>
    context.messages
      .flatMap((message) => ("parts" in message ? message.parts : []))
      .map((part) => (part.kind === "text" ? part.text : part.kind === "json" ? JSON.stringify(part.value) : ""))
      .join("\n")
  // The SECOND attempt already reads the lesson — no bare rerun happened —
  // and the observed line is true for this case: nothing ran twice yet.
  const taught = asText(seen[1]!)
  assert.match(taught, /llm_no_progress/)
  assert.match(taught, /stayed alive without settling anything/)
  assert.match(taught, /rerunning the same window unchanged could only end the same way/)
  assert.match(taught, /take a SMALLER first step/)
  assert.equal(seen.length, 2, "one failure, one taught attempt, settled")
  await rig.machine.stop()
})
