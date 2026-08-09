import assert from "node:assert/strict"
import test from "node:test"
import { isFault } from "../../core/fault.ts"
import { MAIN, makeRig, testSeed } from "../helpers/rig.ts"
import { ScriptedLlm, contextHas, say, turn } from "../helpers/scripted-llm.ts"

/**
 * THE CLASS: a capability declaration that arrives HALF. The machine used
 * to clip a surface's statement at its wall and publish the remainder as
 * if it were the whole thing — and a live tape paid for it. The web
 * surface grew to 6530 characters, 4000 stood, and the 1632 that described
 * writing a PAGE and a PACKAGE fell off the end. The user asked for a 3D
 * game; the model, holding no words for the act that makes one, spent four
 * passes announcing questions it never asked and burning `echo` calls.
 *
 * A model cannot tell a sentence that ended from one that was cut, so it
 * reads what it has as the whole language. That is why this text is the one
 * place a half-truth is worse than a refusal.
 */

test("a surface's statement stands whole in every window", async () => {
  const llm = new ScriptedLlm([turn([say("read")], contextHas("It draws a CARD exactly where it stands."))])
  const rig = makeRig(llm)
  await rig.machine.start(testSeed())
  const statement = ["web chat surface — attached.", "It draws a CARD exactly where it stands.", "x".repeat(9000)].join(
    "\n",
  )
  rig.machine.announce("web", statement)
  // Every character the surface stated: the tail is where a long statement
  // keeps its rarest vocabulary, and the tail is what a clip takes first.
  assert.deepEqual(rig.machine.environment(), [statement])
  await rig.machine.submit(MAIN, "hello")
  await rig.machine.idle()
  // The scripted turn only fires for a window that carries the statement's
  // TAIL — the part a clip takes first.
  assert.equal(llm.remaining(), 0, "the pass ran over a window carrying the whole statement")
  const window = llm.seen[0]!
  assert.ok(
    window.system.some((entry) => entry.includes("x".repeat(9000))),
    "every character stood, to the last one",
  )
  await rig.machine.stop()
})

test("a statement past the wall is refused whole, and the surface is told why", async () => {
  const rig = makeRig(new ScriptedLlm([]))
  await rig.machine.start(testSeed())
  rig.machine.announce("web", "the short truth")
  let refused: unknown
  try {
    rig.machine.announce("web", "x".repeat(16_001))
  } catch (error) {
    refused = error
  }
  assert.ok(isFault(refused), "the door learns of it; nothing is published behind its back")
  const detail = (refused as { fault: { code: string; detail?: { limit?: number; characters?: number } } }).fault
  assert.equal(detail.code, "surface_statement_too_long")
  assert.equal(detail.detail?.characters, 16_001)
  assert.equal(detail.detail?.limit, 16_000)
  // What stood before still stands: a refused statement is not a detach.
  assert.deepEqual(rig.machine.environment(), ["the short truth"])
  await rig.machine.stop()
})

test("an empty statement detaches the surface instead of standing as nothing", async () => {
  const rig = makeRig(new ScriptedLlm([]))
  await rig.machine.start(testSeed())
  rig.machine.announce("web", "attached")
  assert.deepEqual(rig.machine.environment(), ["attached"])
  rig.machine.announce("web", "")
  assert.deepEqual(rig.machine.environment(), [])
  await rig.machine.stop()
})
