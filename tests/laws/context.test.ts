import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { Block, MESSAGE_TYPE, BLOB_TYPE } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { CODEC } from "../../core/codec.ts"
import { mapKeyFrom, toolNameFrom } from "../../core/names.ts"
import type { MapEntry, MapView } from "../../core/store.ts"
import { isFault } from "../../core/fault.ts"
import { WINDOW_PRESSURE_PERCENT, civilClock, composeBrief, composeContext, projectContext } from "../../mmi/context.ts"
import { unansweredSendersOf } from "../../machine/compose.ts"
import { sendProvenance } from "../../core/block.ts"
import type { ContextSources } from "../../mmi/context.ts"

const provenance = { kind: "machine", data: null }

const rig = () => {
  const blocks = new Map<string, Block>()
  const blobs = new Map<string, Uint8Array>()
  const add = (type: typeof MESSAGE_TYPE | typeof BLOB_TYPE, payload: JsonValue): Block => {
    const block = Block.create({ type, payload, provenance, parents: [] })
    blocks.set(block.id, block)
    return block
  }
  const sources: ContextSources = {
    block: (id: BlockId) => blocks.get(id),
    blobBytes: async (id: string) => blobs.get(id),
  }
  /** The standing declaration: one message block of ordered pins (§9.2). */
  const declare = (...pins: readonly BlockId[]): MapView => {
    const declaration = add(MESSAGE_TYPE, { role: "system", parts: pins.map((pin) => ({ kind: "block", block: pin })) })
    return new Map([bindAt("system", declaration.id)])
  }
  return { add, blobs, sources, declare }
}

const bindAt = (key: string, block: BlockId): [MapEntry["key"], MapEntry] => {
  const k = mapKeyFrom(key)
  return [k, { key: k, block, result: block }]
}

test("§9.2 context projection: the declaration's ordered parts decide — THE LIST IS THE ORDER; an absent declaration is a bare prompt", async () => {
  const { add, blobs, sources, declare } = rig()
  const memo = add(MESSAGE_TYPE, {
    role: "user",
    parts: [{ kind: "text", text: "first" }, { kind: "text", text: "second" }],
  })
  const bytes = new TextEncoder().encode("from a file")
  const blobId = CODEC.blobId(bytes)
  blobs.set(blobId, bytes)
  const descriptor = add(BLOB_TYPE, { blob: blobId, mediaType: "text/markdown", size: bytes.byteLength })
  const entries = (await projectContext(declare(memo.id, descriptor.id), sources)).entries
  assert.deepEqual(entries, [
    { kind: "text", text: "first" },
    { kind: "text", text: "second" },
    { kind: "text", text: "from a file" },
  ])
  assert.deepEqual((await projectContext(new Map(), sources)).entries, [])
})

test("§9.2 tool_call never projects; a non-text blob faults", async () => {
  const { add, blobs, sources, declare } = rig()
  const call = add(MESSAGE_TYPE, { role: "tool_call", tool: "search", input: {}, targets: {} })
  await assert.rejects(
    () => projectContext(declare(call.id), sources),
    (e: unknown) => isFault(e) && e.fault.code === "system_entry_invalid",
  )
  const bytes = new Uint8Array([0xff, 0xfe, 0xc3, 0x28])
  const blobId = CODEC.blobId(bytes)
  blobs.set(blobId, bytes)
  const image = add(BLOB_TYPE, { blob: blobId, mediaType: "image/png", size: bytes.byteLength })
  await assert.rejects(
    () => projectContext(declare(image.id), sources),
    (e: unknown) => isFault(e) && e.fault.code === "context_blob_not_text",
  )
})

test("§9.2/§8.1 every declared entry is a block — a minted literal projects as the content it holds; the machine's own head note is a json block", async () => {
  const { add, sources, declare } = rig()
  const inline = add(MESSAGE_TYPE, { role: "assistant", parts: [{ kind: "text", text: "just text" }] })
  const note = add(MESSAGE_TYPE, { role: "system", parts: [{ kind: "json", value: { head: "run-a", caller: "main" } }] })
  assert.deepEqual((await projectContext(declare(note.id, inline.id), sources)).entries, [
    { kind: "json", value: { head: "run-a", caller: "main" } },
    { kind: "text", text: "just text" },
  ])
})

test("§10.9/§17.8 one composed order: THE DECLARATION ALONE opens the system region — no vendor kernel, no forced head; ANNOUNCEMENTS follow; the brief closes it", () => {
  const context = composeContext({
    system: [{ kind: "text", text: "standing" }],
    announcements: [{ client: "app", statement: "renders chat and pages" }],
    window: [],
    brief: composeBrief("input"),
    tools: [],
    carry: null,
  })
  assert.deepEqual(context.system[0], { kind: "text", text: "standing" })
  assert.equal(context.system[1]?.kind === "text" && context.system[1].text.startsWith("# ANNOUNCEMENTS"), true)
  const bare = composeContext({ system: [], announcements: [], window: [], brief: "b", tools: [], carry: null })
  assert.deepEqual(bare.system, [], "an empty declaration is an EMPTY system region — nothing is forced")
  assert.match(context.brief, /input that just landed/)
  assert.match(composeBrief("results"), /results of your own calls/)
  assert.match(context.brief, /words without a call put this head to sleep/)
})

test("§17.3 rendering adds wording, never semantics: declarations come from contracts and descriptors", () => {
  const context = composeContext({
    system: [],
    announcements: [],
    window: [],
    brief: "",
    tools: [
      {
        tool: toolNameFrom("search"),
        entry: { kind: "user", descriptor: { description: "find things", input: { type: "object" } }, block: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as never },
      },
    ],
    carry: null,
  })
  assert.deepEqual(context.tools, [{ name: "search", description: "find things", input: { type: "object" } }])
})

test("§9.2/§13.3 the standing prompt stands where the declaration puts it — the setup declares it last, closest to the conversation", async () => {
  const { add, sources, declare } = rig()
  const prompt = add(MESSAGE_TYPE, { role: "assistant", parts: [{ kind: "text", text: "You build tools." }] })
  const identity = add(MESSAGE_TYPE, { role: "system", parts: [{ kind: "text", text: "You are the machine." }] })
  const manual = add(MESSAGE_TYPE, { role: "system", parts: [{ kind: "text", text: "Operating law." }] })
  // the §13.3 setup composes [...prompt, entry, note] — the entry last:
  // a spawned head's standing prompt drowned under fifteen thousand inherited
  // characters on a live trajectory and the head answered as the manual
  const texts = (await projectContext(declare(identity.id, manual.id, prompt.id), sources)).entries.flatMap((part) => (part.kind === "text" ? [part.text] : []))
  assert.deepEqual(texts, ["You are the machine.", "Operating law.", "You build tools."])
})

test("§10.9 the PROCESSES region states the head's own LIVE processes with their faces — invisible state where the model looks", () => {
  // A live model spawned a second server onto its first one's port and
  // fixed EADDRINUSE with a bash kill -9, because nothing showed it
  // its own server was still alive — sys_stop stood one gesture away.
  // And two ids differing only in a hash tail read as one: a live line
  // spawned the same daemon twice, concluded "processes dedup" off the
  // ids alone, and left an orphan running — the FACE tells them apart.
  const one = `proc:main:sha256:${"c".repeat(64)}`
  const two = `proc:main:sha256:${"d".repeat(64)}`
  const face = '#!/bin/sh exec server "$@"'
  const context = composeContext({
    system: [],
    processes: [
      { process: one, face },
      { process: two, face },
    ],
    announcements: [],
    window: [],
    brief: "b",
    tools: [],
    carry: null,
  })
  const system = context.system.map((part) => (part.kind === "text" ? part.text : "")).join("\n")
  // a live line spawned three bridges, stopped two, and read the
  // adjacent identical faces as one — the repeat says itself in words
  assert.ok(
    system.includes(`- ${one} — LIVE — ${face} (one of 2 LIVE of this same program)\n- ${two} — LIVE — ${face} (one of 2 LIVE of this same program)`) &&
      system.includes("# PROCESSES\n"),
    "twin faces are counted in words under the markdown-headed region",
  )
  assert.ok(system.includes("sys_stop"), "the region names the ending gesture at the point of use")
  const faceless = composeContext({ system: [], processes: [{ process: one, face: "" }], announcements: [], window: [], brief: "b", tools: [], carry: null })
  const bare = faceless.system.map((part) => (part.kind === "text" ? part.text : "")).join("\n")
  assert.ok(bare.includes(`- ${one} — LIVE`) && !bare.includes(`${one} — LIVE — `), "an empty face states nothing instead of a dangling dash")
  const empty = composeContext({ system: [], processes: [], announcements: [], window: [], brief: "b", tools: [], carry: null })
  assert.ok(!JSON.stringify(empty.system).includes("PROCESSES"), "no region when nothing lives")
})

test("§10.9/§10.14 the brief states the workspace root — a live model built a wrapper on a GUESSED workspace root and hunted the real one for three passes", () => {
  const stated = composeBrief("input", { workspace: "/home/u/berry/workspace" })
  assert.ok(stated.includes("Workspace root: /home/u/berry/workspace"), "the root is a stated fact, never a guess")
  assert.ok(stated.includes("relative to it"), "the relation to the file tools is taught in place")
  assert.ok(!composeBrief("input", {}).includes("Workspace root"), "an unwired workspace states nothing")
})

test("§10.9 the RUNS region states the head's own live spawned heads with their lifecycle — invisible state where the model looks", () => {
  // A live caller hand-kept a ledger of the four research lines
  // it had launched — bookkeeping the record already held, and a ledger
  // that survives while its heads close is a standing lie.
  const context = composeContext({
    system: [],
    spawned: [
      { head: "run/a", wait: false },
      { head: "svc", wait: true },
    ],
    announcements: [],
    window: [],
    brief: "b",
    tools: [],
    carry: null,
  })
  const system = context.system.map((part) => (part.kind === "text" ? part.text : "")).join("\n")
  assert.ok(system.includes("# RUNS\n"), "the region is a markdown-headed section — the machine speaks the same document grammar as the declared content")
  assert.ok(system.includes("- run/a — LIVE\n- svc — LIVE (wait)"), system)
  assert.ok(system.includes("sys_send") && system.includes("last word"), "the region names the feeding gesture and the closure law at the point of use")
  const empty = composeContext({ system: [], spawned: [], announcements: [], window: [], brief: "b", tools: [], carry: null })
  assert.ok(!JSON.stringify(empty.system).includes("RUNS"), "no region when nothing lives")
})

test("§10.14 the brief states the clock: a pure civil rendering over the reading, weekday included; unwired states no time", () => {
  // Rendering is pure over { epochMs, offsetMinutes } — UTC getters on
  // the shifted instant — so these lines pin exactly on any host.
  assert.equal(
    composeBrief("input", { clock: { epochMs: 0, offsetMinutes: 0 } }),
    "The clock reads Thu 1970-01-01 00:00 UTC+00:00. " +
      "This pass answers the input that just landed above. " +
      "Calls keep the work alive; words without a call put this head to sleep, " +
      "so an announced intention performs nothing.",
  )
  // The weekday follows the SHIFTED date: noon UTC at +03:00 is still
  // Wednesday, but 02:00 UTC at -05:30 is Tuesday evening.
  assert.equal(civilClock({ epochMs: Date.UTC(2026, 7, 12, 12, 0), offsetMinutes: 180 }), "Wed 2026-08-12 15:00 UTC+03:00")
  assert.equal(civilClock({ epochMs: Date.UTC(2026, 7, 12, 2, 0), offsetMinutes: -330 }), "Tue 2026-08-11 20:30 UTC-05:30")
  // An unwired clock states no time — an embedded rig is a lawful machine.
  assert.ok(!composeBrief("results").includes("clock"))
})

test("§10.14/§10.20 the gauge rides the brief: spend with its budget, spend alone unbudgeted, nothing unmetered", () => {
  const budgeted = composeBrief("input", { meter: { spent: 1234, budget: 100000, unit: "tokens" } })
  assert.ok(budgeted.startsWith("Metered spend: 1234 of 100000 tokens budgeted. "), budgeted)
  const unbudgeted = composeBrief("input", { meter: { spent: 1234, budget: null, unit: "tokens" } })
  assert.ok(unbudgeted.startsWith("Metered spend: 1234 tokens. "), unbudgeted)
  assert.ok(!composeBrief("input").includes("Metered"))
  // the clock line leads when both are wired
  const both = composeBrief("results", { clock: { epochMs: 0, offsetMinutes: 0 }, meter: { spent: 5, budget: null, unit: "tokens" } })
  assert.ok(both.startsWith("The clock reads Thu 1970-01-01 00:00 UTC+00:00. Metered spend: 5 tokens. "), both)
})

test("§10.14/§9.5 the window gauge: fill against the budget in its own measure; unbudgeted states no fill", () => {
  const filled = composeBrief("input", { window: { size: 123456, max: 400000, unit: "chars" } })
  assert.ok(filled.startsWith("Window: 123456 of 400000 chars (31%). "), filled)
  assert.ok(!composeBrief("input").includes("Window:"))
  // all three gauges in one tail, fixed order: clock, spend, window
  const all = composeBrief("results", {
    clock: { epochMs: 0, offsetMinutes: 0 },
    meter: { spent: 5, budget: null, unit: "tokens" },
    window: { size: 50, max: 100, unit: "chars" },
  })
  assert.ok(
    all.startsWith("The clock reads Thu 1970-01-01 00:00 UTC+00:00. Metered spend: 5 tokens. Window: 50 of 100 chars (50%). "),
    all,
  )
})

test("§10.14/§21 high window pressure teaches a concrete compaction gesture without mutating state", () => {
  assert.equal(WINDOW_PRESSURE_PERCENT, 70)
  const below = composeBrief("input", { window: { size: 699, max: 1000, unit: "chars" } })
  assert.ok(!below.includes("Window pressure is high"))
  const high = composeBrief("results", { window: { size: 700, max: 1000, unit: "chars" } })
  assert.match(high, /Window pressure is high/)
  assert.match(high, /re-store `system`/)
  assert.match(high, /window\/after/)
  assert.match(high, /skills\/\*/)
})

test("§12.12 the PROCESSES region states a view's EVIDENCE, never a claim — a fallback window once read as dock success through an unconditional 'shown beside'", () => {
  const id = `proc:main:sha256:${"e".repeat(64)}`
  const compose = (view: NonNullable<NonNullable<Parameters<typeof composeContext>[0]["processes"]>[number]["view"]>): string =>
    composeContext({ system: [], processes: [{ process: id, face: "#!app", view }], announcements: [], window: [], brief: "b", tools: [], carry: null })
      .system.map((part) => (part.kind === "text" ? part.text : ""))
      .join("\n")

  // attach, nobody hosting: the reservation is the whole truth.
  const waiting = compose({ title: "Browser", raise: true, transport: "attach", attach: { offer: "desktop-pane", hostConnected: false, driverConnected: false } })
  assert.ok(waiting.includes('waiting for a host — reserved to offer "desktop-pane"'), waiting)
  assert.ok(!waiting.includes("shown"), "raise is a request — it never renders as presentation")

  // attach, a departed tenant: the stickiness is stated.
  const departed = compose({ title: "Browser", raise: true, transport: "attach", attach: { offer: "desktop-pane", host: "berry-desktop", hostConnected: false, driverConnected: false } })
  assert.ok(departed.includes('tenancy held by departed client "berry-desktop"'), departed)

  // attach, hosted but driverless: two facts, never one bit.
  const hosted = compose({ title: "Browser", raise: true, transport: "attach", attach: { offer: "desktop-pane", host: "attach-host", hostConnected: true, driverConnected: false } })
  assert.ok(hosted.includes('hosted by client "attach-host"; driver not connected'), hosted)

  // attach, operational.
  const operational = compose({ title: "Browser", raise: true, transport: "attach", attach: { offer: "desktop-pane", host: "berry-desktop", hostConnected: true, driverConnected: true } })
  assert.ok(operational.includes("driver connected — operational"), operational)

  // cast: presence from the live stream, both ways.
  assert.ok(compose({ title: "Cast", raise: false, transport: "cast", cast: { watching: true } }).includes("a viewer is watching"))
  assert.ok(compose({ title: "Cast", raise: false, transport: "cast", cast: { watching: false } }).includes("no viewer connected"))

  // embed: the machine has no presence road — absence is stated, never synthesized.
  const embed = compose({ title: "Editor", raise: true, transport: "embed" })
  assert.ok(embed.includes("published — whether a client presents it is not evidenced here"), embed)
})

test("§12.13 the ANNOUNCEMENTS region renders attach offers structurally — the model copies an offer name instead of inferring hosting from prose", () => {
  const context = composeContext({
    system: [],
    announcements: [
      { client: "berry-desktop", statement: "renders everything", attach: [{ offer: "desktop-pane", wire: "cdp/1.3", presentation: "in-dock" }] },
      { client: "plain", statement: "just a glass" },
    ],
    window: [],
    brief: "b",
    tools: [],
    carry: null,
  })
  const system = context.system.map((part) => (part.kind === "text" ? part.text : "")).join("\n")
  assert.ok(system.includes('attach offer "desktop-pane" — wire cdp/1.3, presentation in-dock'), system)
  assert.ok(system.includes("plain: just a glass"), "an offerless announcement stands as before")
})

test("docs/LIVE.md: the brief states the admitted streaming model — invisible state made visible, so the dial gesture is derivable, never guessed", () => {
  const stated = composeBrief("input", { live: { provider: "gemini", model: "gemini-test-live" } })
  assert.ok(stated.includes('"provider":"gemini"') && stated.includes('"gemini-test-live"'), "the exact model/config value is stated")
  assert.ok(stated.includes("every vendor turn is this head's ordinary pass"), "the brief teaches one stepper — never a special live trajectory")
  assert.ok(!stated.includes("no passes run"), "the retired second-mechanism teaching cannot return")
  assert.ok(stated.includes("single sys_run") && stated.includes('"model/config"'), "the ONE birth gesture is named at the point of use — the store→run→restore sandwich is dead")
  assert.ok(!stated.includes("sys_store model/config"), "the retired sandwich teaching cannot return")
  assert.ok(!composeBrief("input", {}).includes("Live model"), "an unwired gauge states nothing")
})

test("§7.5 THE ASKED ANSWER RETURNS — the debt derivation: only a reply-awaiting envelope owes; answered clears; a one-way send and a machine relay never owe", () => {
  const table = new Map<string, Block>()
  const keep = (block: Block): Block => (table.set(block.id, block), block)
  const read = (id: BlockId) => table.get(id)
  const machineProv = { kind: "machine", data: { op: "delivery" } }
  const sent = keep(Block.create({ type: MESSAGE_TYPE, payload: { role: "assistant", parts: [{ kind: "text", text: "open youtube" }] }, provenance: { kind: "model", data: null }, parents: [] }))
  const asking = keep(Block.create({ type: MESSAGE_TYPE, payload: { role: "user", parts: [{ kind: "block", block: sent.id }] }, provenance: sendProvenance("run/line-1", true), parents: [sent.id] }))
  const oneway = keep(Block.create({ type: MESSAGE_TYPE, payload: { role: "user", parts: [{ kind: "block", block: sent.id }] }, provenance: sendProvenance("run/line-1", false), parents: [sent.id] }))
  const wrap = (envelope: Block): Block => keep(Block.create({ type: MESSAGE_TYPE, payload: { role: "user", parts: [{ kind: "block", block: envelope.id }] }, provenance: machineProv, parents: [envelope.id] }))
  const ask = wrap(asking)
  const note = wrap(oneway)
  // §7.5/§15.9: the debt clears by the send's ACK — `enqueued.head` is
  // the one RESOLVED name the record states. The spelled input may say
  // "caller" (§7.5 THE ROLE IS AN ADDRESS) and a faulted send
  // delivered nothing, so the input is neither the name nor the fact.
  const answerCall = keep(Block.create({ type: MESSAGE_TYPE, payload: { role: "tool_call", tool: "sys_send", input: { to: "caller", value: "done" }, targets: { block: sent.id } }, provenance: { kind: "model", data: null }, parents: [] }))
  const answer = keep(Block.create({ type: MESSAGE_TYPE, payload: { role: "tool_result", call: answerCall.id, status: "ok", enqueued: { head: "run/line-1", block: sent.id } }, provenance: { kind: "machine", data: { op: "result" } }, parents: [answerCall.id] }))
  const refused = keep(Block.create({ type: MESSAGE_TYPE, payload: { role: "tool_call", tool: "sys_send", input: { to: "run/line-1", value: "d" }, targets: null, fault: { code: "x" } }, provenance: { kind: "model", data: null }, parents: [] }))

  assert.deepEqual([...unansweredSendersOf(read, [ask], "main")], ["run/line-1"], "a reply-awaiting ask stands owed")
  assert.deepEqual([...unansweredSendersOf(read, [note], "main")], [], "a one-way send (and so every machine relay) owes nothing — answer loops are unrepresentable")
  assert.deepEqual([...unansweredSendersOf(read, [ask, answerCall, answer], "main")], [], "a DELIVERED send settles the debt — by the ack's resolved head, whatever the input spelled")
  assert.deepEqual([...unansweredSendersOf(read, [ask, answerCall], "main")], ["run/line-1"], "the call alone settles nothing — only the ack states a delivery")
  assert.deepEqual([...unansweredSendersOf(read, [ask, refused], "main")], ["run/line-1"], "an inadmissible send settles nothing")
  assert.deepEqual([...unansweredSendersOf(read, [ask, answerCall, answer, ask], "main")], ["run/line-1"], "a fresh ask after the answer stands owed again — chain order decides")
  assert.deepEqual([...unansweredSendersOf(read, [ask], "run/line-1")], [], "a head never owes itself")
})