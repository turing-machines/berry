import assert from "node:assert/strict"
import { test } from "node:test"
import { ScriptedModel } from "../adapters/scripted-model.ts"
import { Memory } from "../memory/memory.ts"
import { Clock } from "../world/clock.ts"
import { Peer } from "../world/peer.ts"
import { Processes } from "../world/processes.ts"
import { Tools } from "../world/tool.ts"
import { NamespaceFixture } from "./namespace-fixture.ts"

test("Clock records only the explicitly supplied source", async () => {
  const content = await new Clock({ now: () => new Date("2026-08-24T12:00:00.000Z") }).invoke({})
  assert.deepEqual(content, [{ kind: "json", value: { ok: true, time: "2026-08-24T12:00:00.000Z" } }])
})

test("Peer routes a named endpoint and returns its JSON answer", async () => {
  let reached = ""
  let sent = ""
  const fetcher = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    reached = String(input)
    sent = String(init?.body)
    return Response.json({ accepted: true })
  }
  const content = await new Peer({ alpha: "https://alpha.test/root" }, fetcher as typeof fetch).invoke({ peer: "alpha", message: { text: "hello" } })
  assert.equal(reached, "https://alpha.test/send")
  assert.equal(sent, '{"text":"{\\"text\\":\\"hello\\"}"}')
  assert.deepEqual(content, [{ kind: "json", value: { ok: true, response: { accepted: true } } }])
})

test("Processes give each machine an independent root over shared Memory", async () => {
  const memory = Memory.volatile()
  const model = new ScriptedModel([ScriptedModel.say("one"), ScriptedModel.say("two")])
  const processes = new Processes(memory, model, new Tools([]))
  const first = NamespaceFixture.create(Memory.volatile(), "first")
  const second = NamespaceFixture.create(Memory.volatile(), "second")
  const one = processes.spawn({ bundle: first.bundle(), input: [{ kind: "text", text: "a" }] })
  const two = processes.spawn({ bundle: second.bundle(), input: [{ kind: "text", text: "b" }] })
  await processes.run(one, 1)
  await processes.run(two, 1)
  const list = processes.list()
  assert.equal(list.length, 2)
  assert.notEqual(list[0]?.head, list[1]?.head)
  assert.notEqual(processes.machine(one).registers.tag.value, processes.machine(two).registers.tag.value)
})
