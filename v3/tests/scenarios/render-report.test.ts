import { test } from "node:test"
import assert from "node:assert/strict"
import { once } from "node:events"
import type { AddressInfo } from "node:net"
import { makeServer } from "../../server/http.ts"
import { EventHub } from "../../server/events.ts"
import { ScriptedLlm, contextHas, say, turn } from "../helpers/scripted-llm.ts"
import { MAIN, makeRig, testSeed, walkPath, waitFor } from "../helpers/rig.ts"

/**
 * The loop that ends the model's blindness. The machine answers the half
 * it can judge — a declared fence whose JSON does not parse. The other
 * half only the SURFACE knows: JSON that parses perfectly and still leaves
 * a hole on screen. It travels the same road a user's act does, through
 * the same door, and earns the same turn — so the author reads what
 * happened and repairs it.
 */
test("what a surface could not draw reaches the author and earns a repair turn", async () => {
  const spec = JSON.stringify({
    screen: { components: [{ id: "a", type: "gauge", value: 3 }] },
  })
  const llm = new ScriptedLlm([
    turn([say(`Here it is.\n\n${spec}`)]),
    turn([say("A gauge is not drawn here; I will use text.")], contextHas("interface_undrawn")),
  ])
  const rig = makeRig(llm)
  await rig.machine.start(testSeed())
  await rig.machine.submit(MAIN, "draw me a gauge")
  await waitFor(async () => llm.remaining() === 1, 15_000)
  await rig.machine.idle()

  const written = (await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)).find(
    (entry) => entry.role === "assistant",
  )!

  const server = makeServer(rig.machine, new EventHub(), { root: MAIN, model: "test" })
  server.listen(0)
  await once(server, "listening")
  const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
  try {
    // The surface speaks about a screen through the ONE door it has, and
    // says the other thing it can say: not an act, a fault.
    const said = await fetch(`${base}/heads/${MAIN}/event`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        screen: written.id,
        fault: {
          code: "interface_undrawn",
          detail: { facts: ['component "a" has type "gauge", which this surface does not draw'] },
        },
      }),
    })
    assert.equal(said.status, 200)
    // A body that says neither an act nor a fault is not the surface
    // speaking about a screen at all.
    const empty = await fetch(`${base}/heads/${MAIN}/event`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ screen: written.id }),
    })
    assert.equal(empty.status, 400)
    assert.match(await empty.text(), /fault/)
  } finally {
    server.close()
  }

  await waitFor(async () => llm.remaining() === 0, 15_000)
  await rig.machine.idle()
  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  assert.equal(
    path[path.length - 1]!.text,
    "A gauge is not drawn here; I will use text.",
    "the repair turn happened, with the surface's own words in view",
  )
})
