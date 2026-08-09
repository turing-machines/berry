import { test } from "node:test"
import assert from "node:assert/strict"
import type { LlmEvent } from "../../ports/llm.ts"
import { ScriptedLlm, call, say, turn } from "../helpers/scripted-llm.ts"
import { MAIN, makeRig, testSeed, walkPath, waitFor } from "../helpers/rig.ts"

/**
 * THE CLASS: a continuation that starts without what the model reasoned.
 * The live tape (2026-08-09): the model reasoned a plan, announced an ask,
 * emitted a probe call — and the continuation window held only its 95
 * visible characters, so it re-derived everything from scratch (26k
 * reasoning tokens) and contradicted its own announced ask. The law: what
 * a pass reasoned rides back with the batch it reasoned it for, in
 * runtime memory only — the tape never carries a reasoning byte.
 */
const CARRY = { reasoning_details: [{ type: "reasoning.text", text: "PLAN-BYTES-NEVER-DURABLE" }] }

test("the continuation window returns the pass's carry on its own call, and the record never sees it", async () => {
  const llm = new ScriptedLlm([
    turn([
      { kind: "reasoning", delta: "weighing the plan" } as LlmEvent,
      say("naming my note"),
      { kind: "carry", value: CARRY } as LlmEvent,
      call("sys_ref", { name: "note/plan" }),
    ]),
    turn([say("done, per the plan")]),
  ])
  const rig = makeRig(llm)
  await rig.machine.start(testSeed())

  await rig.machine.submit(MAIN, "make something")
  await waitFor(async () => llm.remaining() === 0)
  await rig.machine.idle()

  // The continuation pass got its own reasoning back, keyed to the very
  // call block the window shows.
  const continuation = llm.seen.find((context) =>
    context.messages.some((message) => message.role === "tool_result"),
  )
  assert.ok(continuation, "the call must schedule a continuation pass")
  const batch = continuation!.messages.find((message) => message.role === "tool_call")
  assert.ok(batch, "the continuation window shows the settled call")
  assert.deepEqual(
    (batch as { carry?: unknown }).carry,
    CARRY,
    "the pass's carry rides the recomposed window back to the adapter",
  )

  // And not one carried byte is durable: the tape holds acts, not thoughts.
  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  const record = JSON.stringify(path.map((entry) => entry.payload))
  assert.doesNotMatch(record, /PLAN-BYTES-NEVER-DURABLE/)
  assert.doesNotMatch(record, /weighing the plan/)
  assert.match(record, /done, per the plan/)
})

test("a pass without calls leaves no carry behind for later windows", async () => {
  const llm = new ScriptedLlm([
    turn([say("plain answer"), { kind: "carry", value: { reasoning: "stray" } } as LlmEvent]),
    turn([say("second answer")]),
  ])
  const rig = makeRig(llm)
  await rig.machine.start(testSeed())

  await rig.machine.submit(MAIN, "first")
  await waitFor(async () => llm.remaining() === 1)
  await rig.machine.idle()
  await rig.machine.submit(MAIN, "second")
  await waitFor(async () => llm.remaining() === 0)
  await rig.machine.idle()

  // No call was minted, so there is nothing to key the carry to: the next
  // window shows plain messages with no reasoning riding anywhere.
  const last = llm.seen[llm.seen.length - 1]!
  assert.ok(last.messages.every((message) => message.role !== "tool_call" || message.carry === undefined))
  assert.ok(!JSON.stringify(last.messages).includes("stray"))
})
