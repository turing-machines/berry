import assert from "node:assert/strict"
import { test } from "node:test"
import { Clock } from "../world/clock.ts"
import { Peer } from "../world/peer.ts"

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
  const peer = new Peer({ alpha: "https://alpha.test/root" }, fetcher as typeof fetch)
  assert.match(JSON.stringify(peer.definition.parameters), /"message":\{"type":\["null","boolean","number","string","array","object"\]\}/)
  const content = await peer.invoke({ peer: "alpha", message: { text: "hello" } })
  assert.equal(reached, "https://alpha.test/send")
  assert.equal(sent, '{"text":"{\\"text\\":\\"hello\\"}"}')
  assert.deepEqual(content, [{ kind: "json", value: { ok: true, response: { accepted: true } } }])
})
