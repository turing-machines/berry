import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import type { LlmContext } from "../../ports/llm.ts"
import { headNameFrom, refNameFrom } from "../../core/names.ts"
import { ScriptedLlm, call, contextHas, say, turn } from "../helpers/scripted-llm.ts"
import { Machine } from "../../machine/machine.ts"
import { MAIN, makeRig, testSeed, walkPath, waitFor } from "../helpers/rig.ts"

test("boot seeds the root Head; a submitted message lands and the reply settles as one assistant block", async () => {
  const llm = new ScriptedLlm([turn([say("Hello! I am alive.")])])
  const rig = makeRig(llm)
  await rig.machine.start(testSeed())

  const head = await rig.machine.head(MAIN)
  assert.ok(head, "boot must create the root head")
  assert.equal(head!.status, "open")

  await rig.machine.submit(MAIN, "hello?")
  await waitFor(async () => {
    const state = await rig.machine.head(MAIN)
    return state !== undefined && state.inputQueue.length === 0 && llm.remaining() === 0
  })
  await rig.machine.idle()

  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  const tail = path.slice(-2)
  assert.equal(tail[0]!.role, "user")
  assert.equal(tail[1]!.role, "assistant")
  assert.equal(tail[1]!.text, "Hello! I am alive.")
})

test("emit, sys_ref by default target, sys_bind prefix at the ref: the next pass sees the standing prompt", async () => {
  const llm = new ScriptedLlm([
    turn([
      say("Always answer in haiku."),
      call("sys_ref", { name: "prompt/style" }),
      call("sys_bind", { key: "prefix/style", at: { ref: "prompt/style" } }),
    ]),
    turn([say("ok")], contextHas("binding prefix/style set")),
    turn([say("moss on the stone sleeps")], contextHas("write me something")),
  ])
  const rig = makeRig(llm)
  await rig.machine.start(testSeed())

  await rig.machine.submit(MAIN, "set your style")
  await waitFor(async () => llm.remaining() <= 2)
  await rig.machine.idle()

  const applied = await rig.records.getRef(await rig.records.snapshot(), refNameFrom("prompt/style"))
  assert.ok(applied, "sys_ref result must apply the durable name")

  await rig.machine.submit(MAIN, "write me something")
  await waitFor(async () => llm.remaining() === 0)
  await rig.machine.idle()

  const last = llm.seen[llm.seen.length - 1]!
  assert.ok(
    last.system.some((s) => s.includes("Always answer in haiku.")),
    "prefix binding must project the referenced content as standing system text",
  )
})

test("an unknown tool is rejected with targets: null and settles with its exact admission fault", async () => {
  const llm = new ScriptedLlm([
    turn([call("does_not_exist", { x: 1 })]),
    turn([say("understood")]),
  ])
  const rig = makeRig(llm)
  await rig.machine.start(testSeed())

  await rig.machine.submit(MAIN, "try a tool")
  await waitFor(async () => llm.remaining() === 0)
  await rig.machine.idle()

  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  const callEntry = path.find((e) => e.role === "tool_call" && e.text === "does_not_exist")
  assert.ok(callEntry)
  const callPayload = callEntry!.payload as { [k: string]: JsonValue }
  assert.equal(callPayload["targets"], null)
  const resultEntry = path.find(
    (e) =>
      e.role === "tool_result" &&
      (e.payload as { [k: string]: JsonValue })["call"] === callEntry!.id,
  )
  assert.ok(resultEntry)
  const resultPayload = resultEntry!.payload as { [k: string]: JsonValue }
  const storedFault = resultPayload["fault"] as { [k: string]: JsonValue }
  assert.equal(storedFault["code"], "tool_unknown")
})

test("sys_run forks a named Head with inherited bindings and an empty window; sys_send routes the reply back", async () => {
  const llm = new ScriptedLlm([
    // Root: emit the entry prompt, name it, run it with an input, all in one output (§5).
    turn([
      say("You are a poet. Reply to every input with one short line of verse."),
      call("sys_ref", { name: "prompt/poet" }),
      call("sys_run", { at: { ref: "prompt/poet" }, input: { block: "SELF" }, name: "poet" }),
    ]),
    // The spawned head: sees its note and the input, replies via sys_send.
    turn(
      [say("the reed bends, unbroken"), call("sys_send", { to: "main" })],
      contextHas('You are head "poet"'),
    ),
    // Poet continuation after its sys_send result.
    turn([], contextHas("enqueued on main")),
    // Root receives the delivery.
    turn([say("received the verse")], contextHas("the reed bends, unbroken")),
  ])
  const rig = makeRig(llm)
  await rig.machine.start(testSeed())

  // Seed an input block to hand to the new head: reuse the submitted message.
  const inputId = await rig.machine.submit(MAIN, "spawn the poet")
  // Patch the scripted call to reference the real block id.
  const patched = llm as unknown as { turns: ({ events: unknown } | undefined)[] }
  const first = patched.turns[0] as { events: { kind: string; tool?: string; input?: { [k: string]: JsonValue } }[] }
  const runCall = first.events.find((e) => e.tool === "sys_run")!
  ;(runCall.input as { [k: string]: JsonValue })["input"] = { block: inputId }

  await waitFor(async () => llm.remaining() <= 1, 8000)
  await waitFor(async () => {
    const state = await rig.machine.head(MAIN)
    return state !== undefined && state.inputQueue.length === 0 && llm.remaining() === 0
  }, 8000)
  await rig.machine.idle()

  const poet = await rig.machine.head(headNameFrom("poet"))
  assert.ok(poet, "sys_run must create the named head")

  const poetPath = await walkPath(rig.records, poet!.tip)
  assert.ok(
    poetPath.some((e) => e.role === "system" && e.text.includes('You are head "poet"')),
    "the machine note must name the head at the point of use",
  )

  const mainPath = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  assert.equal(mainPath[mainPath.length - 1]!.text, "received the verse")
})

test("an LLM-backed user tool runs on a temporary Head, merges its tip into the result and closes it", async () => {
  const llm = new ScriptedLlm([
    // Root: declare the tool by emitting its implementation and binding it.
    turn([
      say("You are the echo tool. Answer with exactly the text field of the input JSON."),
      call("sys_ref", { name: "code/echo" }),
      call("sys_bind", {
        key: "tools/echo",
        value: { description: "echo the text field", input: { type: "object" } },
        at: { ref: "code/echo" },
      }),
    ]),
    turn([say("tool ready")], contextHas("binding tools/echo set")),
    // Root invokes it.
    turn([call("echo", { text: "resonance" })], contextHas("use your tool")),
    // The callee sees the JSON input on its temporary head.
    turn([say("resonance")], (ctx) =>
      ctx.messages.some(
        (m) => m.role === "user" && m.parts.some((p) => p.kind === "json" && JSON.stringify(p.value).includes("resonance")),
      ),
    ),
    // Root continuation after the tool result.
    turn([say("echo says: resonance")], contextHas('"status":"ok"')),
  ])
  const rig = makeRig(llm)
  await rig.machine.start(testSeed())

  await rig.machine.submit(MAIN, "make an echo tool")
  await waitFor(async () => llm.remaining() <= 3)
  await rig.machine.idle()
  await rig.machine.submit(MAIN, "use your tool: echo resonance")
  await waitFor(async () => llm.remaining() === 0, 8000)
  await rig.machine.idle()

  const mainPath = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  assert.equal(mainPath[mainPath.length - 1]!.text, "echo says: resonance")

  // The temporary head exists, is closed, and its name derives from the call.
  const toolCall = mainPath.filter((e) => e.role === "tool_call" && e.text === "echo").pop()!
  const temp = await rig.machine.head(headNameFrom(`tool/${toolCall.id.slice("sha256:".length)}`))
  assert.ok(temp, "the temporary head must exist")
  assert.equal(temp!.status, "closed")
})

test("compaction: summary + prefix + window/after removes the past from Window while keeping it in Prefix", async () => {
  const llm = new ScriptedLlm([
    turn([say("The users name is Ada. Their project is a garden planner.")], contextHas("remember this")),
    turn(
      [
        say("SUMMARY: Ada builds a garden planner."),
        call("sys_ref", { name: "memory/current" }),
        call("sys_bind", { key: "prefix/memory", at: { ref: "memory/current" } }),
        call("sys_bind", { key: "window/after", at: { ref: "memory/current" } }),
      ],
      contextHas("compact now"),
    ),
    // The window/after pair itself is machinery and leaves Window; the
    // sibling prefix binding's ack marks the continuation.
    turn([say("compacted")], contextHas("binding prefix/memory set")),
    turn([say("You build a garden planner, Ada.")], contextHas("what do I build")),
  ])
  const rig = makeRig(llm)
  await rig.machine.start(testSeed())

  await rig.machine.submit(MAIN, "remember this: I am Ada, I build a garden planner")
  await waitFor(async () => llm.remaining() <= 3)
  await rig.machine.idle()
  await rig.machine.submit(MAIN, "compact now")
  await waitFor(async () => llm.remaining() <= 1, 8000)
  await rig.machine.idle()
  await rig.machine.submit(MAIN, "what do I build?")
  await waitFor(async () => llm.remaining() === 0)
  await rig.machine.idle()

  const last = llm.seen[llm.seen.length - 1]!
  assert.ok(
    last.system.some((s) => s.includes("SUMMARY: Ada builds a garden planner.")),
    "the summary must enter context once through Prefix",
  )
  const windowTexts = last.messages
    .filter((m) => m.role === "user" || m.role === "assistant")
    .flatMap((m) => (m.role === "user" || m.role === "assistant" ? m.parts : []))
    .map((p) => {
      switch (p.kind) {
        case "text":
          return p.text
        case "structured":
          return JSON.stringify(p.view)
        default:
          return ""
      }
    })
  assert.ok(
    !windowTexts.some((t) => t.includes("remember this")),
    "the covered past must leave Window",
  )

  // A RESTART CHANGES NOTHING. The floor is a BINDING, folded from the
  // trajectory on every pass; the machine holds nothing about it in memory.
  // So a machine that comes back up reads the last floor its life put
  // there, wherever compaction moved it — the alternative would be a
  // machine whose context silently grew back on every restart.
  const reborn = new ScriptedLlm([turn([say("still compacted")])])
  const after = new Machine({
    records: rig.records,
    blobs: rig.blobs,
    llm: reborn,
    config: { llm: { model: { provider: "scripted", model: "test" } }, toolStepLimit: 8, stopGraceMs: 200 },
  })
  await after.start(testSeed())
  await after.submit(MAIN, "and after a restart?")
  await waitFor(async () => reborn.remaining() === 0)
  await after.idle()
  const revived = JSON.stringify(reborn.seen[0]!.messages)
  assert.ok(!revived.includes("remember this"), "the floor stands where the last life left it")
  assert.ok(revived.includes("and after a restart?"), "and the window is what was said after it")
  assert.ok(
    reborn.seen[0]!.system.some((entry) => entry.includes("SUMMARY: Ada builds a garden planner.")),
    "the summary still projects by address, as it did before the restart",
  )
  await after.stop()
  assert.ok(windowTexts.some((t) => t.includes("what do I build")))
})

test("self-close: sys_close on the invoking head commits its result and closes in one transaction", async () => {
  const llm = new ScriptedLlm([turn([say("farewell"), call("sys_close", { head: "main" })])])
  const rig = makeRig(llm)
  await rig.machine.start(testSeed())

  await rig.machine.submit(MAIN, "shut down")
  await waitFor(async () => (await rig.machine.head(MAIN))?.status === "closed")
  await rig.machine.idle()

  const head = await rig.machine.head(MAIN)
  assert.equal(head!.status, "closed")
  const path = await walkPath(rig.records, head!.tip)
  const closeResult = path[path.length - 1]!
  assert.equal(closeResult.role, "tool_result")
  assert.equal(closeResult.text, "ok")
})

test("submitComposite lands one user message: the text plus a blob block per file", async () => {
  const both = (context: LlmContext): boolean =>
    contextHas("attached file: notes.txt")(context) && contextHas("attached file: todo.txt")(context)
  const llm = new ScriptedLlm([turn([say("received the files")], both)])
  const rig = makeRig(llm)
  await rig.machine.start(testSeed())

  await rig.machine.submitComposite(
    MAIN,
    "please read both",
    [
      { bytes: new TextEncoder().encode("attachment body\nwith two lines\n"), mediaType: "text/plain", label: "notes.txt" },
      { bytes: new TextEncoder().encode("- item one\n"), mediaType: "text/plain", label: "todo.txt" },
    ],
    "http",
  )
  await waitFor(async () => llm.remaining() === 0)
  await rig.machine.idle()

  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  assert.equal(path[path.length - 1]!.text, "received the files")
  // Both files and the question ride ONE landed user message, which
  // references the enqueued message, which references its blob blocks.
  const landed = path.filter((e) => e.role === "user" && e.text.includes("[block]"))
  assert.equal(landed.length, 1, "one submission must land as one message")
})

test("submitComposite with neither text nor files faults instead of landing an empty message", async () => {
  const rig = makeRig(new ScriptedLlm([]))
  await rig.machine.start(testSeed())

  await assert.rejects(rig.machine.submitComposite(MAIN, "  ", [], "http"))
})

test("a blob too large to stand in a window is refused with the act that reaches it anyway", async () => {
  // THE CLASS: sys_read is the ONE door through which bytes enter a pass
  // verbatim, and it had no wall. A live tape imported a 670 KB library;
  // one media type away from being read as text, that whole file would have
  // stood in the next window — the context blown, the request refused, and
  // no layer able to say why. A window is a budget, and one file must not
  // own it. The refusal names the act that gets the bytes where they are
  // needed WITHOUT entering the window at all.
  let big = ""
  let small = ""
  const llm = new ScriptedLlm([
    turn([say("got them")], contextHas("here are two files")),
    turn(
      () => [call("sys_read", { at: { block: big } }), call("sys_read", { at: { block: small } })],
      contextHas("now read them"),
    ),
    turn([say("read what I could")]),
  ])
  const rig = makeRig(llm)
  await rig.machine.start(testSeed())
  const submitted = await rig.machine.submitComposite(
    MAIN,
    "here are two files",
    [
      { bytes: new Uint8Array(70_000).fill(65), mediaType: "text/javascript", label: "library.js" },
      { bytes: new TextEncoder().encode("a short note"), mediaType: "text/plain", label: "note.txt" },
    ],
    "http",
  )
  await waitFor(async () => llm.remaining() === 2)
  await rig.machine.idle()

  // The two blob BLOCKS the submission landed, by the size each declares.
  const snapshot = await rig.records.snapshot()
  const message = (await rig.records.getBlock(snapshot, submitted))!
  for (const part of (message.payload as { parts: readonly { kind: string; block?: string }[] }).parts) {
    if (part.kind !== "block" || part.block === undefined) continue
    const blob = (await rig.records.getBlock(snapshot, part.block as never))!
    const size = (blob.payload as { [k: string]: number })["size"]!
    if (size > 65_536) big = blob.id
    else small = blob.id
  }
  assert.ok(big !== "" && small !== "", "both files landed as addressable blocks")

  await rig.machine.submit(MAIN, "now read them")
  await waitFor(async () => llm.remaining() === 0, 8000)
  await rig.machine.idle()

  const results: string[] = []
  const latest = await rig.records.snapshot()
  let walk: string | undefined = (await rig.machine.head(MAIN))!.tip
  while (walk !== undefined) {
    const block = await rig.records.getBlock(latest, walk as never)
    if (block === undefined) break
    const payload = block.payload as { role?: string }
    if (payload.role === "tool_result") results.push(JSON.stringify(block.payload))
    walk = block.parents[0]
  }
  const refusal = results.find((one) => one.includes("blob_too_large_to_read"))
  assert.ok(refusal !== undefined, "the oversize read is refused, not shipped")
  assert.match(refusal, /70000/, "the size it refused, so the model can judge")
  assert.match(refusal, /65536/, "and the wall it refused against")
  assert.match(refusal, /address the bytes instead of reading them/, "and the act that still works")
  // A wall is not a mood: the file under it reads exactly as it always did.
  assert.ok(
    results.some((one) => one.includes('"status":"ok"') && !one.includes("blob_too_large")),
    "a blob under the wall reads exactly as it always did",
  )
})
