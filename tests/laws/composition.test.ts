import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { isJsonObject } from "../../core/json.ts"
import { isFault } from "../../core/fault.ts"
import { Block, MESSAGE_TYPE } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { storeKeyFrom, headNameFrom } from "../../core/names.ts"
import { decodeMessage } from "../../core/message.ts"
import { decodeToolDescriptor, foldStoreView } from "../../core/store.ts"
import { decodeTree } from "../../core/tree.ts"
import { decodeBlobRecord } from "../../core/blob.ts"
import { decodeBundle } from "../../core/bundle.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { Head } from "../../machine/head.ts"
import type { Model, ModelConfig, ModelContext, ModelEvent } from "../../ports/model.ts"
import { Step } from "../../machine/step.ts"
import { SystoolTable } from "../../machine/systool-table.ts"
import { SYSTOOL_HANDLERS } from "../../machine/systools.ts"
import { bakeBundle } from "../../composition/bake.ts"
import { boot } from "../../composition/boot.ts"

const main = headNameFrom("main")

const writeSeed = async (dir: string, instruction: string, echoMain: string): Promise<void> => {
  await mkdir(join(dir, "prompts"), { recursive: true })
  await mkdir(join(dir, "run", "main"), { recursive: true })
  await mkdir(join(dir, "tools", "echo"), { recursive: true })
  await writeFile(join(dir, "prompts", "identity.md"), "I am the seeded machine.")
  await writeFile(join(dir, "prompts", "style.md"), instruction)
  await writeFile(join(dir, "run", "main", "spec.json"), JSON.stringify({ context: ["prompts/identity", "prompts/style"] }))
  await writeFile(join(dir, "tools", "echo", "schema.json"), JSON.stringify({ description: "echo a word" }))
  await writeFile(join(dir, "tools", "echo", "main"), echoMain)
}

const rig = async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-seed-"))
  await writeSeed(dir, "Answer tersely.", "You echo the given word back.")
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const bake = async () => (await bakeBundle(dir)).bytes
  const view = async () => {
    const at = await records.snapshot()
    const state = at.head(main)
    assert.ok(state !== undefined)
    return { at, state, store: foldStoreView((id) => at.block(id), state.tip) }
  }
  return { dir, records, blobs, bake, view, cleanup: () => rm(dir, { recursive: true, force: true }) }
}

test("§19.5 the seed is a bundle: two bakes of one tree are byte-identical and the tip is the version", async () => {
  const { dir, cleanup } = await rig()
  try {
    const first = await bakeBundle(dir)
    const second = await bakeBundle(dir)
    assert.deepEqual(first.bytes, second.bytes)
    assert.equal(first.tip, second.tip)
    // the byte form round-trips through the one §5.6 decoder
    const decoded = decodeBundle(first.bytes)
    assert.equal(decoded.blocks.length, first.blocks)
  } finally {
    await cleanup()
  }
})

test("§19.1/§19.5 an empty store boots one root Head at the bundle's genesis tip, with content and tools bound", async () => {
  const { dir, records, blobs, bake, view, cleanup } = await rig()
  try {
    const tip = await boot(records, blobs, await bake())
    const { at, state, store } = await view()
    assert.equal(state.status, "open")
    // the returned id IS the seed's version — a block on the chain;
    // the head's own tip stands past the reset setup (§19.1)
    let onChain = false
    let cursor: BlockId | undefined = state.tip
    let root: Block | undefined
    while (cursor !== undefined) {
      if (cursor === tip) onChain = true
      root = at.block(cursor)
      assert.ok(root !== undefined)
      cursor = root.parents[0]
    }
    assert.ok(onChain, "the returned version is the bundle tip on the head's own chain")
    const identity = decodeMessage(root!.payload)
    assert.ok(identity.role === "system" && identity.parts[0]?.kind === "text" && identity.parts[0].text === "I am the seeded machine.")
    const instruction = store.get(storeKeyFrom("prompts/style"))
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

test("§19.5 the path is the key: the extension is the codec and never enters the key; namespaces recurse; the bake's own dot-entries load nothing", async () => {
  const { dir, records, blobs, bake, view, cleanup } = await rig()
  try {
    await mkdir(join(dir, "run", "call"), { recursive: true })
    await writeFile(join(dir, "run", "call", "spec.json"), JSON.stringify({ context: ["run/call/prompt"], wait: true }))
    await writeFile(join(dir, ".notes.md"), "the bake's own — loads nothing")
    await boot(records, blobs, await bake())
    const { at, store } = await view()
    const setting = store.get(storeKeyFrom("run/call/spec"))
    assert.ok(setting !== undefined)
    const message = decodeMessage((at.block(setting.block) as Block).payload)
    assert.ok(message.role === "system")
    assert.deepEqual(message.parts, [{ kind: "json", value: { context: ["run/call/prompt"], wait: true } }])
    assert.equal(store.has(storeKeyFrom("notes")), false, "a dot-prefixed name is the bake's own")
    assert.equal(store.has(storeKeyFrom(".notes")), false)
  } finally {
    await cleanup()
  }
})

test("§19.1 genesis is positional: the first entry in key order roots the chain; a promptless seed boots bare; only an empty seed refuses", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-seed-"))
  try {
    // no name carries meaning — a bare numbered entry is lawful genesis
    await mkdir(join(dir, "notes"), { recursive: true })
    await writeFile(join(dir, "notes", "00-prompt.md"), "I am whoever sorts first.")
    await writeFile(join(dir, "notes", "10-style.md"), "Answer tersely.")
    const blobs = new MemoryBlobs()
    const records = new MemoryRecords(blobs)
    await boot(records, blobs, (await bakeBundle(dir)).bytes)
    const at = await records.snapshot()
    const state = at.head(main)
    assert.ok(state !== undefined)
    let cursor: BlockId | undefined = state.tip
    let root: Block | undefined
    while (cursor !== undefined) {
      root = at.block(cursor)
      assert.ok(root !== undefined)
      cursor = root.parents[0]
    }
    const genesis = decodeMessage(root!.payload)
    assert.ok(genesis.role === "system" && genesis.parts[0]?.kind === "text" && genesis.parts[0].text === "I am whoever sorts first.")
    // a promptless seed is not a blocker: a tools-only seed boots a
    // machine with no standing prompt — the chain roots at whatever
    // entry sorts first
    await rm(join(dir, "notes"), { recursive: true, force: true })
    await mkdir(join(dir, "tools", "echo"), { recursive: true })
    await writeFile(join(dir, "tools", "echo", "schema.json"), JSON.stringify({ description: "echo" }))
    await writeFile(join(dir, "tools", "echo", "main"), "echo")
    const bare = new MemoryBlobs()
    const bareRecords = new MemoryRecords(bare)
    await boot(bareRecords, bare, (await bakeBundle(dir)).bytes)
    const bareAt = await bareRecords.snapshot()
    const bareState = bareAt.head(main)
    assert.ok(bareState !== undefined)
    const bareStore = foldStoreView((id) => bareAt.block(id), bareState.tip)
    assert.ok(bareStore.get(storeKeyFrom("tools/echo")) !== undefined)
    assert.equal(bareStore.get(storeKeyFrom("context")), undefined, "no standing prompt stands — a specless boot is bare by construction")
    // an entirely empty seed roots no chain — the one refusal left
    const empty = await mkdtemp(join(tmpdir(), "berry-seed-empty-"))
    try {
      await assert.rejects(
        async () => bakeBundle(empty),
        (e: unknown) => isFault(e) && e.fault.code === "seed_bundle_invalid",
      )
    } finally {
      await rm(empty, { recursive: true, force: true })
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("§19.1 the root's standing prompt is an ordinary seed entry — one store vocabulary with every run-born head", async () => {
  const { dir, records, blobs, bake, view, cleanup } = await rig()
  try {
    await writeFile(join(dir, "prompts", "entry.md"), "I am the root line.")
    const version = await boot(records, blobs, await bake())
    const { at, state, store } = await view()
    assert.ok(at.block(version) !== undefined, "the returned version is the bundle tip, a block on the record")
    assert.ok(store.get(storeKeyFrom("context")) !== undefined, "boot is a run — the root's prompt is a minted `context` declaration")
    const entry = store.get(storeKeyFrom("prompts/entry"))
    assert.ok(entry !== undefined)
    const prompt = decodeMessage((at.block(entry.block) as Block).payload)
    assert.ok(prompt.role === "system" && prompt.parts[0]?.kind === "text" && prompt.parts[0].text === "I am the root line.")
    assert.equal(store.get(storeKeyFrom("head")), undefined, "the root carries no head note — it is nobody's spawn")
    assert.ok(store.get(storeKeyFrom("window/after")) !== undefined, "the bundle's own boundary closes genesis")
    // a reopen on the SAME bundle is a no-op — and the boundary is
    // never the seed's to take down (a swept window/after once
    // re-exposed genesis plumbing to the window)
    await boot(records, blobs, await bake())
    const rescanned = await view()
    assert.equal(rescanned.state.tip, state.tip, "reopen on the same bundle moves nothing")
    assert.ok(rescanned.store.get(storeKeyFrom("window/after")) !== undefined)
    // a reseed with a sharpened prompt re-pins the entry through the
    // ordinary §19.4 road — no reset machinery exists to bypass it
    await writeFile(join(dir, "prompts", "entry.md"), "I am the root line, sharpened.")
    await boot(records, blobs, await bake())
    const again = await view()
    const repinned = again.store.get(storeKeyFrom("prompts/entry"))
    assert.ok(repinned !== undefined && repinned.block !== entry.block)
    const sharp = decodeMessage((again.at.block(repinned.block) as Block).payload)
    assert.ok(sharp.role === "system" && sharp.parts[0]?.kind === "text" && sharp.parts[0].text === "I am the root line, sharpened.")
    assert.ok(again.store.get(storeKeyFrom("window/after")) !== undefined, "the boundary survives every reconciliation")
    // idempotent: a rescan moves nothing twice
    const tipAfter = again.state.tip
    await boot(records, blobs, await bake())
    assert.equal((await view()).state.tip, tipAfter)
  } finally {
    await cleanup()
  }
})

test("§19.5 the bake refuses what it cannot spell: an unknown extension, a key collision", async () => {
  const { dir, bake, cleanup } = await rig()
  try {
    await writeFile(join(dir, "notes.txt"), "no codec claims .txt at a key position")
    await assert.rejects(bake, (e: unknown) => isFault(e) && e.fault.code === "seed_source_invalid")
    await rm(join(dir, "notes.txt"))
    await writeFile(join(dir, "prompts", "style.json"), JSON.stringify({ rival: true }))
    await assert.rejects(bake, (e: unknown) => isFault(e) && e.fault.code === "seed_source_invalid")
  } finally {
    await cleanup()
  }
})

test("§19.5/§11.10 a <name>.tree/ directory is one file tree under one key — blobs ride the bundle and land at boot", async () => {
  const { dir, records, blobs, bake, view, cleanup } = await rig()
  try {
    await mkdir(join(dir, "assets", "pack.tree", "scripts"), { recursive: true })
    await writeFile(join(dir, "assets", "pack.tree", "SKILL.md"), "# The skill")
    await writeFile(join(dir, "assets", "pack.tree", "scripts", "run.py"), "print('hi')")
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])
    await writeFile(join(dir, "assets", "pack.tree", "logo.png"), png)
    await boot(records, blobs, await bake())
    const { at, store } = await view()
    const pack = store.get(storeKeyFrom("assets/pack"))
    assert.ok(pack !== undefined, "the .tree suffix is the codec, never part of the key")
    const entries = decodeTree((at.block(pack.block) as Block).payload)
    assert.deepEqual(
      entries.map((entry) => entry.path),
      ["SKILL.md", "logo.png", "scripts/run.py"],
    )
    const logo = entries.find((entry) => entry.path === "logo.png")
    const record = decodeBlobRecord((at.block(logo!.block) as Block).payload)
    assert.equal(record.mediaType, "image/png")
    const bytes = await blobs.get(record.blob)
    assert.ok(bytes !== undefined, "blob bytes are durable at boot (§5.9)")
    assert.deepEqual([...bytes], [...png])
    const skill = entries.find((entry) => entry.path === "SKILL.md")
    assert.equal(decodeBlobRecord((at.block(skill!.block) as Block).payload).mediaType, "text/markdown")
  } finally {
    await cleanup()
  }
})

test("§19.5 the standard skills layout: a plain folder under skills/ travels whole as one tree — no SKILL.md requirement, no format reading", async () => {
  const { dir, records, blobs, bake, view, cleanup } = await rig()
  try {
    await mkdir(join(dir, "skills", "greet", "scripts"), { recursive: true })
    await writeFile(join(dir, "skills", "greet", "SKILL.md"), "---\nname: greet\ndescription: Greeting.\n---\nSay hello.")
    await writeFile(join(dir, "skills", "greet", "scripts", "hello.sh"), "echo hello")
    // a folder WITHOUT SKILL.md still travels — the bake knows the
    // layout, never the format; the convention is the manual's
    await mkdir(join(dir, "skills", "raw"), { recursive: true })
    await writeFile(join(dir, "skills", "raw", "notes.txt"), "no entry point, still one tree")
    await boot(records, blobs, await bake())
    const { at, store } = await view()
    const greet = store.get(storeKeyFrom("skills/greet"))
    assert.ok(greet !== undefined)
    assert.deepEqual(
      decodeTree((at.block(greet.block) as Block).payload).map((entry) => entry.path),
      ["SKILL.md", "scripts/hello.sh"],
    )
    assert.ok(store.get(storeKeyFrom("skills/raw")) !== undefined)
  } finally {
    await cleanup()
  }
})

test("§19.1 imported blocks alone never suppress boot; reopening never replays it", async () => {
  const { records, blobs, bake, view, cleanup } = await rig()
  try {
    const stray = Block.create({
      type: MESSAGE_TYPE,
      payload: { role: "user", parts: [{ kind: "text", text: "imported" }] },
      provenance: { kind: "adapter", data: null },
      parents: [],
    })
    await records.commit({ blocks: [stray], headChanges: [] })
    const bundle = await bake()
    await boot(records, blobs, bundle)
    const first = await view()
    await boot(records, blobs, bundle)
    const second = await view()
    assert.equal(second.state.tip, first.state.tip)
    assert.equal(second.state.epoch, first.state.epoch)
  } finally {
    await cleanup()
  }
})

test("§19.2 boot stores through ordinary machine-authored sys_store pairs — no privileged format", async () => {
  const { records, blobs, bake, view, cleanup } = await rig()
  try {
    await boot(records, blobs, await bake())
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
  const { dir, records, blobs, bake, view, cleanup } = await rig()
  try {
    await boot(records, blobs, await bake())
    const before = await view()
    await writeSeed(dir, "Answer at length, with care.", "You echo the given word back.")
    await mkdir(join(dir, "tools", "shout"), { recursive: true })
    await writeFile(join(dir, "tools", "shout", "schema.json"), JSON.stringify({ description: "shout a word" }))
    await writeFile(join(dir, "tools", "shout", "main"), "You shout the given word.")
    await boot(records, blobs, await bake())
    const after = await view()
    assert.ok(after.store.get(storeKeyFrom("tools/shout")) !== undefined) // added
    const instructionBefore = before.store.get(storeKeyFrom("prompts/style"))
    const instructionAfter = after.store.get(storeKeyFrom("prompts/style"))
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
  const { records, blobs, bake, view, cleanup } = await rig()
  try {
    const bundle = await bake()
    await boot(records, blobs, bundle)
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
    await boot(records, blobs, bundle)
    const after = await view()
    const echo = after.store.get(storeKeyFrom("tools/echo"))
    assert.deepEqual(echo?.block, own.id) // the Model's change stands
  } finally {
    await cleanup()
  }
})

test("§19.5 the seed's other half: a machine-authored entry the seed no longer carries CLEARS at boot; a relinquished one stands — no deleted tool survives as a trap", async () => {
  const { dir, records, blobs, bake, view, cleanup } = await rig()
  try {
    await boot(records, blobs, await bake())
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
    await boot(records, blobs, await bake())
    const after = await view()
    assert.equal(after.store.get(storeKeyFrom("tools/echo")), undefined, "the machine-authored entry cleared with its seed")
    assert.deepEqual(after.store.get(storeKeyFrom("tools/mine"))?.block, own.id, "the model's own standing entry is not the seed's to take down")
    assert.ok(after.store.get(storeKeyFrom("prompts/style")) !== undefined, "seeded entries stand untouched")
    // Idempotent: a rescan clears nothing twice.
    const tipAfter = after.state.tip
    await boot(records, blobs, await bake())
    assert.equal((await view()).state.tip, tipAfter)
  } finally {
    await cleanup()
  }
})

test("§19.5 the bake and the store door cannot drift: a defective descriptor refuses at bake, a readable one stores canonically", async () => {
  const { dir, records, blobs, bake, view, cleanup } = await rig()
  try {
    // a descriptor whose schema no reading disambiguates refuses at bake
    // with the write door's own fault — never a booted invisible tool
    await writeFile(
      join(dir, "tools", "echo", "schema.json"),
      JSON.stringify({ description: "echo", input: { type: "object", required: 7 } }),
    )
    await assert.rejects(bake, (e: unknown) => isFault(e) && e.fault.code === "tool_schema_invalid")
    // a descriptor the readings canonicalize stores the canonical form —
    // the same §17 Priors coercions the live write door applies
    await writeFile(
      join(dir, "tools", "echo", "schema.json"),
      JSON.stringify({ name: "echo", description: "echo", input: { type: "object", additionalProperties: "false" } }),
    )
    await boot(records, blobs, await bake())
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

test("§19.2/§9.4 genesis establishes the Window boundary: boot plumbing never enters composed messages — the seed speaks through the standing prompt and the table", async () => {
  const { records, blobs, bake, cleanup } = await rig()
  try {
    await boot(records, blobs, await bake())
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
      blobs,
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
    assert.ok(system.includes("I am the seeded machine.")) // identity stands through the standing declaration (§19.1)
    assert.ok(system.includes("Answer tersely.")) // instructions too
    assert.ok(context.tools.some((t) => t.name === "echo")) // tools ride as the table, never as history
  } finally {
    await cleanup()
  }
})

test("§17 eval-loop: a missing instruction lands in boot content — the seed teaches at the exact point of failure", async () => {
  // three live hunts across lines: main read output.json and
  // search_serper.py off the filesystem for store entities, and spawned
  // workers slept mid-assignment while their callers waited on nothing
  const seed = new URL("../../seed/", import.meta.url).pathname
  const readTool = await readFile(join(seed, "tools", "read_file", "main"), "utf8")
  assert.ok(readTool.includes("sys_load"), "a filesystem miss names the store road")
  const editTool = await readFile(join(seed, "tools", "edit_file", "main"), "utf8")
  assert.ok(editTool.includes("sys_load"), "an edit miss names load-then-re-store")
  // the .md hard-wraps lines, so the pins read the flowed text
  const machineMd = (await readFile(join(seed, "prompts", "machine.md"), "utf8")).replace(/\s+/g, " ")
  assert.ok(machineMd.includes("nothing wakes it by itself"), "the caller learns that a wordy daemon sleeps until driven")
  assert.ok(machineMd.includes("ending is ONE pass"), "the daemon learns that final words and sys_close ride one pass")
  assert.ok(machineMd.includes("ONE-SHOT by default"), "the caller learns that answering ends a worker")
  // a live head spawned an agent on the STRING "tools/….prompt" — the
  // filename ran as the whole standing prompt while the file's blob sat
  // pinned in the write result's files field
  assert.ok(machineMd.includes("A path is the workspace's name, never the machine's"), "a path string in a value parameter is a literal, not a name")
  const patternsMd = (await readFile(join(seed, "skills", "patterns", "SKILL.md"), "utf8")).replace(/\s+/g, " ")
  assert.ok(patternsMd.includes("Prefer the smallest shape that answers"), "the chooser law heads the pattern instruction")
  assert.ok(patternsMd.includes("Storing IS handing"), "the corpus hand-off rides store inheritance")
  assert.ok(patternsMd.includes("ids are universal"), "results return by id — keys die with their line")
  // the hello-world line: a lawful Node file was faulted twice for a
  // missing #!, and a bare spawn ack let the model narrate success over
  // a crash that landed one pass later
  assert.ok(machineMd.includes("needs no `#!`"), "a typed file runs by its declared type — the redundant marker died")
  assert.ok(machineMd.includes("launch watch"), "a launch death lands in the same view as the spawn ack")
  const toolsMd = (await readFile(join(seed, "skills", "tool-authoring", "SKILL.md"), "utf8")).replace(/\s+/g, " ")
  assert.ok(toolsMd.includes("needs no `#!`"), "a typed file block is a program at the tool seam too")
  // the background line: an image's canonical id written as literal
  // content, and a static server 500ing every __dirname-relative asset
  assert.ok(machineMd.includes("graph:"), "the insertion pointer is taught at the workspace seam")
  assert.ok(machineMd.includes("cwd-relative"), "workspace files reach a program through its cwd — the sandbox law, taught where the model spawns")
  assert.ok(toolsMd.includes("the call keeps the address"), "insertion never retypes content into the record")
  // the Ctrl+C line: a running server was simply gone after a dev restart
  assert.ok(machineMd.includes("revives them at boot"), "a service survives the machine — suspend at shutdown, revive at boot")
})
