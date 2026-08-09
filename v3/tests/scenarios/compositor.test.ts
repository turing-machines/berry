import { test } from "node:test"
import assert from "node:assert/strict"
import { once } from "node:events"
import type { AddressInfo } from "node:net"
import { makeServer } from "../../server/http.ts"
import { EventHub } from "../../server/events.ts"
import { ScriptedLlm, call, contextHas, say, turn } from "../helpers/scripted-llm.ts"
import { MAIN, makeRig, testSeed, waitFor } from "../helpers/rig.ts"

/**
 * A machine is not one conversation. Calls fork Heads, daemons live on
 * their own, and each carries its own trajectory and its own face. The
 * compositor reads them as a LIST — what each is doing and what it wears —
 * and every Head is one read away from standing in front.
 *
 * The list is cheap by construction: the face it reports is the PIN, one
 * ref read, so listing many Heads never walks many trajectories. The
 * default face stays derived on the surface that already holds the page.
 */
test("every Head is listed with what it is doing and the face it wears", async () => {
  const llm = new ScriptedLlm([
    turn([
      say("You are a helper. Answer in one line."),
      call("sys_ref", { name: "prompt/helper" }),
      call("sys_run", { at: { ref: "prompt/helper" }, input: { block: "SELF" }, name: "helper" }),
    ]),
    // The forked Head's own pass, on its own trajectory.
    turn([say("hello from the helper")], contextHas('You are head "helper"')),
    turn([say("The helper is running.")], contextHas("helper")),
  ])
  const rig = makeRig(llm)
  await rig.machine.start(testSeed())
  const inputId = await rig.machine.submit(MAIN, "fork a helper")
  // The scripted call names the real block the fork is handed.
  const scripted = llm as unknown as { turns: { events: { tool?: string; input?: { [k: string]: unknown } }[] }[] }
  const forkCall = scripted.turns[0]!.events.find((event) => event.tool === "sys_run")!
  forkCall.input!["input"] = { block: inputId }

  await waitFor(async () => llm.remaining() <= 1, 15_000)
  await rig.machine.idle()

  const server = makeServer(rig.machine, new EventHub(), { root: MAIN, model: "test" })
  server.listen(0)
  await once(server, "listening")
  const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
  try {
    const heads = (await (await fetch(`${base}/heads`)).json()) as readonly {
      name: string
      status: string
      queued: number
      activity: { busy: boolean }
      face?: string
    }[]
    const names = heads.map((head) => head.name)
    assert.ok(names.includes(MAIN), "the root Head is listed")
    assert.ok(names.length > 1, `a forked Head is listed too, saw: ${names.join(",")}`)
    for (const head of heads) {
      assert.equal(typeof head.status, "string")
      assert.equal(typeof head.queued, "number")
      // The list MIRRORS the machine and claims nothing of its own: every
      // pass has settled, so no Head may report itself busy, and no face
      // is pinned in this run, so none may be named.
      assert.equal(head.activity.busy, false, `${head.name} claimed to be busy while the machine is idle`)
      assert.equal(head.face, undefined)
    }

    // Any listed Head is one read away from standing in front: its page
    // reads exactly like the root's, with its own trajectory.
    const other = heads.find((head) => head.name !== MAIN)!
    const page = (await (await fetch(`${base}/heads/${encodeURIComponent(other.name)}`)).json()) as {
      head: { name: string }
      trajectory: unknown[]
    }
    assert.equal(page.head.name, other.name)
    assert.ok(page.trajectory.length > 0, "a forked Head has a trajectory of its own")
  } finally {
    server.close()
  }
})
