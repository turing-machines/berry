import { test } from "node:test"
import assert from "node:assert/strict"
import { createWriteStream, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Hash, Json } from "../tape/hash.ts"
import type { HandlerOutcome } from "../processor/tools.ts"
import type { Completion } from "../tape/block.ts"
import { contentOfBody, draftOf } from "../tape/block.ts"
import { openTape } from "../tape/tape.ts"
import { bundleOf } from "../tape/bundle.ts"
import { MemoryBlobStore, MemoryMedium } from "../adapters/memory-storage.ts"
import type { Context } from "../processor/compile.ts"
import type { Model } from "../model/model.ts"
import type { RefStore } from "../processor/ref.ts"
import { createProcessor } from "../processor/processor.ts"
import { addressOf } from "../processor/address.ts"
import { entriesOf } from "../tape/tree.ts"
import { TREE_TOOL, treeStore } from "../world/tree.ts"
import { DECLARATION_ENTRY } from "../world/port.ts"
import { importBundle } from "../world/bundle.ts"
import { mappedLeaves, treeDrafts } from "../scripts/directory.ts"
import { bundleFileOf, openMachine } from "../machine.ts"
import { mediaTypeOfPath } from "../server/wire.ts"

/**
 * The machine's start, witnessed: it takes a CLOSURE (a bundle) or
 * nothing — the tape is its memory, it knows no directory and no disk;
 * from the bundle it is born with the genesis naming the image's root and
 * the image's `system.md` as the declaration; from nothing, the bare
 * genesis — an empty declaration, no name under it; a restart restores
 * the line; a changed image births a new line that names the old head;
 * the machine's directory holds the tape, its leaves and the durable root
 * and nothing else. Beside it the world's `tree` word.
 */

const rig = () => {
  const tape = openTape(new MemoryMedium(), new MemoryBlobStore())
  return { tape }
}

/** The seed's road in a test: a directory folded by the utility, the bundle streamed from the fold — a fresh stream each time. */
const folded = async (dir: string): Promise<AsyncIterable<Uint8Array>> => {
  const leaves = mappedLeaves()
  const { drafts } = await treeDrafts(dir, leaves, mediaTypeOfPath)
  return bundleOf(drafts, leaves)
}

/** A deterministic oracle over the windows it is shown. */
const scripted = (table: (context: Context, turn: number) => Completion): Model & { seen: Context[] } => {
  const model = {
    seen: [] as Context[],
    async complete(context: Context): Promise<Completion> {
      model.seen.push(context)
      return table(context, model.seen.length)
    },
  }
  return model
}
const memoryRef = (): RefStore => {
  let held: Hash | undefined
  return { read: () => held, write: (hash) => void (held = hash) }
}
const say = (text: string): Completion => ({ stop: "halt", content: [{ kind: "text", text }] })
const load = (args: Readonly<{ [key: string]: string }>): Completion => ({ stop: "halt", content: [{ kind: "text", text: "reading" }], call: { tool: "load", args } })
const lastTool = (context: Context): string => [...context.messages].reverse().find((m) => m.role === "tool")?.blocks.map((b) => (b.type === "tool_result" ? b.content : "")).join("") ?? ""

test("the genesis names the image: its root is visible in the system text as an address; the tree reads as its names beside their addresses and a file is reached by loading its address, hop by hop; the names inside a loaded tree render as addresses and are visible", async () => {
  const dir = mkdtempSync(join(tmpdir(), "berry-tree-"))
  try {
    writeFileSync(join(dir, "ROUTINE.md"), "# researcher\nread widely.", "utf8")
    const steps = join(dir, "steps")
    const deep = join(steps, "deep")
    mkdirSync(deep, { recursive: true })
    writeFileSync(join(steps, "one.md"), "step one", "utf8")
    writeFileSync(join(deep, "three.md"), "step three", "utf8")
    const { tape } = rig()
    const root = (await importBundle(tape, await folded(dir), 1_000_000)).at(-1) as Hash
    const addressIn = (text: string): string | undefined => /\[(#[0-9a-f]{12,64}) data/.exec(text)?.[1]
    const model = scripted((context, turn) => {
      const image = addressIn(context.system) ?? "#000000000000"
      if (turn === 1) return load({ address: image }) // the tree itself: its entries, children as addresses
      if (turn === 2) return load({ address: /"steps":"(#[0-9a-f]{12,64})"/.exec(lastTool(context))?.[1] ?? "#000000000000" }) // a name rendered inside the loaded tree
      if (turn === 3) return load({ address: /"deep":"(#[0-9a-f]{12,64})"/.exec(lastTool(context))?.[1] ?? "#000000000000" })
      if (turn === 4) return load({ address: /"three\.md":"(#[0-9a-f]{12,64})"/.exec(lastTool(context))?.[1] ?? "#000000000000" })
      if (turn === 5) return load({ address: "#000000000000" }) // an address the window never showed
      return say("done")
    })
    const processor = createProcessor({ tape, ref: memoryRef(), model, tools: [] })
    const genesis = processor.genesis([{ kind: "text", text: "you are a test machine; your image: " }, { kind: "block", block: root }])
    const first = processor.compile(genesis)
    assert.match(first.system, /your image: \{"tools":"#[0-9a-f]{12}"\} \[#[0-9a-f]{12} data \d+ch\] \[#[0-9a-f]{12} data \d+ch\]$/) // the system block's names render as addresses — the image's root, then the declarations the processor added…
    assert.equal(first.addresses.get(addressOf(root)), root) // …and are visible
    await processor.run(genesis, { handlers: {}, budget: 12 })
    assert.equal(model.seen.length, 6)
    assert.match(lastTool(model.seen[1] as Context), /"tree":\{"ROUTINE\.md":"#[0-9a-f]{12}","steps":"#[0-9a-f]{12}"\}/) // no raw address in the window
    assert.match(lastTool(model.seen[2] as Context), /"deep":"#[0-9a-f]{12}"/) // the child tree, reached by a name the loaded tree rendered
    assert.match(lastTool(model.seen[3] as Context), /"three\.md":"#[0-9a-f]{12}"/)
    assert.match(lastTool(model.seen[4] as Context), /step three/) // the leaf, three loads down
    assert.match(lastTool(model.seen[5] as Context), /address_not_found/) // an unshown address is refused
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})


test("the start takes a closure or nothing: from a bundle the machine is born with the genesis naming the image's root and its `system.md` as the declaration, nothing of the seed in the machine's directory; a restart restores the line; a changed image births a new line that names the old head; from nothing, the bare genesis", async () => {
  const seed = mkdtempSync(join(tmpdir(), "berry-seed-"))
  const dir = mkdtempSync(join(tmpdir(), "berry-machine-"))
  const bare = mkdtempSync(join(tmpdir(), "berry-bare-"))
  try {
    writeFileSync(join(seed, DECLARATION_ENTRY), "You are a seed-born test machine.", "utf8")
    writeFileSync(join(seed, "x.md"), "do x", "utf8")
    const options = { dir, modelName: "gpt-4o-mini", budget: 4, httpMs: 1000, inlineLimit: 1000, env: { OPENROUTER_API_KEY: "test-key" } }
    const born = await openMachine({ ...options, image: await folded(seed) })
    assert.equal(born.port.boot, "born")
    assert.deepEqual(readdirSync(dir).sort(), ["blobs", "head", "tape.log"]) // the machine: its tape, its leaves, its root — nothing of the seed, no disk
    assert.ok(born.image)
    const genesis = born.tape.read(born.port.registers.tag)!
    assert.deepEqual(contentOfBody(genesis.body).find((part) => part.kind === "block"), { kind: "block", block: born.image }) // the genesis names the image
    const sight = born.processor.compile(born.port.registers)
    assert.match(sight.system, /^You are a seed-born test machine\./)
    assert.equal(sight.addresses.get(addressOf(born.image as Hash)), born.image)
    assert.ok(entriesOf(born.tape.read(born.image as Hash)!.body)!["x.md"])
    // a restart restores the very line (the same image taken again collapses onto the records that stand)
    const again = await openMachine({ ...options, image: await folded(seed) })
    assert.equal(again.port.boot, "restored")
    assert.deepEqual(again.port.registers, born.port.registers)
    // a changed image: the next power-on is a boot, not a resume — a new line naming the old head
    writeFileSync(join(seed, DECLARATION_ENTRY), "You are the same machine, reborn.", "utf8")
    const reborn = await openMachine({ ...options, image: await folded(seed) })
    assert.equal(reborn.port.boot, "reborn")
    assert.notEqual(reborn.port.registers.tag, born.port.registers.tag)
    const rebirth = reborn.tape.read(reborn.port.registers.tag)!
    const named = contentOfBody(rebirth.body).flatMap((part) => (part.kind === "block" ? [part.block] : []))
    assert.deepEqual(named, [reborn.image, born.port.registers.head, reborn.processor.declarations]) // the new image, the chain it ran before, the declarations
    assert.match(reborn.processor.compile(reborn.port.registers).system, /^You are the same machine, reborn\./)
    // and the rebirth is the durable root: a fourth power-on restores it
    const kept = await openMachine({ ...options, image: await folded(seed) })
    assert.equal(kept.port.boot, "restored")
    assert.deepEqual(kept.port.registers, reborn.port.registers)
    // no closure at all: the bare genesis — an empty declaration, no name under it
    const naked = await openMachine({ ...options, dir: bare })
    assert.equal(naked.port.boot, "born")
    assert.equal(naked.image, undefined)
    const bareGenesis = naked.tape.read(naked.port.registers.tag)!
    // the bare genesis: an empty declaration, no image, no previous — and the one role every machine is born holding: its declarations
    assert.deepEqual(contentOfBody(bareGenesis.body), [{ kind: "text", text: "" }, { kind: "json", value: { tools: naked.processor.declarations } }, { kind: "block", block: naked.processor.declarations }])
    assert.match(naked.processor.compile(naked.port.registers).system, /^\{"tools":"#[0-9a-f]{12}"\} \[#[0-9a-f]{12} data \d+ch\]$/)
    // a bundle file is the same start, streamed (BERRY_IMAGE through the composition root)
    const file = join(tmpdir(), `berry-image-${process.pid}.bundle`)
    await pipeline(Readable.from(await folded(seed)), createWriteStream(file))
    try {
      const fromFile = await openMachine({ ...options, image: bundleFileOf(file) })
      assert.equal(fromFile.port.boot, "restored")
      assert.deepEqual(fromFile.port.registers, reborn.port.registers)
    } finally {
      rmSync(file, { force: true })
    }
    // THE ROLES ARE SAID: a line born under an image and started again with none is reborn once — bare, naming the previous
    // head — and the next bare start RESTORES it (the genesis says `previous`, not `image`; a position would have lied)
    const bareAgain = await openMachine(options)
    assert.equal(bareAgain.port.boot, "reborn")
    const bareRebirth = bareAgain.tape.read(bareAgain.port.registers.tag)!
    assert.deepEqual(contentOfBody(bareRebirth.body)[1], { kind: "json", value: { previous: reborn.port.registers.head, tools: bareAgain.processor.declarations } })
    assert.equal((await openMachine(options)).port.boot, "restored")
    // and a line born bare, started under an image, is reborn under it
    const imaged = await openMachine({ ...options, dir: bare, image: await folded(seed) })
    assert.equal(imaged.port.boot, "reborn")
    assert.equal(imaged.image !== undefined && contentOfBody(imaged.tape.read(imaged.port.registers.tag)!.body)[1]?.kind === "json", true)
    // CHANGED DECLARATIONS ARE A CHANGED BIRTH: the same image, the same root, but another device table (web-search now declared —
    // a key in the environment) — the line is reborn, its genesis naming the new declarations and the previous head
    const redeclared = await openMachine({ ...options, dir: bare, image: await folded(seed), env: { ...options.env, SERPER_API_KEY: "k" } })
    assert.equal(redeclared.port.boot, "reborn")
    assert.notEqual(redeclared.processor.declarations, imaged.processor.declarations)
    assert.deepEqual(redeclared.processor.compile(redeclared.port.registers).tools.map((t) => t.name).at(-1), "web-search")
    assert.equal((await openMachine({ ...options, dir: bare, image: await folded(seed), env: { ...options.env, SERPER_API_KEY: "k" } })).port.boot, "restored")
  } finally {
    rmSync(seed, { recursive: true, force: true })
    rmSync(dir, { recursive: true, force: true })
    rmSync(bare, { recursive: true, force: true })
  }
})

test("the model composes a tree of records it can see (`tree`): a name that is not a segment or a value that is not a visible address is refused, the tree stands before the pair that names it, and it reads back as a tree whose children the model loads by address", async () => {
  const { tape } = rig()
  let stored: string | undefined // the stored record's address, as the store's pair showed it
  const model = scripted((context, turn) => {
    if (turn === 2) stored = /\[(#[0-9a-f]{12}) data/.exec(lastTool(context))?.[1]
    if (turn === 1) return { stop: "halt", content: [{ kind: "text", text: "keep" }], call: { tool: "store", args: { text: "the plan" } } }
    if (turn === 2) return { stop: "halt", content: [{ kind: "text", text: "shelve" }], call: { tool: "tree", args: { tree: { "plan.md": stored ?? "#000000000000", "../escape": stored ?? "#000000000000" } } } }
    if (turn === 3) return { stop: "halt", content: [{ kind: "text", text: "shelve" }], call: { tool: "tree", args: { tree: { "plan.md": stored ?? "#000000000000" } } } }
    if (turn === 4) return load({ address: /\[(#[0-9a-f]{12}) data/.exec(lastTool(context))?.[1] ?? "#000000000000" })
    if (turn === 5) return load({ address: /"plan\.md":"(#[0-9a-f]{12,64})"/.exec(lastTool(context))?.[1] ?? "#000000000000" })
    return say(lastTool(context).includes("the plan") ? "shelved" : "lost")
  })
  const processor = createProcessor({ tape, ref: memoryRef(), model, tools: [TREE_TOOL] })
  const end = await processor.run(processor.genesis([{ kind: "text", text: "sys" }]), { handlers: { tree: treeStore }, budget: 10 })
  assert.match(lastTool(model.seen[2] as Context), /tree_invalid/) // "../escape" is no name
  assert.match(lastTool(model.seen[3] as Context), /\[#[0-9a-f]{12} data/) // the tree's address came back in the pair
  assert.match(lastTool(model.seen[4] as Context), /"plan\.md":"#[0-9a-f]{12}"/) // the tree's entries, the child by address
  assert.match(lastTool(model.seen[5] as Context), /the plan/) // and the child read
  assert.deepEqual((tape.read(end.head)!.body as { completion: Completion }).completion.content[0], { kind: "text", text: "shelved" })
})


test("the tree's argument reads whole — the object the schema declares and the list spellings a live model's priors write (name/address alternating, `name>#address`, singleton objects, addresses alone named by position); an item that names no record is the one refusal, and it teaches store", () => {
  const a = `sha256:${"a".repeat(64)}` as Hash
  const b = `sha256:${"b".repeat(64)}` as Hash
  const [ha, hb] = [addressOf(a), addressOf(b)]
  const addresses = new Map<string, Hash>([[ha, a], [hb, b]])
  const readAs = (tree: Json): Json => {
    const out = treeStore({ read: () => undefined, registers: { head: a, base: a, tag: a, frame: undefined }, addresses, args: { tree }, call: a }) as HandlerOutcome
    const first = out.appends?.[0] === undefined ? undefined : contentOfBody(out.appends[0].body)[0]
    return first?.kind === "json" ? (first.value as { tree: Json }).tree : (out.content[0] as { value: Json }).value
  }
  const canonical = { one: a, two: b }
  assert.deepEqual(readAs({ one: ha, two: hb }), canonical)
  assert.deepEqual(readAs({ item: ["one", ha, "two", hb] }), canonical)
  assert.deepEqual(readAs({ item: [`one>${ha}`, `two → ${hb}`] }), canonical)
  assert.deepEqual(readAs([{ one: ha }, { two: hb }]), canonical)
  assert.deepEqual(readAs({ item: [ha, hb] }), { "1": a, "2": b })
  assert.deepEqual(readAs({}), {}) // an empty tree is a tree
  const names = readAs({ item: ["read-jetbrains", "read-habr"] }) as { fault: string; observed: string; expected: string }
  assert.equal(names.fault, "tree_invalid")
  assert.equal(names.observed, '"read-jetbrains"') // the item that read as nothing
  assert.match(names.expected, /store \{ text \}/)
  const placeholder = readAs({ "read-habr": "read-habr" }) as { fault: string; observed: string }
  assert.equal(placeholder.fault, "tree_invalid")
  assert.match(placeholder.observed, /read-habr/)
  assert.equal((readAs(undefined as unknown as Json) as { fault: string }).fault, "tree_invalid") // no argument at all
})
