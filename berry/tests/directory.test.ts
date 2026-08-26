import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { ScriptedModel } from "../adapters/scripted-model.ts"
import { FileSystem } from "../adapters/file-system.ts"
import { VolatileHead } from "../adapters/volatile-head.ts"
import { Machine } from "../machine.ts"
import { Bundle } from "../memory/bundle.ts"
import { Memory } from "../memory/memory.ts"
import { Tools } from "../world/tool.ts"
import { FileGraph, FileTools, mediaTypeOf } from "../world/files.ts"

const MACHINE_LIMITS = { contextWindow: 120_000, outputWindow: 120_000, zipper: 16_000 }

test("FileSystem round-trips a nested directory through one closed graph", (t) => {
  const source = mkdtempSync(join(tmpdir(), "berry-source-"))
  const target = mkdtempSync(join(tmpdir(), "berry-target-"))
  t.after(() => {
    rmSync(source, { recursive: true })
    rmSync(target, { recursive: true })
  })
  mkdirSync(join(source, "nested"))
  mkdirSync(join(source, "empty"))
  writeFileSync(join(source, "a.txt"), "alpha")
  writeFileSync(join(source, "nested", "b.bin"), new Uint8Array([0, 1, 2, 255]))
  const sourceMemory = Memory.volatile()
  const root = new FileGraph(sourceMemory).capture(new FileSystem({ root: source, mediaType: mediaTypeOf }).read("."))
  const bundle = Bundle.decode(Bundle.capture(sourceMemory, [root]).encode())
  const targetMemory = Memory.volatile()
  const [installed] = bundle.install(targetMemory)
  assert.equal(installed?.value, root.value)
  new FileSystem({ root: target, mediaType: mediaTypeOf }).write(".", new FileGraph(targetMemory).project(root))
  assert.equal(readFileSync(join(target, "a.txt"), "utf8"), "alpha")
  assert.deepEqual([...readFileSync(join(target, "nested", "b.bin"))], [0, 1, 2, 255])
  assert.equal(statSync(join(target, "empty")).isDirectory(), true)
})

test("a transferred namespace Tree exposes system.md by a typed address", (t) => {
  const source = mkdtempSync(join(tmpdir(), "berry-namespace-"))
  t.after(() => rmSync(source, { recursive: true }))
  writeFileSync(join(source, "system.md"), "system words")
  writeFileSync(join(source, "routine.md"), "routine words")
  const sourceMemory = Memory.volatile()
  const root = new FileGraph(sourceMemory).capture(new FileSystem({ root: source, mediaType: mediaTypeOf }).read("."))
  const memory = Memory.volatile()
  const machine = new Machine({ machineId: "directory", limits: MACHINE_LIMITS, memory, model: new ScriptedModel([]), tools: new Tools([]), head: new VolatileHead() })
  machine.start(Bundle.capture(sourceMemory, [root]))
  assert.match(machine.context().system.text, /system words/)
  assert.equal(memory.get(root)?.parents.length, 2)
})

test("workspace file tools use the same Payload and nested Tree normalization", async (t) => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-workspace-"))
  t.after(() => rmSync(workspace, { recursive: true }))
  mkdirSync(join(workspace, "nested"))
  writeFileSync(join(workspace, "nested", "code.ts"), "first\nsecond\nthird\n")
  const bytes = new Uint8Array(600_000)
  for (let at = 0; at < bytes.length; at += 1) bytes[at] = at % 251
  writeFileSync(join(workspace, "nested", "source.bin"), bytes)

  const memory = Memory.volatile()
  const graph = new FileGraph(memory)
  const tools = new FileTools({ files: new FileSystem({ root: workspace, mediaType: mediaTypeOf }), graph }).tools
  const readFile = tools.find((tool) => tool.definition.name === "read_file")
  const pinFile = tools.find((tool) => tool.definition.name === "pin_file")
  const writeFile = tools.find((tool) => tool.definition.name === "write_file")
  const pinTree = tools.find((tool) => tool.definition.name === "pin_tree")
  const writeTree = tools.find((tool) => tool.definition.name === "write_tree")
  assert.ok(readFile !== undefined && pinFile !== undefined && writeFile !== undefined && pinTree !== undefined && writeTree !== undefined)

  const read = await readFile.invoke({ path: "nested/code.ts", offset: 2, limit: 1 })
  assert.equal(read.some((part) => part.kind === "block"), false)
  assert.equal(read.find((part) => part.kind === "text")?.kind === "text" ? read.find((part) => part.kind === "text")?.text : undefined, "2\tsecond")
  const readState = read.find((part) => part.kind === "json")
  assert.deepEqual(readState?.kind === "json" ? readState.value : undefined, {
    ok: true,
    path: "nested/code.ts",
    mediaType: "text/typescript",
    size: 19,
    offset: 2,
    lines: 1,
    total: 3,
    next: 3,
  })
  await assert.rejects(readFile.invoke({ path: "nested/source.bin" }), /pin_file admits binary bytes/)

  const pinned = await pinFile.invoke({ path: "nested/source.bin" })
  const pinnedState = pinned.find((part) => part.kind === "json")
  const payloadPart = pinned.find((part) => part.kind === "block")
  assert.ok(payloadPart?.kind === "block")
  assert.deepEqual(pinnedState?.kind === "json" ? pinnedState.value : undefined, {
    ok: true,
    path: "nested/source.bin",
    mediaType: "application/octet-stream",
    size: 600_000,
    bindings: ["nested/source.bin"],
  })
  const payload = memory.get(payloadPart.block)
  assert.equal(payload?.body.kind, "bytes")
  assert.equal(payload.body.kind === "bytes" ? payload.body.chunks.length : 0, 3)
  const payloadWord = `#${payloadPart.block.digest.slice(0, 12)}`
  await writeFile.invoke({ path: "copy.bin", from: payloadWord }, undefined, {
    output: payloadPart.block,
    at: 0,
    tool: "write_file",
    args: { path: "copy.bin", from: payloadWord },
    references: new Map([[payloadWord, payloadPart.block]]),
  })
  assert.deepEqual(readFileSync(join(workspace, "copy.bin")), Buffer.from(bytes))

  const pinnedTree = await pinTree.invoke({ path: "nested" })
  assert.deepEqual(pinnedTree.find((part) => part.kind === "json")?.value, { ok: true, path: "nested", kind: "tree", bindings: ["nested"] })
  const treePart = pinnedTree.find((part) => part.kind === "block")
  assert.ok(treePart?.kind === "block")
  const treeWord = `#${treePart.block.digest.slice(0, 12)}`
  await writeTree.invoke({ path: "exported", from: treeWord }, undefined, {
    output: treePart.block,
    at: 0,
    tool: "write_tree",
    args: { path: "exported", from: treeWord },
    references: new Map([[treeWord, treePart.block]]),
  })
  assert.deepEqual(readFileSync(join(workspace, "exported", "source.bin")), Buffer.from(bytes))
})

test("file paths are derived into Tree edges and ambiguous paths are refused", () => {
  const memory = Memory.volatile()
  const graph = new FileGraph(memory)
  const root = graph.capturePaths([
    { path: "images/a.png", mediaType: "image/png", bytes: new Uint8Array([1, 2]) },
    { path: "notes/readme.md", mediaType: "text/markdown", bytes: new TextEncoder().encode("hello") },
  ])
  const node = graph.project(root)
  assert.equal(node.kind, "tree")
  assert.deepEqual(node.kind === "tree" ? node.entries.map((entry) => entry.label) : [], ["images", "notes"])
  assert.throws(() => graph.capturePaths([
    { path: "same", mediaType: "text/plain", bytes: new Uint8Array([1]) },
    { path: "same/child", mediaType: "text/plain", bytes: new Uint8Array([2]) },
  ]), /crosses a file/)
})
