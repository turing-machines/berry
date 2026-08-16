import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { isFault } from "../../core/fault.ts"
import { Block, MESSAGE_TYPE } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { storeKeyFrom, headNameFrom, toolNameFrom } from "../../core/names.ts"
import { decodeMessage } from "../../core/message.ts"
import { decodeToolDescriptor, foldStoreView } from "../../core/store.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { Head } from "../../machine/head.ts"
import type { Model, ModelConfig, ModelContext, ModelEvent } from "../../ports/model.ts"
import { Step } from "../../machine/step.ts"
import { SystoolTable } from "../../machine/systool-table.ts"
import { SYSTOOL_HANDLERS } from "../../machine/systools.ts"
import { loadSeedImage } from "../../composition/seed.ts"
import { boot } from "../../composition/boot.ts"

const main = headNameFrom("main")

const writeManifest = async (
  dir: string,
  tools: readonly string[] = ["echo"],
  extraEntries: Readonly<Record<string, string>> = {},
): Promise<void> => {
  await writeFile(
    join(dir, "image.json"),
    JSON.stringify({
      root: "prefix/identity",
      entries: {
        "prefix/identity": "content/identity.md",
        "prefix/manual/style": "content/style.md",
        ...extraEntries,
      },
      tools,
    }),
  )
}

const writeSeed = async (dir: string, instruction: string, echoMain: string): Promise<void> => {
  await mkdir(join(dir, "content"), { recursive: true })
  await mkdir(join(dir, "tools", "echo"), { recursive: true })
  await writeFile(join(dir, "content", "identity.md"), "I am the seeded machine.")
  await writeFile(join(dir, "content", "style.md"), instruction)
  await writeFile(join(dir, "tools", "echo", "schema.json"), JSON.stringify({ description: "echo a word" }))
  await writeFile(join(dir, "tools", "echo", "main"), echoMain)
  await writeManifest(dir)
}

const rig = async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-seed-"))
  await writeSeed(dir, "Answer tersely.", "You echo the given word back.")
  const records = new MemoryRecords(new MemoryBlobs())
  const view = async () => {
    const at = await records.snapshot()
    const state = at.head(main)
    assert.ok(state !== undefined)
    return { at, state, store: foldStoreView((id) => at.block(id), state.tip) }
  }
  return { dir, records, view, cleanup: () => rm(dir, { recursive: true, force: true }) }
}

test("§19.1/§19.5 an empty store boots one root Head from the image reset vector, with content and selected tools bound", async () => {
  const { dir, records, view, cleanup } = await rig()
  try {
    await boot(records, await loadSeedImage(dir))
    const { at, state, store } = await view()
    assert.equal(state.status, "open")
    let cursor: BlockId | undefined = state.tip
    let root: Block | undefined
    while (cursor !== undefined) {
      root = at.block(cursor)
      assert.ok(root !== undefined)
      cursor = root.parents[0]
    }
    const identity = decodeMessage(root!.payload)
    assert.ok(identity.role === "system" && identity.parts[0]?.kind === "text" && identity.parts[0].text === "I am the seeded machine.")
    const instruction = store.get(storeKeyFrom("prefix/manual/style"))
    assert.ok(instruction !== undefined)
    const echo = store.get(storeKeyFrom("tools/echo"))
    assert.ok(echo !== undefined)
    const descriptor = decodeToolDescriptor(at.block(echo.block) as Block)
    assert.equal(descriptor.value["description"], "echo a word")
    const body = decodeMessage((at.block(descriptor.body) as Block).payload)
    assert.ok(body.role === "system" && body.parts[0]?.kind === "text" && body.parts[0].text === "You echo the given word back.")
  } finally {
    await cleanup()
  }
})

test("§19.5 image.json alone maps inert text/JSON files to arbitrary Store keys and owns their removal", async () => {
  const { dir, records, view, cleanup } = await rig()
  try {
    await writeFile(join(dir, "content", "glass.json"), JSON.stringify({ value: "line/voice", daemon: true }))
    await writeFile(join(dir, "content", "not-loaded.md"), "this file is present but inert")
    await writeManifest(dir, ["echo"], { "applications/glass/call": "content/glass.json" })
    await boot(records, await loadSeedImage(dir))
    const loaded = await view()
    const setting = loaded.store.get(storeKeyFrom("applications/glass/call"))
    assert.ok(setting !== undefined)
    const message = decodeMessage((loaded.at.block(setting.block) as Block).payload)
    assert.ok(message.role === "system")
    assert.deepEqual(message.parts, [{ kind: "json", value: { value: "line/voice", daemon: true } }])
    assert.equal(loaded.store.has(storeKeyFrom("content/not-loaded.md")), false, "a path derives no key and loads no block")

    await writeManifest(dir)
    await boot(records, await loadSeedImage(dir))
    assert.equal((await view()).store.has(storeKeyFrom("applications/glass/call")), false, "a removed arbitrary binding clears while image-owned")
  } finally {
    await cleanup()
  }
})

test("§19.1 imported blocks alone never suppress boot; reopening never replays it", async () => {
  const { dir, records, view, cleanup } = await rig()
  try {
    const stray = Block.create({
      type: MESSAGE_TYPE,
      payload: { role: "user", parts: [{ kind: "text", text: "imported" }] },
      provenance: { kind: "adapter", data: null },
      parents: [],
    })
    await records.commit({ blocks: [stray], headChanges: [] })
    const seed = await loadSeedImage(dir)
    await boot(records, seed)
    const first = await view()
    await boot(records, seed)
    const second = await view()
    assert.equal(second.state.tip, first.state.tip)
    assert.equal(second.state.epoch, first.state.epoch)
  } finally {
    await cleanup()
  }
})

test("§19.2 boot stores through ordinary machine-authored sys_store pairs — no privileged format", async () => {
  const { dir, records, view, cleanup } = await rig()
  try {
    await boot(records, await loadSeedImage(dir))
    const { at, store } = await view()
    const echo = store.get(storeKeyFrom("tools/echo"))
    assert.ok(echo !== undefined)
    const result = at.block(echo.result)
    assert.ok(result !== undefined)
    const message = decodeMessage(result.payload)
    assert.ok(message.role === "tool_result")
    const call = at.block(message.call)
    assert.equal(call?.provenance.kind, "machine")
  } finally {
    await cleanup()
  }
})

test("§19.4 reopening adds the missing and replaces the machine-owned", async () => {
  const { dir, records, view, cleanup } = await rig()
  try {
    await boot(records, await loadSeedImage(dir))
    const before = await view()
    await writeSeed(dir, "Answer at length, with care.", "You echo the given word back.")
    await mkdir(join(dir, "tools", "shout"), { recursive: true })
    await writeFile(join(dir, "tools", "shout", "schema.json"), JSON.stringify({ description: "shout a word" }))
    await writeFile(join(dir, "tools", "shout", "main"), "You shout the given word.")
    await writeManifest(dir, ["echo", "shout"])
    await boot(records, await loadSeedImage(dir))
    const after = await view()
    assert.ok(after.store.get(storeKeyFrom("tools/shout")) !== undefined) // added
    const instructionBefore = before.store.get(storeKeyFrom("prefix/manual/style"))
    const instructionAfter = after.store.get(storeKeyFrom("prefix/manual/style"))
    assert.ok(instructionBefore?.block !== undefined && instructionAfter?.block !== undefined)
    assert.notDeepEqual(instructionAfter.block, instructionBefore.block) // replaced at new content
    const echoBefore = before.store.get(storeKeyFrom("tools/echo"))
    const echoAfter = after.store.get(storeKeyFrom("tools/echo"))
    assert.deepEqual(echoAfter?.block, echoBefore?.block) // unchanged content stays untouched
  } finally {
    await cleanup()
  }
})

test("§19.4 a Model-authored change or clear relinquishes ownership and is never silently reinstalled", async () => {
  const { dir, records, view, cleanup } = await rig()
  try {
    const seed = await loadSeedImage(dir)
    await boot(records, seed)
    const { at, state } = await view()
    const own = Block.create({
      type: MESSAGE_TYPE,
      payload: { role: "system", parts: [{ kind: "text", text: "my own echo now" }] },
      provenance: { kind: "model", data: null },
      parents: [],
    })
    const call = Block.create({
      type: MESSAGE_TYPE,
      payload: { role: "tool_call", tool: "sys_store", input: { key: "tools/echo" }, targets: { block: own.id } },
      provenance: { kind: "model", data: null },
      parents: [state.tip, own.id],
    })
    const result = Block.create({
      type: MESSAGE_TYPE,
      payload: {
        role: "tool_result",
        call: call.id,
        status: "ok",
        store: { key: "tools/echo", block: own.id },
      },
      provenance: { kind: "machine", data: { op: "result" } },
      parents: [call.id, own.id],
    })
    await records.commit({ blocks: [own, call, result], headChanges: [new Head(state).advance(result.id, 0)] })
    await boot(records, seed)
    const after = await view()
    const echo = after.store.get(storeKeyFrom("tools/echo"))
    assert.deepEqual(echo?.block, own.id) // the Model's change stands
  } finally {
    await cleanup()
  }
})


test("§19.5 the seed's other half: a machine-authored entry the seed no longer carries CLEARS at boot; a relinquished one stands — no deleted tool survives as a trap", async () => {
  const { dir, records, view, cleanup } = await rig()
  try {
    await boot(records, await loadSeedImage(dir))
    // The model authors its OWN standing tool — outside the seed,
    // relinquished by construction (§19.4): removal must never touch it.
    const { state } = await view()
    const own = Block.create({
      type: MESSAGE_TYPE,
      payload: { role: "system", parts: [{ kind: "text", text: "the model's own tool" }] },
      provenance: { kind: "model", data: null },
      parents: [],
    })
    const call = Block.create({
      type: MESSAGE_TYPE,
      payload: { role: "tool_call", tool: "sys_store", input: { key: "tools/mine" }, targets: { block: own.id } },
      provenance: { kind: "model", data: null },
      parents: [state.tip, own.id],
    })
    const result = Block.create({
      type: MESSAGE_TYPE,
      payload: { role: "tool_result", call: call.id, status: "ok", store: { key: "tools/mine", block: own.id } },
      provenance: { kind: "machine", data: { op: "result" } },
      parents: [call.id, own.id],
    })
    await records.commit({ blocks: [own, call, result], headChanges: [new Head(state).advance(result.id, 0)] })
    // The seed loses the echo tool — a deleted seed tool once stood on
    // live lines as a spawnable trap whose road the machine refused.
    await rm(join(dir, "tools", "echo"), { recursive: true, force: true })
    await writeManifest(dir, [])
    await boot(records, await loadSeedImage(dir))
    const after = await view()
    assert.equal(after.store.get(storeKeyFrom("tools/echo")), undefined, "the machine-authored entry cleared with its seed")
    assert.deepEqual(after.store.get(storeKeyFrom("tools/mine"))?.block, own.id, "the model's own standing entry is not the seed's to take down")
    assert.ok(after.store.get(storeKeyFrom("prefix/manual/style")) !== undefined, "seeded entries stand untouched")
    // Idempotent: a rescan clears nothing twice.
    const tipAfter = after.state.tip
    await boot(records, await loadSeedImage(dir))
    assert.equal((await view()).state.tip, tipAfter)
  } finally {
    await cleanup()
  }
})

test("§19.5 the seed door and the store door cannot drift: a defective descriptor refuses at boot, a readable one stores canonically", async () => {
  const { dir, records, view, cleanup } = await rig()
  try {
    // a descriptor whose schema no reading disambiguates refuses at boot
    // with the write door's own fault — never a booted invisible tool
    await writeFile(
      join(dir, "tools", "echo", "schema.json"),
      JSON.stringify({ description: "echo", input: { type: "object", required: 7 } }),
    )
    await assert.rejects(
      async () => boot(records, await loadSeedImage(dir)),
      (e: unknown) => isFault(e) && e.fault.code === "tool_schema_invalid",
    )
    // a descriptor the readings canonicalize stores the canonical form —
    // the same §17 Priors coercions the live write door applies
    await writeFile(
      join(dir, "tools", "echo", "schema.json"),
      JSON.stringify({ name: "echo", description: "echo", input: { type: "object", additionalProperties: "false" } }),
    )
    await boot(records, await loadSeedImage(dir))
    const { at, store } = await view()
    const bound = store.get(storeKeyFrom("tools/echo"))
    assert.ok(bound !== undefined)
    const descriptor = decodeToolDescriptor(at.block(bound.block) as Block)
    assert.equal(descriptor.value["name"], undefined) // the equal name dropped — no second copy
    const input = descriptor.value["input"]
    assert.ok(isJsonObject(input))
    assert.equal(input["additionalProperties"], false) // the stringly boolean stored canonical
  } finally {
    await cleanup()
  }
})

test("§19.2/§9.4 genesis establishes the Window boundary: boot plumbing never enters composed messages — the seed speaks through Prefix and the table", async () => {
  const { dir, records, cleanup } = await rig()
  try {
    await boot(records, await loadSeedImage(dir))
    class SeeingModel implements Model {
      readonly contexts: ModelContext[] = []

      generate(_config: ModelConfig, context: ModelContext): AsyncIterable<ModelEvent> {
        this.contexts.push(context)
        return (async function* () {
          yield { kind: "text", delta: "hello" } as ModelEvent
          yield { kind: "end", carry: null, usage: null } as ModelEvent
        })()
      }
    }
    const model = new SeeingModel()
    const step = new Step({
      records,
      blobs: new MemoryBlobs(),
      model,
      config: { model: { provider: "fake", model: "fake-1" } },
      table: SystoolTable.build(new Set()),
      handlers: SYSTOOL_HANDLERS,
    })
    const state = (await records.snapshot()).head(main)
    assert.ok(state !== undefined)
    const input = Block.create({
      type: MESSAGE_TYPE,
      payload: { role: "user", parts: [{ kind: "text", text: "first question" }] },
      provenance: { kind: "adapter", data: { via: "test" } },
      parents: [],
    })
    await records.commit({ blocks: [input], headChanges: [new Head(state).enqueue([input.id])] })
    assert.equal((await step.run(main)).kind, "settled")
    const context = model.contexts[0]
    assert.ok(context !== undefined)
    assert.equal(context.window.length, 1) // only the delivery — no seed store pair replays as a message
    assert.ok(!JSON.stringify(context.window).includes("sys_store"))
    const system = JSON.stringify(context.system)
    assert.ok(system.includes("I am the seeded machine.")) // identity stands as prefix/identity (§19.5)
    assert.ok(system.includes("Answer tersely.")) // instructions too
    assert.ok(context.tools.some((t) => t.name === "echo")) // tools ride as the table, never as history
  } finally {
    await cleanup()
  }
})

test("§17 eval-loop: a missing instruction lands in boot content — the seed teaches at the exact point of failure", async () => {
  // three live hunts across lines: main read output.json and
  // search_serper.py off the filesystem for store entities, and spawned
  // workers slept mid-assignment while their spawners waited on nothing
  const seed = new URL("../../seed/", import.meta.url).pathname
  const readTool = await readFile(join(seed, "tools", "read_file", "main"), "utf8")
  assert.ok(readTool.includes("sys_load"), "a filesystem miss names the store road")
  const editTool = await readFile(join(seed, "tools", "edit_file", "main"), "utf8")
  assert.ok(editTool.includes("sys_load"), "an edit miss names load-then-re-store")
  // the .md hard-wraps lines, so the pins read the flowed text
  const machineMd = (await readFile(join(seed, "content", "machine.md"), "utf8")).replace(/\s+/g, " ")
  assert.ok(machineMd.includes("nothing wakes it by itself"), "the spawner learns that a wordy daemon sleeps until driven")
  assert.ok(machineMd.includes("ending is ONE pass"), "the daemon learns that final words and sys_close ride one pass")
  assert.ok(machineMd.includes("ONE-SHOT by default"), "the spawner learns that answering ends a worker")
  // a live head spawned an agent on the STRING "tools/….prompt" — the
  // filename ran as the whole standing prompt while the file's blob sat
  // pinned in the write result's files field
  assert.ok(machineMd.includes("A path is the bench's name, never the machine's"), "a path string in a value parameter is a literal, not a name")
  const patternsMd = (await readFile(join(seed, "content", "patterns.md"), "utf8")).replace(/\s+/g, " ")
  assert.ok(patternsMd.includes("Prefer the smallest shape that answers"), "the chooser law heads the pattern instruction")
  assert.ok(patternsMd.includes("Storing IS handing"), "the corpus hand-off rides store inheritance")
  assert.ok(patternsMd.includes("ids are universal"), "results return by id — keys die with their line")
  // the hello-world line: a lawful Node file was faulted twice for a
  // missing #!, and a bare spawn ack let the model narrate success over
  // a crash that landed one pass later
  assert.ok(machineMd.includes("needs no `#!`"), "a typed file runs by its declared type — the redundant marker died")
  assert.ok(machineMd.includes("launch watch"), "a launch death lands in the same view as the spawn ack")
  const toolsMd = (await readFile(join(seed, "content", "tools.md"), "utf8")).replace(/\s+/g, " ")
  assert.ok(toolsMd.includes("needs no `#!`"), "a typed file block is a program at the tool seam too")
  // the background line: an image's canonical id written as literal
  // content, and a static server 500ing every __dirname-relative asset
  assert.ok(machineMd.includes("graph:"), "the insertion pointer is taught at the bench seam")
  assert.ok(machineMd.includes("cwd-relative"), "bench files reach a program through its cwd — the seat law, taught where the model spawns")
  assert.ok(toolsMd.includes("the call keeps the address"), "insertion never retypes content into the record")
  // the Ctrl+C line: a running server was simply gone after a dev restart
  assert.ok(machineMd.includes("revives them at boot"), "a service survives the machine — suspend at shutdown, revive at boot")
})
