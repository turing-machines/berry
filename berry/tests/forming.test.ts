import assert from "node:assert/strict"
import test from "node:test"
import { once } from "node:events"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { WebSocket } from "ws"
import { BerryServer, Composition, ModelCatalog } from "../public.ts"
import { GenerationActivity, type SessionProgress } from "../composition/generation-activity.ts"
import { formingMessage, partialArgs, sessionForming, withForming } from "../clients/app/src/forming.ts"
import { feedRows, streamRows, workStatus } from "../clients/app/src/feed-rows.ts"
import type { WireConversation, WireGenerating, WireSession } from "../server/wire.ts"

test("a forming call is told at once, its growth at a bounded pace, and its end whatever the end", () => {
  let now = 0
  const activity = new GenerationActivity(() => now, 500)
  const told: SessionProgress[] = []
  const stop = activity.subscribe(progress => { told.push(progress); throw new Error("a watcher's fault is its own") })
  const call = (chars: number) => ({ thinking: 9, calls: [{ tool: "write_file", chars, head: "{" }] })
  activity.report("task", "observation", { thinking: 4, calls: [] })
  activity.report("task", "observation", { thinking: 9, calls: [] })
  assert.equal(told.length, 1, "the same thing growing is not told again within the pace")
  activity.report("task", "observation", call(0))
  assert.equal(told.length, 2, "a call that appears is told at once")
  for (const chars of [10, 20, 30]) activity.report("task", "observation", call(chars))
  assert.equal(told.length, 2)
  assert.deepEqual(activity.current(), [{ session: "task", at: "observation", ...call(30) }], "a watcher that arrives reads what stands, the newest")
  now = 600
  activity.report("task", "observation", call(40))
  assert.deepEqual(told.at(-1), { session: "task", at: "observation", ...call(40) })
  activity.report("chat", "chat-observation", { thinking: 1, calls: [] })
  activity.done("task"); activity.done("task")
  assert.deepEqual(told.at(-1), { session: "task", at: "observation", done: true })
  assert.equal(told.filter(progress => "done" in progress).length, 1, "an end is told once")
  assert.deepEqual(activity.current().map(progress => progress.session), ["chat"])
  stop()
  activity.done("chat")
  assert.equal(told.length, 5)
})

test("the fields of an argument that have come whole are read from its head, a string still open left out, whatever the tool", () => {
  assert.deepEqual(partialArgs('{"path":"site/index.html","content":"<!doctype html><title>Ne'), { path: "site/index.html" })
  assert.deepEqual(partialArgs('{"query": "ferry times \\"tonight\\"", "limit": 5, "fresh": true, "note": null}'), { query: 'ferry times "tonight"', limit: 5, fresh: true, note: null })
  assert.deepEqual(partialArgs('{"command":"ls -la /wor'), {})
  assert.deepEqual(partialArgs('{"limit": 12'), {}, "a number not yet closed may still grow")
  assert.deepEqual(partialArgs(""), {})
})

test("the step being made stands at the conversation's end in the shape it will land in, and every reader of the conversation shows it by its one rule", () => {
  const messages: WireConversation["messages"] = [{ id: "1", role: "user", content: [{ kind: "text", text: "Make the site" }], time: "2026-09-20T10:00:00.000Z" }]
  const generating: WireGenerating = { kind: "generating", session: "abc", at: "observation", root: false, thinking: 120,
    calls: [{ tool: "write_file", chars: 13_312, head: '{"path":"site/index.html","content":"<!doctype' }] }
  const conversation = withForming({ head: "h", addresses: [], messages }, generating)!
  assert.equal(conversation.messages.length, 2)
  const rows = streamRows(conversation.messages, true, new Date("2026-09-20T12:00:00Z"))
  assert.deepEqual(rows.at(-1), { kind: "call", id: "observation:0", text: "Wrote site/index.html", detail: "Preparing… 13.0 KB", state: "running" }, "the call streams with its arguments and spinner")
  assert.equal(rows.some(row => row.kind === "note"), false, "prose cannot enter the feed before admission")
  assert.equal(workStatus(conversation.messages, true), "Saving…", "the pill names the activity by the tool, as for a call that runs")
  assert.equal(feedRows(conversation.messages, new Date("2026-09-20T12:00:00Z")).filter(row => row.kind === "message").length, 1, "the chat's feed shows none of the work, as ever")
  const unknown = withForming({ messages }, { ...generating, calls: [{ tool: "brand_new_tool", chars: 3, head: "{" }] })!
  assert.deepEqual(streamRows(unknown.messages, true).at(-1), { kind: "call", id: "observation:0", text: "Used brand new tool", detail: "Preparing… 3 bytes", state: "running" }, "a tool nobody named here reads as any tool does")
  assert.equal(formingMessage({ kind: "generating", session: "abc", at: "observation", root: true, thinking: 40, calls: [] }), undefined, "reasoning and words alone make no step: the typing bubble and Thinking… stand")
  assert.equal(formingMessage({ kind: "generating", session: "abc", at: "observation", root: true, done: true }), undefined)
  assert.equal(withForming(undefined, generating), undefined)
  const session = { sessid: "abc", status: "ready", busy: true } as unknown as WireSession
  assert.equal(sessionForming(session, generating).doing, "calling write_file")
  assert.equal(sessionForming(session, undefined), session)
  for (const stopped of [{ ...session, busy: false }, { ...session, status: "terminal" as const }]) assert.equal(sessionForming(stopped, generating), stopped, "a delayed progress event cannot resurrect running state")
  const ended = { ...generating, done: true as const }
  assert.equal(withForming({ messages }, ended)!.messages.length, 2, "provider completion cannot erase an uncommitted draft")
  const committed: WireConversation = { head: "next", addresses: [], settled: [generating.at], messages: [...messages, {
    id: "output", at: generating.at, role: "assistant", content: [{ kind: "text", text: "Writing the page now." }],
    calls: [{ id: "output:0", tool: "write_file", args: { path: "site/index.html", content: "finished" } }],
  }] }
  assert.equal(withForming(committed, ended), committed, "the recorded generation acknowledges its draft")
  const admitted = streamRows(committed.messages, true)
  assert.deepEqual(admitted.filter(row => row.kind === "call").map(row => row.id), rows.filter(row => row.kind === "call").map(row => row.id), "admission preserves call identities and expansion state")
  assert.deepEqual(admitted.find(row => row.kind === "note"), { kind: "note", id: "observation:note", text: "Writing the page now." }, "the admitted note appears once and stays in history")
})

test("the events socket carries what the chat's generation is making, whole in the word, and its end; a watcher that arrives in the middle reads what stands", async t => {
  const root = mkdtempSync(join(tmpdir(), "berry-forming-"))
  let release: () => void = () => {}
  const held = new Promise<void>(resolve => { release = resolve })
  const catalog = ModelCatalog.fromText("providers:\n  test: { protocol: openai, auth_env: UNUSED }\nmodels:\n  test: { provider: test, wire: test, max_output: 128 }\n")
  const runtime = new Composition({ environment: { BERRY_DIR: join(root, "state"), BERRY_WORKSPACE: join(root, "workspace"), BERRY_MODEL: "test", BERRY_COMPUTER_UNSAFE: "1", LOG: "off" }, catalog,
    models: { create: () => ({ generate: async (_context, _signal, options) => {
      options?.progress?.({ thinking: 12, calls: [{ tool: "write_file", chars: 2048, head: '{"path":"a.html","content":"<' }] })
      await held
      return { items: [{ kind: "text", text: "Done." }], finishReason: "stop" }
    } }) } })
  await runtime.ready
  const server = new BerryServer({ runtime })
  t.after(async () => { release(); await runtime.shutdown(); await server.close(); rmSync(root, { recursive: true, force: true }) })
  await server.listen(0)
  const words = (socket: WebSocket): WireGenerating[] => {
    const heard: WireGenerating[] = []
    socket.on("message", data => { const value = JSON.parse(String(data)) as WireGenerating; if (value.kind === "generating") heard.push(value) })
    return heard
  }
  const early = new WebSocket(`ws://127.0.0.1:${server.address()!.port}/events`)
  const earlyHeard = words(early)
  await once(early, "open")
  const running = runtime.world.input([{ kind: "text", text: "Make the page" }])
  for (let attempt = 0; earlyHeard.length === 0; attempt++) { if (attempt > 200) throw new Error("no word of the generation came"); await new Promise(resolve => setTimeout(resolve, 10)) }
  const late = new WebSocket(`ws://127.0.0.1:${server.address()!.port}/events`)
  const lateHeard = words(late)
  await once(late, "open")
  for (let attempt = 0; lateHeard.length === 0; attempt++) { if (attempt > 200) throw new Error("a late watcher was told nothing"); await new Promise(resolve => setTimeout(resolve, 10)) }
  t.after(() => { early.terminate(); late.terminate() })
  const making = { kind: "generating", root: true, thinking: 12, calls: [{ tool: "write_file", chars: 2048, head: '{"path":"a.html","content":"<' }] }
  const { session, at, ...first } = earlyHeard[0]!
  assert.match(at, /^[a-f0-9]{64}$/)
  assert.deepEqual(first, making)
  assert.deepEqual(lateHeard[0], { ...making, session, at })
  release()
  await running
  for (let attempt = 0; earlyHeard.at(-1)?.done !== true; attempt++) { if (attempt > 200) throw new Error("the end was not told"); await new Promise(resolve => setTimeout(resolve, 10)) }
  assert.deepEqual(earlyHeard.at(-1), { kind: "generating", session, at, root: true, done: true })
  const conversation = await fetch(`http://127.0.0.1:${server.address()!.port}/conversation`).then(response => response.json()) as WireConversation
  assert.ok(conversation.settled?.includes(at), "the persisted outcome acknowledges the exact streamed generation")
})
