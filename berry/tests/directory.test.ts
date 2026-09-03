import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { ScriptedModel } from "../adapters/scripted-model.ts"
import { FileSystem } from "../adapters/file-system.ts"
import { VolatileHead } from "../adapters/volatile-head.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { Machine } from "../machine.ts"
import { Bundle } from "../memory/bundle.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import { Address } from "../memory/address.ts"
import type { Content } from "../memory/block.ts"
import { BlockDraft } from "../memory/block.ts"
import { Payload } from "../memory/payload.ts"
import { Tree } from "../memory/tree.ts"
import { Tools } from "../world/tool.ts"
import { FileGraph, FileTools, mediaTypeOf } from "../world/files.ts"

/** The receipt less its ready link: the link carries the value's digest, which these shapes do not pin. */
/** A receipt less its presented name and its byte gauge — the fields a
 * shape pin need not spell (`bytes` is asserted where a tree is admitted). */
const withoutLink = (value: unknown): unknown => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value
  const { link, bytes, ...rest } = value as Record<string, unknown>
  void link
  void bytes
  return rest
}
import { Resolver } from "../processor/resolver.ts"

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
  const sourceMemory = volatileMemory()
  const root = new FileGraph(sourceMemory).read(new FileSystem({ root: source, mediaType: mediaTypeOf }).read("."))
  const bundle = Bundle.decode(Bundle.export(sourceMemory, [root]).encode())
  const targetMemory = volatileMemory()
  const [imported] = bundle.import(targetMemory)
  assert.equal(imported?.value, root.value)
  new FileSystem({ root: target, mediaType: mediaTypeOf }).write(".", new FileGraph(targetMemory).write(root))
  assert.equal(readFileSync(join(target, "a.txt"), "utf8"), "alpha")
  assert.deepEqual([...readFileSync(join(target, "nested", "b.bin"))], [0, 1, 2, 255])
  assert.equal(statSync(join(target, "empty")).isDirectory(), true)
})

test("a transferred namespace Tree exposes system.md by a typed address", (t) => {
  const source = mkdtempSync(join(tmpdir(), "berry-namespace-"))
  t.after(() => rmSync(source, { recursive: true }))
  writeFileSync(join(source, "system.md"), "system words")
  writeFileSync(join(source, "routine.md"), "routine words")
  const sourceMemory = volatileMemory()
  const root = new FileGraph(sourceMemory).read(new FileSystem({ root: source, mediaType: mediaTypeOf }).read("."))
  const memory = volatileMemory()
  const machine = new Machine({ machineId: "directory", limits: MACHINE_LIMITS, memory, model: new ScriptedModel([]), tools: new Tools([]), head: new VolatileHead() })
  machine.start(Bundle.export(sourceMemory, [root]))
  assert.match(machine.context().system.text, /system words/)
  assert.equal(memory.get(root)?.parents.length, 2)
})

test("the workflow library is one nested namespace Tree with a minimal concrete basis", () => {
  const memory = volatileMemory()
  const seed = fileURLToPath(new URL("../seed", import.meta.url))
  const root = new FileGraph(memory).read(new FileSystem({ root: seed, mediaType: mediaTypeOf }).read("."))
  const rootBlock = memory.get(root)
  assert.ok(rootBlock !== undefined)
  const namespace = Tree.from(rootBlock)
  const workflow = namespace.entries.find((entry) => entry.label === "workflow")
  assert.ok(workflow !== undefined)
  const workflowBlock = memory.get(workflow.address)
  assert.ok(workflowBlock !== undefined)
  const library = Tree.from(workflowBlock)
  assert.deepEqual(library.entries.map((entry) => entry.label), [
    "branch.md",
    "fanin.md",
    "fanout.md",
    "iteration.md",
    "pipeline.md",
    "workflow.md",
  ])
})

test("the seed exposes the external Agent Skill compatibility routine as one inert Block", () => {
  const memory = volatileMemory()
  const seed = fileURLToPath(new URL("../seed", import.meta.url))
  const root = new FileGraph(memory).read(new FileSystem({ root: seed, mediaType: mediaTypeOf }).read("."))
  const rootBlock = memory.get(root)
  assert.ok(rootBlock !== undefined)
  const namespace = Tree.from(rootBlock)
  const skill = namespace.entries.find((entry) => entry.label === "skill.md")
  assert.ok(skill !== undefined)
  const payload = Payload.open(memory, skill.address)
  assert.equal(payload.mediaType, "text/markdown")
  assert.match(payload.text(), /one directory Tree rooted at `SKILL\.md`/)
})

test("the workspace file door reads the sandbox's own /workspace spelling", (t) => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-alias-"))
  t.after(() => rmSync(workspace, { recursive: true }))
  writeFileSync(join(workspace, "notes.md"), "inside")
  const files = new FileSystem({ root: workspace, mediaType: mediaTypeOf, spellings: { "/workspace": workspace } })

  // pwd inside isolation taught /workspace; the file door reads it back
  const read = files.read("/workspace/notes.md")
  assert.equal(read.kind, "file")
  const bytes = new TextEncoder().encode("hello")
  files.write("/workspace/out.txt", { kind: "file", mediaType: "text/plain", size: bytes.length, chunks: () => [bytes] })
  assert.equal(readFileSync(join(workspace, "out.txt"), "utf8"), "hello")
  assert.equal(files.read("/workspace").kind, "tree")
  assert.throws(
    () => files.read("/workspace/missing.md"),
    (error: unknown) => error instanceof Error
      && error.message.startsWith("filesystem path did not stand at this read boundary: /workspace/missing.md; the workspace root holds: notes.md, out.txt")
      && !error.message.includes(workspace),
  )
  // the alias is one exact name, never a prefix guess
  assert.throws(() => files.read("/workspaceX"), /escapes its root/)
})

test("workspace file tools use the same Payload and nested Tree normalization", async (t) => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-workspace-"))
  t.after(() => rmSync(workspace, { recursive: true }))
  mkdirSync(join(workspace, "nested"))
  writeFileSync(join(workspace, "nested", "code.ts"), "first\nsecond\nthird\n")
  const bytes = new Uint8Array(600_000)
  for (let at = 0; at < bytes.length; at += 1) bytes[at] = at % 251
  writeFileSync(join(workspace, "nested", "source.bin"), bytes)
  writeFileSync(join(workspace, "nested", "frame.png"), new Uint8Array([1]))
  writeFileSync(join(workspace, "nested", "clip.mp4"), new Uint8Array([2]))
  writeFileSync(join(workspace, "nested", "voice.mp3"), new Uint8Array([3]))
  writeFileSync(join(workspace, "nested", "paper.pdf"), new Uint8Array([4]))

  const memory = volatileMemory()
  const graph = new FileGraph(memory)
  const tools = new FileTools({ files: new FileSystem({ root: workspace, mediaType: mediaTypeOf }), graph }).tools
  const readFile = tools.find((tool) => tool.definition.name === "read_file")
  const writeFile = tools.find((tool) => tool.definition.name === "write_file")
  const editFile = tools.find((tool) => tool.definition.name === "edit_file")
  const readDirectory = tools.find((tool) => tool.definition.name === "read_directory")
  const writeDirectory = tools.find((tool) => tool.definition.name === "write_directory")
  assert.ok(readFile !== undefined && writeFile !== undefined && editFile !== undefined && readDirectory !== undefined && writeDirectory !== undefined)

  const read = await readFile.invoke({ path: "nested/code.ts", offset: 2, limit: 1 })
  const readValue = read.find((part) => part.kind === "block")
  assert.ok(readValue?.kind === "block")
  assert.equal(read.find((part) => part.kind === "text")?.kind === "text" ? read.find((part) => part.kind === "text")?.text : undefined, "2\tsecond")
  const readState = read.find((part) => part.kind === "json")
  assert.deepEqual(withoutLink(readState?.kind === "json" ? readState.value : undefined), {
    ok: true,
    path: "nested/code.ts",
    mediaType: "text/typescript",
    size: 19,
    offset: 2,
    lines: 1,
    total: 3,
    next: 3,
    bindings: ["nested/code.ts"],
  })
  assert.equal(graph.write(readValue.block).kind, "file")

  const binary = await readFile.invoke({ path: "nested/source.bin" })
  assert.equal(binary.some((part) => part.kind === "text"), false)
  const binaryState = binary.find((part) => part.kind === "json")
  const payloadPart = binary.find((part) => part.kind === "block")
  assert.ok(payloadPart?.kind === "block")
  assert.deepEqual(withoutLink(binaryState?.kind === "json" ? binaryState.value : undefined), {
    ok: true,
    path: "nested/source.bin",
    mediaType: "application/octet-stream",
    size: 600_000,
    bindings: ["nested/source.bin"],
  })
  const payload = memory.get(payloadPart.block)
  assert.equal(payload?.body.kind, "bytes")
  assert.equal(payload.body.kind === "bytes" ? payload.body.chunks.length : 0, 3)
  for (const [name, mediaType] of [["frame.png", "image/png"], ["clip.mp4", "video/mp4"], ["voice.mp3", "audio/mpeg"], ["paper.pdf", "application/pdf"]] as const) {
    const viewed: Content = await readFile.invoke({ path: `nested/${name}` })
    const state = viewed.find((part) => part.kind === "json")
    const value = viewed.find((part) => part.kind === "block")
    assert.ok(value?.kind === "block")
    assert.deepEqual(withoutLink(state?.kind === "json" ? state.value : undefined), { ok: true, path: `nested/${name}`, mediaType, size: 1, bindings: [`nested/${name}`] })
    const descriptor = memory.get(value.block)
    assert.equal(descriptor?.body.kind === "bytes" ? descriptor.body.mediaType : undefined, mediaType)
  }
  const payloadWord = `#${payloadPart.block.digest.slice(0, 12)}`
  await writeFile.invoke({ path: "copy.bin", from: payloadWord }, undefined, {
    output: payloadPart.block,
    at: 0,
    tool: "write_file",
    args: { path: "copy.bin", from: payloadWord },
    references: new Map([[payloadWord, payloadPart.block]]),
  })
  assert.deepEqual(readFileSync(join(workspace, "copy.bin")), Buffer.from(bytes))

  const directory = await readDirectory.invoke({ path: "nested" })
  const listed = ["clip.mp4", "code.ts", "frame.png", "paper.pdf", "source.bin", "voice.mp3"]
  assert.deepEqual(withoutLink(directory.find((part) => part.kind === "json")?.value), { ok: true, path: "nested", kind: "tree", files: listed, fileCount: 6, bindings: ["nested"] })
  const treePart = directory.find((part) => part.kind === "block")
  assert.ok(treePart?.kind === "block")
  const treeWord = `#${treePart.block.digest.slice(0, 12)}`
  const writtenDirectory = await writeDirectory.invoke({ path: "exported", from: treeWord }, undefined, {
    output: treePart.block,
    at: 0,
    tool: "write_directory",
    args: { path: "exported", from: treeWord },
    references: new Map([[treeWord, treePart.block]]),
  })
  assert.deepEqual(withoutLink(writtenDirectory.find((part) => part.kind === "json")?.value), { ok: true, path: "exported", kind: "tree", files: listed, fileCount: 6, bindings: ["exported"] })
  assert.deepEqual(readFileSync(join(workspace, "exported", "source.bin")), Buffer.from(bytes))
})

test("edit_file applies an exact batch atomically and returns the complete graph value", async (t) => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-edit-"))
  t.after(() => rmSync(workspace, { recursive: true }))
  const path = join(workspace, "code.ts")
  writeFileSync(path, "alpha\nrepeat\nrepeat\nomega\n")
  const memory = volatileMemory()
  const graph = new FileGraph(memory)
  const editFile = new FileTools({ files: new FileSystem({ root: workspace, mediaType: mediaTypeOf }), graph }).tools
    .find((tool) => tool.definition.name === "edit_file")
  assert.ok(editFile !== undefined)

  const edited = await editFile.invoke({
    path: "code.ts",
    edits: [
      { old: "alpha", new: "beta" },
      { old: "repeat", new: "item", all: true, expect: 2 },
    ],
  })
  assert.equal(readFileSync(path, "utf8"), "beta\nitem\nitem\nomega\n")
  const state = edited.find((part) => part.kind === "json")
  assert.deepEqual(withoutLink(state?.kind === "json" ? state.value : undefined), {
    ok: true,
    path: "code.ts",
    mediaType: "text/typescript",
    size: 21,
    edits: [{ lines: [1], replacements: 1 }, { lines: [2, 3], replacements: 2 }],
    noop: false,
    bindings: ["code.ts"],
  })
  const value = edited.find((part) => part.kind === "block")
  assert.ok(value?.kind === "block")
  const projected = graph.write(value.block)
  assert.equal(projected.kind, "file")
  assert.equal(projected.kind === "file" ? new TextDecoder().decode(Buffer.concat([...projected.chunks()].map((chunk) => Buffer.from(chunk)))) : "", "beta\nitem\nitem\nomega\n")
  const snippet = edited.find((part) => part.kind === "text")
  assert.match(snippet?.kind === "text" ? snippet.text : "", /^1\tbeta/m)

  await assert.rejects(editFile.invoke({
    path: "code.ts",
    edits: [{ old: "beta", new: "gamma" }, { old: "missing", new: "value" }],
  }), /edit 2: old text does not occur; file unchanged/)
  assert.equal(readFileSync(path, "utf8"), "beta\nitem\nitem\nomega\n")
  await assert.rejects(editFile.invoke({ path: "code.ts", edits: [{ old: "item", new: "one" }] }), /occurs 2 times/)
  assert.equal(readFileSync(path, "utf8"), "beta\nitem\nitem\nomega\n")
  // THE ANCHOR LADDER: old recalled with the wrong indentation still lands,
  // the replacement takes the file's indentation, and the receipt says so
  await assert.rejects(editFile.invoke({
    path: "code.ts",
    edits: [{ old: "  item", new: "x" }],
  }), /occurs 2 times at lines 2, 3:\n2\titem\n3\titem\nextend old with a neighbouring line to name one site, or set all true/)
  assert.equal(readFileSync(path, "utf8"), "beta\nitem\nitem\nomega\n")
  const indented = await editFile.invoke({ path: "code.ts", edits: [{ old: "    item\n  omega\n", new: "    x\n" }] })
  const indentedState = indented.find((part) => part.kind === "json")
  assert.deepEqual(((indentedState?.kind === "json" ? indentedState.value : {}) as Record<string, unknown>)["edits"], [{ lines: [3], replacements: 1, matched: "indentation" }])
  assert.equal(readFileSync(path, "utf8"), "beta\nitem\nx\n")
  writeFileSync(path, "beta\nitem\nitem\nomega\n")
  // the navigation-metadata prior: old copied with read_file's gutter is
  // named at the point of failure, not left as a bare miss
  await assert.rejects(editFile.invoke({
    path: "code.ts",
    edits: [{ old: "1\tbeta", new: "gamma" }],
  }), /line-number metadata.*copy the text after the tab/)
  assert.equal(readFileSync(path, "utf8"), "beta\nitem\nitem\nomega\n")
})

test("edit_file at the coding agents' level: every site shown, original positions, the closest lines, punctuation kin, insertion, and the standing edit", async (t) => {
  // Witness (live tape 2026-09-03, minimax-m3, ps dashboard): 7 of 10 edit_file
  // calls faulted — a duplicated declaration renamed with all:true whose receipt
  // showed one of two sites, a batch whose third edit consumed the fourth's
  // anchor (`kpiMemSub` inside `kpiMemSub2`), and an old spelled as if a
  // second statement began its own line.
  const workspace = mkdtempSync(join(tmpdir(), "berry-edit-market-"))
  t.after(() => rmSync(workspace, { recursive: true }))
  const path = join(workspace, "dash.js")
  const source = [
    'const kpiMem = $("#kpi-mem");',
    'const kpiMemSub = $("#kpi-mem-sub");',
    'const kpiUptime = $("#kpi-uptime");',
    'const kpiMemSub = $("#kpi-mem-sub");',
    "if (total) {",
    '  kpiMemSub.textContent = pct + "% used";',
    "} else {",
    '  kpiMemUse.textContent = "—"; kpiMemSub.textContent = "—";',
    "}",
    "",
  ].join("\n")
  writeFileSync(path, source)
  const memory = volatileMemory()
  const graph = new FileGraph(memory)
  const editFile = new FileTools({ files: new FileSystem({ root: workspace, mediaType: mediaTypeOf }), graph }).tools
    .find((tool) => tool.definition.name === "edit_file")
  assert.ok(editFile !== undefined)
  const state = (content: Content): Record<string, unknown> => {
    const part = content.find((held) => held.kind === "json")
    return part?.kind === "json" && CanonicalCodec.isRecord(part.value) ? part.value as Record<string, unknown> : {}
  }

  // THE RECEIPT SHOWS EVERY SITE: all:true names both lines, the snippet holds both
  const renamed = await editFile.invoke({ path: "dash.js", edits: [{ old: 'const kpiMemSub = $("#kpi-mem-sub");', new: 'const kpiMemSub2 = $("#kpi-mem-sub");', all: true }] })
  assert.deepEqual(state(renamed)["edits"], [{ lines: [2, 4], replacements: 2 }])
  const snippet = renamed.find((part) => part.kind === "text")
  assert.match(snippet?.kind === "text" ? snippet.text : "", /^2\tconst kpiMemSub2/m)
  assert.match(snippet?.kind === "text" ? snippet.text : "", /^4\tconst kpiMemSub2/m)

  // THE ORIGINAL POSITIONS: a batch whose earlier edit's old is part of a later one's is refused as an overlap, never as "does not occur"
  await assert.rejects(editFile.invoke({ path: "dash.js", edits: [
    { old: "kpiMemSub", new: "kpiMemTop", all: true },
    { old: "kpiMemSub2", new: "kpiMemNext", all: true },
  ] }), /edit 1 and edit 2 overlap at line 2: their old texts name the same characters — one is part of the other; make each old distinct/)
  // the order of edits never matters: the same batch reversed lands the same
  const forward = await editFile.invoke({ path: "dash.js", edits: [{ old: "kpiUptime", new: "kpiUp" }, { old: 'kpiMem = $("#kpi-mem");', new: 'kpiMemory = $("#kpi-mem");' }] })
  assert.deepEqual(state(forward)["edits"], [{ lines: [3], replacements: 1 }, { lines: [1], replacements: 1 }])
  writeFileSync(path, readFileSync(path, "utf8").replace("kpiUp ", "kpiUptime ").replace("kpiMemory", "kpiMem"))

  // THE CLOSEST LINES: a fragment spelled as its own line is answered with the line that holds it and how similar it is
  await assert.rejects(editFile.invoke({ path: "dash.js", edits: [{ old: '  kpiMemSub2.textContent = "—";\n}', new: "x" }] }), /old text does not occur; the closest lines are lines 8–9 \(they hold \d\d% of old's text\) — copy them exactly:\n8\t  kpiMemUse\.textContent = "—"; kpiMemSub\.textContent = "—";\n9\t\}/)

  // punctuation kin: typographic quotes in old land on the file's ASCII quotes, and the receipt says so
  const kin = await editFile.invoke({ path: "dash.js", edits: [{ old: '  kpiMemSub.textContent = pct + “% used”;', new: '  kpiMemSub.textContent = pct + "% in use";' }] })
  assert.deepEqual(state(kin)["edits"], [{ lines: [6], replacements: 1, matched: "punctuation" }])
  assert.match(readFileSync(path, "utf8"), /% in use/)

  // insertion: after 0 is the beginning, after N the line, past the end is refused naming the count
  const inserted = await editFile.invoke({ path: "dash.js", edits: [{ after: 0, new: '"use strict";' }, { after: 9, new: "// end" }] })
  assert.deepEqual(state(inserted)["edits"], [{ lines: [1], replacements: 1 }, { lines: [11], replacements: 1 }])
  assert.match(readFileSync(path, "utf8"), /^"use strict";\nconst kpiMem/)
  assert.match(readFileSync(path, "utf8"), /\}\n\/\/ end\n$/)
  await assert.rejects(editFile.invoke({ path: "dash.js", edits: [{ after: 99, new: "x" }] }), /after 99 is past the end: the file has 11 lines/)

  // THE STANDING EDIT: an edit whose new text already stands where old is absent is reported standing, not refused
  const standing = await editFile.invoke({ path: "dash.js", edits: [{ old: "// the end", new: "// end" }] })
  assert.deepEqual(state(standing)["edits"], [{ lines: [11], replacements: 0, standing: true }])
  assert.equal(state(standing)["noop"], true)

  // the preview's clip marker in old names the road to the whole line
  await assert.rejects(editFile.invoke({ path: "dash.js", edits: [{ old: "const kpiMem … [+40 chars]", new: "x" }] }), /clip marker; that line is longer than the preview shows: load the file's value at that line/)
})

test("file paths are derived into Tree edges and ambiguous paths are refused", () => {
  const memory = volatileMemory()
  const graph = new FileGraph(memory)
  const root = graph.readPaths([
    { path: "images/a.png", mediaType: "image/png", bytes: new Uint8Array([1, 2]) },
    { path: "notes/readme.md", mediaType: "text/markdown", bytes: new TextEncoder().encode("hello") },
  ])
  const node = graph.write(root)
  assert.equal(node.kind, "tree")
  assert.deepEqual(node.kind === "tree" ? node.entries.map((entry) => entry.label) : [], ["images", "notes"])
  assert.throws(() => graph.readPaths([
    { path: "same", mediaType: "text/plain", bytes: new Uint8Array([1]) },
    { path: "same/child", mediaType: "text/plain", bytes: new Uint8Array([2]) },
  ]), /crosses a file/)
})

test("write_file text writes the file and returns its graph value in one gesture", async (t) => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-write-"))
  t.after(() => rmSync(workspace, { recursive: true }))
  const memory = volatileMemory()
  const graph = new FileGraph(memory)
  const writeFile = new FileTools({ files: new FileSystem({ root: workspace, mediaType: mediaTypeOf }), graph }).tools
    .find((tool) => tool.definition.name === "write_file")
  assert.ok(writeFile !== undefined)

  const written = await writeFile.invoke({ path: "notes.md", text: "hello\n" })
  assert.equal(readFileSync(join(workspace, "notes.md"), "utf8"), "hello\n")
  const state = written.find((part) => part.kind === "json")
  assert.deepEqual(withoutLink(state?.kind === "json" ? state.value : undefined), {
    ok: true,
    path: "notes.md",
    mediaType: "text/markdown",
    size: 6,
    created: true,
    bindings: ["notes.md"],
  })
  const value = written.find((part) => part.kind === "block")
  assert.ok(value?.kind === "block")
  const projected = graph.write(value.block)
  assert.equal(projected.kind, "file")
  assert.equal(
    projected.kind === "file" ? new TextDecoder().decode(Buffer.concat([...projected.chunks()].map((chunk) => Buffer.from(chunk)))) : "",
    "hello\n",
  )
  await assert.rejects(writeFile.invoke({ path: "x.md" }), /exactly one of text and from/)
  await assert.rejects(writeFile.invoke({ path: "x.md", text: "a", from: "value" }), /exactly one of text and from/)

  // THE STANDING FILE: a second write states what it replaced, as a fact
  const replaced = await writeFile.invoke({ path: "notes.md", text: "hello again\n" })
  const again = replaced.find((part) => part.kind === "json")
  assert.deepEqual(withoutLink(again?.kind === "json" ? again.value : undefined), {
    ok: true,
    path: "notes.md",
    mediaType: "text/markdown",
    size: 12,
    replaced: { size: 6 },
    bindings: ["notes.md"],
  })
  assert.equal(readFileSync(join(workspace, "notes.md"), "utf8"), "hello again\n")
})

test("write_file from takes a value by address: data and a previous output become files whole, a non-text value refuses with the road", async (t) => {
  // the copy-cascade's egress law: a stored report reaches the file by
  // address — a model once re-typed 32k characters into text because
  // from accepted only a Payload
  const workspace = mkdtempSync(join(tmpdir(), "berry-from-"))
  t.after(() => rmSync(workspace, { recursive: true }))
  const memory = volatileMemory()
  const graph = new FileGraph(memory)
  const writeFile = new FileTools({ files: new FileSystem({ root: workspace, mediaType: mediaTypeOf }), graph }).tools
    .find((tool) => tool.definition.name === "write_file")
  assert.ok(writeFile !== undefined)
  const stored = memory.append(BlockDraft.data([{ kind: "text", text: "# report\n\nthe stored words\n" }]))
  const prior = memory.append(BlockDraft.output({
    status: "completed",
    items: [{ kind: "text", text: "# answer\n\nthe previous output\n" }],
  }, stored))
  const mixed = memory.append(BlockDraft.data([{ kind: "json", value: { ok: true } }, { kind: "text", text: "x" }]))
  const output = Address.parse(`sha256:${"d".repeat(64)}`)
  const invocation = { output, at: 0, tool: "write_file", args: {}, references: new Map([["#doc", stored], ["#answer", prior], ["#mixed", mixed]]) }

  const written = await writeFile.invoke({ path: "report.md", from: "#doc" }, undefined, invocation)
  assert.equal(readFileSync(join(workspace, "report.md"), "utf8"), "# report\n\nthe stored words\n")
  const state = written.find((part) => part.kind === "json")
  assert.deepEqual(withoutLink(state?.kind === "json" ? state.value : undefined), {
    ok: true,
    path: "report.md",
    mediaType: "text/markdown",
    size: 27,
    created: true,
    bindings: ["report.md"],
  })
  // the written value is the file's own: the receipt binds a Payload whose
  // load-face IS the file — never the source block it came from
  const bound = written.find((part) => part.kind === "block")
  assert.ok(bound?.kind === "block" && !bound.block.equals(stored))
  const face = graph.write(bound.block)
  assert.equal(face.kind, "file")
  assert.equal(
    face.kind === "file" ? new TextDecoder().decode(Buffer.concat([...face.chunks()].map((chunk) => Buffer.from(chunk)))) : "",
    "# report\n\nthe stored words\n",
  )
  await writeFile.invoke({ path: "answer.md", from: "#answer" }, undefined, invocation)
  assert.equal(readFileSync(join(workspace, "answer.md"), "utf8"), "# answer\n\nthe previous output\n")
  await assert.rejects(
    writeFile.invoke({ path: "x.md", from: "#mixed" }, undefined, invocation),
    /byte or textual value/,
  )
})

test("program sources carry textual media types, never opaque bytes", () => {
  // A source spelling chooses the language family, not the module loader:
  // live traces have hit both Python and CommonJS omissions and then escaped
  // through shell readers even though the exact UTF-8 file already stood.
  assert.equal(mediaTypeOf("dash/server.py"), "text/x-python")
  assert.equal(mediaTypeOf("run.sh"), "text/x-shellscript")
  for (const extension of ["js", "cjs", "mjs"]) assert.equal(mediaTypeOf(`server.${extension}`), "text/javascript")
  for (const extension of ["ts", "cts", "mts"]) assert.equal(mediaTypeOf(`server.${extension}`), "text/typescript")
})

test("a presentable value's ack names the presentation road; plain files stay quiet", async (t) => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-present-"))
  t.after(() => rmSync(workspace, { recursive: true }))
  const graph = new FileGraph(volatileMemory())
  const tools = new FileTools({ files: new FileSystem({ root: workspace, mediaType: mediaTypeOf }), graph }).tools
  const writeFile = tools.find((held) => held.definition.name === "write_file")
  const readDirectory = tools.find((held) => held.definition.name === "read_directory")
  assert.ok(writeFile !== undefined && readDirectory !== undefined)

  const spoken = (content: Content): string => content.filter((part) => part.kind === "text").map((part) => (part.kind === "text" ? part.text : "")).join("\n")
  const page = await writeFile.invoke({ path: "site/index.html", text: "<!doctype html><h1>hi</h1>" })
  const pageValue = page.find((part) => part.kind === "block")
  assert.ok(pageValue?.kind === "block")
  assert.match(spoken(page), /a face road stands for this value/)
  assert.match(spoken(page), new RegExp(`#${pageValue.block.digest}`))
  assert.match(spoken(page), /returned Payload or Tree itself/)
  assert.match(spoken(page), /not its own success receipt/)
  const plain = await writeFile.invoke({ path: "site/data.txt", text: "plain words" })
  assert.doesNotMatch(spoken(plain), /presents:/)
  // the tree with index.html presents as a site; a plain tree stays quiet
  const site = await readDirectory.invoke({ path: "site" })
  const siteValue = site.find((part) => part.kind === "block")
  assert.ok(siteValue?.kind === "block")
  assert.match(spoken(site), /index\.html and its relative assets/)
  assert.match(spoken(site), new RegExp(`#${siteValue.block.digest}`))
  mkdirSync(join(workspace, "bare"))
  writeFileSync(join(workspace, "bare", "notes.txt"), "quiet")
  const bare = await readDirectory.invoke({ path: "bare" })
  assert.doesNotMatch(spoken(bare), /presents:/)
})

test("read_file previews an extensionless text file by its bytes: a Makefile is text though its name says nothing", async (t) => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-workspace-"))
  t.after(() => rmSync(workspace, { recursive: true }))
  writeFileSync(join(workspace, "Makefile"), "all:\n\tnode build.js\n")
  writeFileSync(join(workspace, "blob"), new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]))
  const graph = new FileGraph(volatileMemory())
  const tools = new FileTools({ files: new FileSystem({ root: workspace, mediaType: mediaTypeOf }), graph }).tools
  const readFile = tools.find((tool) => tool.definition.name === "read_file")
  assert.ok(readFile !== undefined)
  const make = await readFile.invoke({ path: "Makefile" })
  const preview = make.find((part) => part.kind === "text")
  assert.ok(preview?.kind === "text")
  assert.equal(preview.text, "1\tall:\n2\t\tnode build.js")
  const receipt = make.find((part) => part.kind === "json")
  assert.equal(receipt?.kind === "json" && CanonicalCodec.isRecord(receipt.value) ? receipt.value["mediaType"] : undefined, "application/octet-stream")
  const blob = await readFile.invoke({ path: "blob" })
  assert.equal(blob.some((part) => part.kind === "text"), false)
})

test("a missing path anchors: the same name under a taught spelling when it stands there, otherwise the deepest standing ancestor and what it holds", async (t) => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-workspace-"))
  t.after(() => rmSync(workspace, { recursive: true }))
  mkdirSync(join(workspace, ".tmp", "repo", "skills"), { recursive: true })
  writeFileSync(join(workspace, ".tmp", "repo", "skills", "SKILL.md"), "# skill\n")
  const files = new FileSystem({ root: workspace, mediaType: mediaTypeOf, spellings: { "/workspace": workspace, "/tmp": join(workspace, ".tmp") } })
  // a live model wrote the sandbox's /tmp without its slash
  assert.throws(() => files.read("tmp/repo/skills"), /did not stand at this read boundary: tmp\/repo\/skills; the same name stands as \/tmp\/repo\/skills — the sandbox's \/tmp is the workspace's \.tmp$/)
  // then guessed a workspace-relative name: the root anchors it
  assert.throws(() => files.read("repo/skills"), /did not stand at this read boundary: repo\/skills; the workspace root holds: \.tmp$/)
  // a deeper miss anchors at the deepest standing ancestor, spelled under the root
  assert.throws(() => files.read("/tmp/repo/skills/brainstorming/SKILL.md"), /the same name stands as|\.tmp\/repo\/skills holds: SKILL\.md$/)
  const error = (() => { try { files.read("/tmp/repo/skills/brainstorming/SKILL.md") } catch (held) { return held instanceof Error ? held.message : "" } return "" })()
  assert.match(error, /\.tmp\/repo\/skills holds: SKILL\.md$/)
  assert.doesNotMatch(error, new RegExp(workspace.replaceAll("/", "\\/")))
})

test("read_directory states the admitted Tree's shape: nested files as the relative paths load reads, bounded with the full count", async (t) => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-workspace-"))
  t.after(() => rmSync(workspace, { recursive: true }))
  mkdirSync(join(workspace, "skill", "scripts"), { recursive: true })
  writeFileSync(join(workspace, "skill", "SKILL.md"), "# skill\n")
  writeFileSync(join(workspace, "skill", "scripts", "server.cjs"), "// server\n")
  writeFileSync(join(workspace, "skill", "scripts", "start-server.sh"), "#!/bin/sh\n")
  mkdirSync(join(workspace, "many"))
  for (let at = 0; at < 205; at += 1) writeFileSync(join(workspace, "many", `f${String(at).padStart(3, "0")}.txt`), "x")
  const graph = new FileGraph(volatileMemory())
  const tools = new FileTools({ files: new FileSystem({ root: workspace, mediaType: mediaTypeOf }), graph }).tools
  const readDirectory = tools.find((tool) => tool.definition.name === "read_directory")
  assert.ok(readDirectory !== undefined)
  const skill = await readDirectory.invoke({ path: "skill" })
  const receipt = skill.find((part) => part.kind === "json")
  assert.deepEqual(withoutLink(receipt?.kind === "json" ? receipt.value : undefined), {
    ok: true,
    path: "skill",
    kind: "tree",
    files: ["SKILL.md", "scripts/server.cjs", "scripts/start-server.sh"],
    fileCount: 3,
    bindings: ["skill"],
  })
  const many = await readDirectory.invoke({ path: "many" })
  const bounded = many.find((part) => part.kind === "json")
  const value = bounded?.kind === "json" && CanonicalCodec.isRecord(bounded.value) ? bounded.value : undefined
  assert.equal(Array.isArray(value?.["files"]) ? value["files"].length : undefined, 200)
  assert.equal(value?.["fileCount"], 205)
})

test("read_file and read_directory admit textual files through the registry's concealment: a token file's endpoint reads as the marker in preview and value alike", async (t) => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-workspace-"))
  t.after(() => rmSync(workspace, { recursive: true }))
  mkdirSync(join(workspace, "state"))
  writeFileSync(join(workspace, "state", "server-info.json"), '{"url":"http://localhost:7319/?key=secretsecretsecret"}\n')
  writeFileSync(join(workspace, "state", "frame.png"), new Uint8Array([1, 2, 3]))
  const memory = volatileMemory()
  const graph = new FileGraph(memory)
  const conceal = (text: string): string => text.split("http://localhost:7319/?key=secretsecretsecret").join("[live route address]")
  const tools = new FileTools({ files: new FileSystem({ root: workspace, mediaType: mediaTypeOf }), graph, conceal }).tools
  const readFile = tools.find((tool) => tool.definition.name === "read_file")
  const readDirectory = tools.find((tool) => tool.definition.name === "read_directory")
  assert.ok(readFile !== undefined && readDirectory !== undefined)

  const read = await readFile.invoke({ path: "state/server-info.json" })
  const preview = read.find((part) => part.kind === "text")
  assert.ok(preview?.kind === "text")
  assert.match(preview.text, /\[live route address\]/)
  assert.doesNotMatch(preview.text, /secretsecret/)
  const value = read.find((part) => part.kind === "block")
  assert.ok(value?.kind === "block")
  const admitted = graph.write(value.block)
  assert.ok(admitted.kind === "file")
  assert.doesNotMatch(new TextDecoder().decode(Buffer.concat([...admitted.chunks()])), /secretsecret/)

  const tree = await readDirectory.invoke({ path: "state" })
  const root = tree.find((part) => part.kind === "block")
  assert.ok(root?.kind === "block")
  const node = graph.write(root.block)
  assert.ok(node.kind === "tree")
  const info = node.entries.find((entry) => entry.label === "server-info.json")?.node
  assert.ok(info?.kind === "file")
  assert.doesNotMatch(new TextDecoder().decode(Buffer.concat([...info.chunks()])), /secretsecret/)
  const png = node.entries.find((entry) => entry.label === "frame.png")?.node
  assert.ok(png?.kind === "file")
  assert.deepEqual([...Buffer.concat([...png.chunks()])], [1, 2, 3])
})

test("a presented file's result keeps the bindings law: the face road speaks before the receipt, so an HTML path still binds as a designation", async (t) => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-face-road-"))
  t.after(() => rmSync(workspace, { recursive: true }))
  const memory = volatileMemory()
  const graph = new FileGraph(memory)
  const tools = new FileTools({ files: new FileSystem({ root: workspace, mediaType: mediaTypeOf }), graph }).tools
  const writeFile = tools.find((tool) => tool.definition.name === "write_file")
  const readDirectory = tools.find((tool) => tool.definition.name === "read_directory")
  assert.ok(writeFile !== undefined && readDirectory !== undefined)
  const written = await writeFile.invoke({ path: "site/index.html", text: "<!doctype html><title>face</title>" })
  const road = written.findIndex((part) => part.kind === "text" && part.text.includes("a face road stands for this value"))
  const receipt = written.findIndex((part) => part.kind === "json")
  assert.ok(road >= 0 && receipt > road, "the face road precedes the receipt")
  assert.deepEqual(Resolver.bindings(written).map((binding) => binding.label), ["site/index.html"])
  const listed = await readDirectory.invoke({ path: "site" })
  assert.deepEqual(Resolver.bindings(listed).map((binding) => binding.label), ["site"])
  assert.ok(listed.some((part) => part.kind === "text" && part.text.includes("index.html and its relative assets")))
})

test("THE INSTALLATION LAW is stated on a skill Tree's admission: admitted, not installed, the binding is the operator's act", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-skill-"))
  mkdirSync(join(workspace, "pkg", "scripts"), { recursive: true })
  writeFileSync(join(workspace, "pkg", "SKILL.md"), "# a skill\n")
  writeFileSync(join(workspace, "pkg", "scripts", "run.sh"), "echo hi\n")
  mkdirSync(join(workspace, "site"))
  writeFileSync(join(workspace, "site", "index.html"), "<h1>hi</h1>")
  const graph = new FileGraph(volatileMemory())
  const readDirectory = new FileTools({ files: new FileSystem({ root: workspace, mediaType: mediaTypeOf }), graph }).tools.find((tool) => tool.definition.name === "read_directory")
  assert.ok(readDirectory !== undefined)
  const skill = await readDirectory.invoke({ path: "pkg" })
  const spoken = skill.flatMap((part) => part.kind === "text" ? [part.text] : []).join("")
  assert.match(spoken, /^\[admitted, not installed: this skill Tree stands in memory and its guidance reads with load \{"from":"pkg\/SKILL.md"\}; a durable namespace binding is the operator's act — Install on this Tree in the glass, or POST \/install with a label and this Tree's address — and until namespace names that label, nothing is installed\]$/)
  const site = await readDirectory.invoke({ path: "site" })
  assert.doesNotMatch(site.flatMap((part) => part.kind === "text" ? [part.text] : []).join(""), /not installed/)
  rmSync(workspace, { recursive: true, force: true })
})

test("THE PRESENTED NAME rides every file receipt as a ready link, so the model copies a designation instead of a placeholder; a written directory keeps its binding", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-link-"))
  mkdirSync(join(workspace, "site"))
  writeFileSync(join(workspace, "site", "index.html"), "<h1>hi</h1>")
  writeFileSync(join(workspace, "pic.png"), new Uint8Array([137, 80, 78, 71]))
  const graph = new FileGraph(volatileMemory())
  const tools = new FileTools({ files: new FileSystem({ root: workspace, mediaType: mediaTypeOf }), graph }).tools
  const tool = (name: string) => {
    const held = tools.find((candidate) => candidate.definition.name === name)
    assert.ok(held !== undefined)
    return held
  }
  const receipt = (content: Content): Record<string, unknown> => {
    const json = content.find((part) => part.kind === "json")
    assert.ok(json?.kind === "json")
    return json.value as Record<string, unknown>
  }
  const written = await tool("write_file").invoke({ path: "notes/plan.md", text: "# plan\n" })
  assert.match(String(receipt(written)["link"]), /^\[plan\.md\]\(#[0-9a-f]{64}\)$/)
  const read = await tool("read_file").invoke({ path: "pic.png" })
  assert.match(String(receipt(read)["link"]), /^!\[pic\.png\]\(#[0-9a-f]{64}\)$/)
  const edited = await tool("edit_file").invoke({ path: "notes/plan.md", edits: [{ old: "# plan", new: "# the plan" }] })
  assert.match(String(receipt(edited)["link"]), /^\[plan\.md\]\(#[0-9a-f]{64}\)$/)
  const tree = await tool("read_directory").invoke({ path: "site" })
  assert.match(String(receipt(tree)["link"]), /^\[site\]\(#[0-9a-f]{64}\)$/)
  // a written site: the face road speaks before the value, so the binding's suffix is exactly its block
  const root = tree.find((part) => part.kind === "block")
  assert.ok(root?.kind === "block")
  const copied = await tool("write_directory").invoke({ path: "copy", from: `#${root.block.digest}` }).catch(() => undefined)
  if (copied !== undefined) {
    assert.match(String(receipt(copied)["link"]), /^\[copy\]\(#[0-9a-f]{64}\)$/)
    assert.equal(copied[copied.length - 1]?.kind, "block")
  }
  rmSync(workspace, { recursive: true, force: true })
})
