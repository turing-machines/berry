import assert from "node:assert/strict"
import test from "node:test"
import { once } from "node:events"
import { WebSocket } from "ws"
import type { Address } from "../memory/address.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { exportBundle } from "../memory/bundle.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendContent, appendEvent } from "../processor/record.ts"
import { appendValue } from "../processor/invocation.ts"
import { Machine } from "../machine.ts"
import { World } from "../world/world.ts"
import { BerryServer } from "../server/server.ts"
import { excerpt, Notices, NOTICE_LIMIT } from "../server/notices.ts"
import type { NoticesPage, StatePage, WireConversation } from "../server/wire.ts"

test("a notice excerpt is the words a lock screen shows: markdown gone, one line, bounded at a word", () => {
  assert.equal(excerpt("# Plan\n\nYour **trip** is [ready](https://x.y/z) — see `notes` and ![map](sha256:abc).\n\n```js\ncode()\n```\n- one\n1. two\n> quoted"), "Plan Your trip is ready — see notes and map. one two quoted")
  assert.equal(excerpt("Done: screen:sha256:" + "a".repeat(64) + " shows it"), "Done: shows it")
  assert.equal(excerpt("[Recording 21:37](recording:sha256:" + "b".repeat(12) + ") is summarized"), "Recording 21:37 is summarized")
  const long = excerpt(Array.from({ length: 60 }, (_, index) => `word${index}`).join(" "))
  assert.ok(long.length <= 161 && long.endsWith("…") && !long.includes("word60"), "a long reply is cut at a word with an ellipsis")
  assert.equal(excerpt("   \n\t "), "")
})

test("notices are the root replies after the head a client last saw; an unknown or absent head names none", async () => {
  const memory = volatileMemory()
  const empty = appendValue(memory, {})
  const origin = appendEvent(memory, { kind: "origin", target: empty, argument: empty })
  const read = (address: Address) => memory.get(address)
  const clock = (predecessor: Address, utc: string) => appendEvent(memory, { kind: "observation", predecessor, value: appendValue(memory, { utc }) })
  const asked = appendEvent(memory, { kind: "input", predecessor: origin, content: [{ kind: "text", text: "Plan my weekend" }], contentAddress: appendContent(memory, [{ kind: "text", text: "Plan my weekend" }]) })
  const seen = clock(asked, "2026-09-16T08:00:00.000Z")
  const replied = appendEvent(memory, { kind: "return", predecessor: seen, value: appendContent(memory, [{ kind: "text", text: "**Lisbon** it is. See [the plan](https://example.org/plan)." }]) })
  const observed = clock(replied, "2026-09-16T08:01:00.000Z")
  // Words beside a call are the step's working note: the record says so, and no notice is made of them.
  const note = appendEvent(memory, { kind: "output", predecessor: observed, items: [{ kind: "text", text: "Reddit blocks the fetch. Loading the browser." },
    { kind: "invoke", tool: appendValue(memory, { name: "web_search", description: "Search the web", parameters: { type: "object" } }), argument: appendValue(memory, { query: "Lisbon" }) }] })
  const picture = appendEvent(memory, { kind: "output", predecessor: note, items: [{ kind: "data", address: memory.append(new Uint8Array([1, 2, 3]), []), mediaType: "image/png" }] })
  const silent = appendEvent(memory, { kind: "output", predecessor: picture, items: [{ kind: "text", text: "   " }] })
  const machine = appendEvent(memory, { kind: "return", predecessor: silent, source: "machine", value: appendContent(memory, [{ kind: "text", text: "internal observation" }]) })
  const head = clock(machine, "2026-09-16T08:02:00.000Z")
  const notices = new Notices({ head, read })
  const page = await notices.page(head, seen, true)
  assert.equal(page.head, head.toString())
  assert.equal(page.attended, true)
  assert.deepEqual(page.notices.map(notice => [notice.kind, notice.title, notice.body, notice.time]), [
    ["reply", "Berry", "Lisbon it is. See the plan.", "2026-09-16T08:00:00.000Z"],
    ["reply", "Berry", "Sent a photo", "2026-09-16T08:01:00.000Z"],
  ], "words and a picture reach the person with the admission clock that made them; blank words and the machine's own traffic never do")
  assert.equal(page.notices[0]!.id, replied.toString(), "a notice is addressed by the reply that carries it")
  assert.deepEqual((await notices.page(head, head, false)).notices, [], "nothing after the head itself")
  assert.deepEqual((await notices.page(head, undefined, false)).notices, [], "a first visit starts from now")
  assert.deepEqual((await notices.page(head, appendValue(memory, { stranger: true }), false)).notices, [], "a head off this line names nothing")
  assert.deepEqual((await notices.page(head, replied, false)).notices.map(notice => notice.body), ["Sent a photo"], "only what came after")
  let many = head
  for (let index = 0; index < NOTICE_LIMIT + 3; index++) many = appendEvent(memory, { kind: "return", predecessor: many, value: appendContent(memory, [{ kind: "text", text: `reply ${index}` }]) })
  const bounded = (await new Notices({ head: many, read }).page(many, head, false)).notices
  assert.equal(bounded.length, NOTICE_LIMIT)
  assert.equal(bounded.at(-1)!.body, `reply ${NOTICE_LIMIT + 2}`, "the newest replies stay when the page is full")
})

test("the transport serves notices after a seen head and knows whether anyone is looking through the events wire", async t => {
  const memory = volatileMemory()
  const instructions = memory.append(new TextEncoder().encode("You are Berry."), [])
  const target = memory.append(contextDescriptorData({ name: "root", description: "root", parameters: { type: "object" } }, 0), [instructions])
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 8192, model: () => ({ generate: async () => (
    { items: [{ kind: "text" as const, text: "Your **trip** is ready: [Lisbon](https://example.org) in October." }], finishReason: "stop" as const }
  ) }) })
  await machine.start(exportBundle(memory, target), appendValue(memory, {}))
  const world = new World(machine, { maxSteps: 4 })
  const server = new BerryServer({ world })
  t.after(async () => { await server.close(); await world.shutdown() })
  await server.listen(0)
  const base = `http://127.0.0.1:${server.address()!.port}`
  const state = async () => (await (await fetch(`${base}/state`)).json()) as StatePage
  const settled = async () => { for (let n = 0; n < 200; n++) { if (!(await state()).busy) return; await new Promise(resolve => setTimeout(resolve, 10)) } throw new Error("the machine did not settle") }
  await settled()
  const before = (await state()).head
  const empty = (await (await fetch(`${base}/notices`)).json()) as NoticesPage
  assert.deepEqual(empty, { head: before, attended: false, notices: [] }, "nobody connected, nothing seen")
  const wire = new WebSocket(`${base.replace("http", "ws")}/events`)
  await once(wire, "open")
  wire.send(JSON.stringify({ attention: true }))
  for (let n = 0; n < 100 && !((await (await fetch(`${base}/notices`)).json()) as NoticesPage).attended; n++) await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(((await (await fetch(`${base}/notices`)).json()) as NoticesPage).attended, true, "a client with the person's attention is counted")
  wire.send(JSON.stringify({ attention: false }))
  for (let n = 0; n < 100 && ((await (await fetch(`${base}/notices`)).json()) as NoticesPage).attended; n++) await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(((await (await fetch(`${base}/notices`)).json()) as NoticesPage).attended, false)
  const sent = await fetch(`${base}/send`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: [{ kind: "text", text: "Plan my weekend" }] }) })
  assert.equal(sent.status, 202)
  await settled()
  const conversation = (await (await fetch(`${base}/conversation`)).json()) as WireConversation
  assert.equal(conversation.messages.at(-1)?.role, "assistant")
  const page = (await (await fetch(`${base}/notices?since=${before}`)).json()) as NoticesPage
  assert.equal(page.head, (await state()).head)
  assert.deepEqual(page.notices.map(notice => [notice.kind, notice.title, notice.body]), [["reply", "Berry", "Your trip is ready: Lisbon in October."]])
  assert.equal(page.notices[0]!.id, conversation.messages.at(-1)!.id, "the notice is the reply the feed shows")
  assert.deepEqual(((await (await fetch(`${base}/notices?since=${page.head}`)).json()) as NoticesPage).notices, [], "seen up to the head, nothing to say")
  assert.equal((await fetch(`${base}/notices?since=not-an-address`)).status, 400)
  const closed = once(wire, "close")
  wire.send(JSON.stringify({ shout: "anything else" }))
  const [code] = await closed
  assert.equal(code, 1008, "the wakeup wire accepts attention and nothing else")
  assert.equal(((await (await fetch(`${base}/notices`)).json()) as NoticesPage).attended, false, "a closed socket no longer counts")
})
