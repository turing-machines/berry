import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { FileSystem } from "../adapters/computer/file-system.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { VolatileStorage, volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { Address } from "../memory/address.ts"
import { edgeSet } from "../memory/block.ts"
import { Memory } from "../memory/memory.ts"
import { contextDescriptorData, toolDefinitionAddress } from "../processor/context-descriptor.ts"
import { materialize, type Tool, type ToolInvocation } from "../processor/invocation.ts"
import { parseReference, reference } from "../processor/references.ts"
import { decodeJson, encodeJson, isJsonObject, type Json } from "../utils/json.ts"
import type { Context } from "../model.ts"
import { Processor } from "../processor/processor.ts"
import { FileTools, type Files, type FileValue, readFileLines, readFileWindow } from "../world/files.ts"
import { imageType } from "../utils/media.ts"
import { spelled, whole } from "../scripts/eval-value.ts"
import { Workspace } from "../world/workspace.ts"

const bytes = (value: string): Uint8Array => new TextEncoder().encode(value)
const text = (value: Uint8Array): string => new TextDecoder().decode(value)
const limits = Object.freeze({ bytes: 1_000_000, entries: 1_000, depth: 32 })
const context = (addresses: readonly Address[] = []): Context => Object.freeze({ request: "request", system: "", messages: [], tools: [], addresses: addresses.map(String) })
const selected = (tools: FileTools, name: string): Tool => {
  const tool = tools.tools.find((held) => held.definition.name === name)
  assert.ok(tool !== undefined)
  return tool
}
const invocation = (memory: Memory, tool: Tool, argument: Address): ToolInvocation => {
  const request = memory.append(bytes("request"), [])
  const target = memory.append(encodeJson(tool.definition), [])
  return Object.freeze({ request, slot: 0, tool: target, argument })
}

const file = (value: string): FileValue => {
  const content = bytes(value)
  return Object.freeze({ kind: "file", size: content.length, read: () => content.slice() })
}
const directory = (...entries: readonly (readonly [string, FileValue])[]): FileValue => Object.freeze({
  kind: "directory",
  entries: Object.freeze(entries.map(([name, value]) => Object.freeze({ name, value }))),
})

test("asynchronous file completion preserves edit ordering and does not block another machine", async () => {
  const memory = volatileMemory()
  let content = file("alpha\nbeta\n")
  let entered!: () => void
  let release!: () => void
  const writing = new Promise<void>(resolve => { entered = resolve })
  const released = new Promise<void>(resolve => { release = resolve })
  let writes = 0
  const tools = new FileTools({
    read: async () => content,
    write: async (_path, value) => {
      if (++writes === 1) { entered(); await released }
      content = value
    },
  }, limits)
  const call = (owner: FileTools, name: string, args: Json, visible: readonly Address[] = []) => {
    const tool = selected(owner, name)
    return tool.execute(memory, invocation(memory, tool, materialize(memory, context(visible), args, name)))
  }
  const before = await call(tools, "read_file", { path: "note.txt" })
  const first = call(tools, "edit_file", { path: "note.txt", from: reference(before), edits: [{ old: "alpha", new: "ALPHA" }] }, [before])
  await writing
  const second = call(tools, "edit_file", { path: "note.txt", from: reference(before), edits: [{ old: "beta", new: "BETA" }] }, [before])
  const stale = assert.rejects(second, /from does not name the standing content/)
  try {
    const other = new FileTools({ read: async () => file("independent"), write: async () => {} }, limits)
    const read = await call(other, "read_file", { path: "note.txt" })
    assert.equal(text(memory.get(read)!.data()), "independent")
    assert.equal(writes, 1, "the second edit cannot observe an uncommitted predecessor")
  } finally { release() }
  await Promise.all([first, stale])
  assert.equal(content.kind === "file" && text(await content.read()), "ALPHA\nbeta\n")
  const current = await call(tools, "read_file", { path: "note.txt" })
  await call(tools, "edit_file", { path: "note.txt", from: reference(current), edits: [{ old: "beta", new: "BETA" }] }, [current])
  assert.equal(content.kind === "file" && text(await content.read()), "ALPHA\nBETA\n")
})

test("a rejected asynchronous write is not acknowledged and does not poison the file queue", async () => {
  const memory = volatileMemory()
  let content: FileValue | undefined
  let fail = true
  const tools = new FileTools({ read: async () => content, write: async (_path, value) => {
    await Promise.resolve()
    if (fail) throw new Error("physical write failed")
    content = value
  } }, limits)
  const write = selected(tools, "write_file")
  const call = () => write.execute(memory, invocation(memory, write, materialize(memory, context(), { path: "note.txt", text: "durable" }, "write")))
  await assert.rejects(call(), /physical write failed/)
  assert.equal(content, undefined)
  fail = false
  await call()
  const read = selected(tools, "read_file")
  const address = await read.execute(memory, invocation(memory, read, materialize(memory, context(), { path: "note.txt" }, "read")))
  assert.equal(text(memory.get(address)!.data()), "durable")
})

test("FileSystem confines paths, rejects symbolic links, and atomically replaces files", async () => {
  const root = mkdtempSync(join(tmpdir(), "berry-files-"))
  const outside = mkdtempSync(join(tmpdir(), "berry-outside-"))
  try {
    writeFileSync(join(outside, "secret"), "outside")
    symlinkSync(outside, join(root, "escape"))
    const files = new FileSystem({ root, spellings: { "/workspace": root } })

    await assert.rejects(async () => await files.read("../secret"), /escapes its root/)
    await assert.rejects(async () => await files.read("escape/secret"), /parent is not a directory/)
    const unconfined = new FileSystem({ root, confinement: "/" })
    const secret = await unconfined.read(join(outside, "secret"))
    assert.equal(secret?.kind === "file" ? text(await secret.read()) : undefined, "outside", "the host as sandbox: the file port reaches what the shell reaches")
    await unconfined.write("relative.txt", file("in the workspace"))
    assert.equal((await unconfined.read(join(root, "relative.txt")))?.kind, "file", "relative paths still resolve in the workspace")
    assert.throws(() => new FileSystem({ root, confinement: outside }), /root must lie within its confinement/)
    await files.write("/workspace/nested/value.txt", file("first"))
    await files.write("nested/value.txt", file("second"))
    const observed = await files.read("nested/value.txt")
    assert.equal(observed?.kind, "file")
    assert.equal(observed?.kind === "file" ? text(await observed.read()) : undefined, "second")

    const changed: FileValue = { kind: "file", size: 1, read: () => bytes("changed") }
    await assert.rejects(async () => await files.write("nested/value.txt", changed), /file changed while writing/)
    assert.equal(text(await (await files.read("nested/value.txt") as Extract<FileValue, { kind: "file" }>).read()), "second")
    await assert.rejects(async () => await files.write("rejected", directory(["child", changed])), /file changed while writing/)
    assert.equal(await files.read("rejected"), undefined)
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})

test("file tools admit exact bytes, compare edits, and round-trip directory graphs", async () => {
  const root = mkdtempSync(join(tmpdir(), "berry-file-tools-"))
  try {
    const files = new FileSystem({ root })
    const tools = new FileTools(files, limits)
    const memory = volatileMemory()
    const write = selected(tools, "write_file")
    const read = selected(tools, "read_file")
    const edit = selected(tools, "edit_file")
    const importDirectory = selected(tools, "import_directory")
    const exportDirectory = selected(tools, "export_directory")

    const writeArgument = materialize(memory, context(), { path: "note.txt", text: "alpha\nbeta\n" }, "write_file arguments")
    assert.deepEqual(decodeJson(memory.get(writeArgument)!.data()), { path: "note.txt", text: "alpha\nbeta\n" })
    const writeReceipt = (address: Address): { file: Address; receipt: Record<string, Json> } => {
      const receipt = decodeJson(memory.get(address)!.data()) as Record<string, Json>
      return { file: parseReference(receipt["file"], "write_file receipt file"), receipt }
    }
    const written = writeReceipt(await write.execute(memory, invocation(memory, write, writeArgument)))
    assert.equal(text(memory.get(written.file)!.data()), "alpha\nbeta\n")
    assert.deepEqual(written.receipt, { bytes: 11, file: reference(written.file), outcome: "created", path: "note.txt" }, "the receipt names the file Block, the path, the size and the outcome")

    const dependency = memory.append(bytes("dependency"), [])
    const composite = memory.append(bytes("byte face"), [dependency])
    const fromArgument = materialize(memory, context([composite]), { path: "face.txt", from: reference(composite) }, "write_file arguments")
    const normalized = writeReceipt(await write.execute(memory, invocation(memory, write, fromArgument))).file
    assert.equal(normalized.equals(composite), false)
    assert.deepEqual(memory.get(normalized)?.edges, [])
    assert.equal(text(memory.get(normalized)!.data()), "byte face")

    const readArgument = materialize(memory, context(), { path: "note.txt" }, "read_file arguments")
    const observed = await read.execute(memory, invocation(memory, read, readArgument))
    assert.equal(observed.toString(), written.file.toString())
    const editArgument = materialize(memory, context([observed]), {
      path: "note.txt",
      from: reference(observed),
      edits: [{ old: "alpha", new: "ALPHA" }, { after: 2, new: "gamma\n" }],
    }, "edit_file arguments")
    const edited = await edit.execute(memory, invocation(memory, edit, editArgument))
    const receipt = JSON.parse(text(memory.get(edited)!.data())) as { file: string; bytes: number; changed: string[]; replaced?: string; note?: string }
    assert.equal(text(memory.get(parseReference(receipt.file, "file"))!.data()), "ALPHA\nbeta\ngamma\n")
    assert.deepEqual({ ...receipt, replaced: undefined, note: undefined }, { bytes: 17, changed: ["1\tALPHA", "3\tgamma"], file: receipt.file, replaced: undefined, note: undefined }, "the receipt quotes each changed place as it now stands")
    assert.match(String(receipt.replaced), /^sha256:[0-9a-f]{64}$/, "an edit names what stood")
    assert.match(String(receipt.note), /^what stood rests at sha256:[0-9a-f]{64}: write_file \{"path":"note\.txt","from":"sha256:[0-9a-f]{64}"\} puts it back$/, "and the road back")
    const replayed = JSON.parse(text(memory.get(await edit.execute(memory, invocation(memory, edit, editArgument)))!.data())) as Record<string, Json>
    const { replaced: _stood, note: _road, ...same } = receipt
    assert.deepEqual(replayed, { ...same, note: "every edit already stood; note.txt was not written" }, "a replay names the same file and says nothing changed, and names nothing replaced")

    await files.write("note.txt", file("concurrent"))
    const standing = reference(memory.append(bytes("concurrent"), []))
    await assert.rejects(edit.execute(memory, invocation(memory, edit, editArgument)), new RegExp(`edit_file refused: from does not name the standing content of note\\.txt; the standing content is "${standing}" \\(10 bytes\\): pass that reference as from, with old copied from the lines this window shows of the file; read_file the region again only when no window of it stands here`), "a stale from is refused with the standing reference, the literal repair")
    const receiptAsFrom = materialize(memory, context([edited]), { path: "note.txt", from: reference(edited), edits: [{ old: "beta", new: "BETA" }] }, "edit_file arguments")
    await assert.rejects(edit.execute(memory, invocation(memory, edit, receiptAsFrom)), new RegExp(`refused: from does not name the standing content of note\\.txt; the standing content is "${standing}" \\(10 bytes\\)`), "a from that is not the file names the stale compare value, not a copying error")

    await files.write("source", directory(
      ["a.txt", file("A")],
      ["nested", directory(["b.txt", file("B")])],
    ))
    const directoryArgument = materialize(memory, context(), { path: "source" }, "import_directory arguments")
    const graph = await importDirectory.execute(memory, invocation(memory, importDirectory, directoryArgument))
    const rootBlock = memory.get(graph)
    assert.ok(rootBlock !== undefined)
    assert.deepEqual(decodeJson(rootBlock.data()), {
      entries: [
        { edge: rootBlock.edges.findIndex((edge) => text(memory.get(edge)!.data()) === "A"), kind: "file", name: "a.txt" },
        { edge: rootBlock.edges.findIndex((edge) => text(memory.get(edge)!.data()).includes("b.txt")), kind: "directory", name: "nested" },
      ],
    })

    const copyArgument = materialize(memory, context([graph]), { path: "copy", from: reference(graph) }, "export_directory arguments")
    assert.equal((await exportDirectory.execute(memory, invocation(memory, exportDirectory, copyArgument))).toString(), graph.toString())
    assert.equal((await exportDirectory.execute(memory, invocation(memory, exportDirectory, copyArgument))).toString(), graph.toString())
    const copied = await files.read("copy")
    assert.equal(copied?.kind, "directory")
    const nested = copied?.kind === "directory" ? copied.entries.find((entry) => entry.name === "nested")?.value : undefined
    const nestedFile = nested?.kind === "directory" ? nested.entries[0]?.value : undefined
    assert.equal(nestedFile?.kind === "file" ? text(await nestedFile.read()) : undefined, "B")
    await files.write("copy/extra.txt", file("extra"))
    await assert.rejects(exportDirectory.execute(memory, invocation(memory, exportDirectory, copyArgument)), /export_directory refused: copy already stands with different content; remove it with exec using the attached shell or export to another path/)
    const fileAsGraph = materialize(memory, context([observed]), { path: "elsewhere", from: reference(observed) }, "export_directory arguments")
    await assert.rejects(exportDirectory.execute(memory, invocation(memory, exportDirectory, fileAsGraph)), new RegExp(`export_directory\\.from must name a directory graph as import_directory returned it; ${reference(observed)} is not one \\(11 bytes, 0 edges\\)`))
    const fileAsDestination = materialize(memory, context([graph]), { path: "note.txt", from: reference(graph) }, "export_directory arguments")
    await assert.rejects(exportDirectory.execute(memory, invocation(memory, exportDirectory, fileAsDestination)), /export_directory destination note\.txt is a file; name an absent path or a directory/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("import_directory admits the whole tree before its first Block and names the road", async () => {
  let appends = 0
  const memory = new Memory(new VolatileStorage(), (event) => { if (event.kind === "memory.append") appends += 1 })
  const tree = directory(["small.txt", file("ok")], ["nested", directory(["big.bin", file("x".repeat(64))])])
  const files: Files = { read: (path) => path === "tree" ? tree : path === "tree/small.txt" ? file("ok") : undefined, write: () => undefined, list: (path) => path === "tree" ? ["small.txt", "nested"] : undefined }
  const argument = materialize(memory, context(), { path: "tree" }, "import_directory arguments")

  const small = new FileTools(files, { bytes: 32, entries: 1_000, depth: 32 })
  const overBytes = selected(small, "import_directory")
  const bytesInvocation = invocation(memory, overBytes, argument)
  const beforeBytes = appends
  await assert.rejects(overBytes.execute(memory, bytesInvocation), /^Error: import_directory copies every file under tree into memory and its files exceed the 32-byte limit at tree\/nested\/big\.bin\. To see what a directory holds, list it with exec/, "the refusal opens with the tool's name and names the entry that crossed the limit")
  assert.equal(appends, beforeBytes)

  const overEntries = selected(new FileTools(files, { bytes: 1_000_000, entries: 2, depth: 32 }), "import_directory")
  const entriesInvocation = invocation(memory, overEntries, argument)
  const beforeEntries = appends
  await assert.rejects(overEntries.execute(memory, entriesInvocation), /^Error: import_directory copies every file under tree into memory and its entries exceed the limit of 2 at tree\/nested\/big\.bin\. To see what a directory holds/)
  assert.equal(appends, beforeEntries)

  const admitted = selected(new FileTools(files, limits), "import_directory")
  const graph = await admitted.execute(memory, invocation(memory, admitted, argument))
  assert.equal(memory.get(graph)?.edges.length, 2)
  await assert.rejects(admitted.execute(memory, invocation(memory, admitted, materialize(memory, context(), { path: "tree/small.txt" }, "import_directory arguments"))), /import_directory takes a directory and tree\/small\.txt is a file; read one file with read_file/)
  await assert.rejects(admitted.execute(memory, invocation(memory, admitted, materialize(memory, context(), { path: "tree/smal.txt" }, "import_directory arguments"))), /filesystem value does not stand: tree\/smal\.txt; tree holds small\.txt, nested/, "an absent import path names what stands nearest, as read_file does")

  const read = selected(new FileTools(files, limits), "read_file")
  await assert.rejects(read.execute(memory, invocation(memory, read, argument)), /read_file reads one file and tree is a directory\. To see what a directory holds, list it with exec/)
  const bigFiles: Files = { read: (path) => path === "tree/nested/big.bin" ? file("x".repeat(64)) : undefined, write: () => undefined }
  const smallRead = selected(new FileTools(bigFiles, { bytes: 32, entries: 1_000, depth: 32 }), "read_file")
  await assert.rejects(smallRead.execute(memory, invocation(memory, smallRead, materialize(memory, context(), { path: "tree/nested/big.bin" }, "read_file arguments"))), /tree\/nested\/big\.bin is 64 bytes, past read_file's 32-byte limit; read a part of it with exec using the attached shell/)
})

/** The tool list is the surface: the descriptor holds the file tools by the addresses of their definitions. */
const descriptor = (memory: Memory, held: readonly Tool[] = []): Address => {
  const entry = memory.append(bytes("entry"), [])
  const edges = edgeSet([entry, ...held.map((tool) => toolDefinitionAddress(memory, tool.definition))])
  return memory.append(contextDescriptorData(
    { name: "root", description: "root", parameters: { type: "object", additionalProperties: true } },
    edges.findIndex((edge) => edge.equals(entry)),
  ), edges)
}

test("the tools read the intent where it is single: a write over bytes the machine has seen replaces and names them, from beside text is the pin, a stale from whose edits locate lands on the standing content, and an end before the start is a count of lines", async () => {
  const root = mkdtempSync(join(tmpdir(), "berry-tool-friction-"))
  try {
    const files = new FileSystem({ root })
    const workspace = new Workspace(files, { bytes: 1_000_000, fileBytes: 100_000, entries: 1_000 })
    const tools = new FileTools(files, limits, workspace)
    const memory = volatileMemory()
    const write = selected(tools, "write_file")
    const edit = selected(tools, "edit_file")
    const read = selected(tools, "read_file")
    const call = async (tool: Tool, args: Json, visible: readonly Address[] = []) => decodeJson(memory.get(await tool.execute(memory, invocation(memory, tool, materialize(memory, context(visible), args, `${tool.definition.name} arguments`))))!.data()) as Record<string, Json>
    // A file the world made and the model never saw is not overwritten blind: the refusal stands.
    writeFileSync(join(root, "conf.txt"), "made by the world\n")
    await assert.rejects(call(write, { path: "conf.txt", text: "mine\n" }), /write_file refused: conf\.txt already stands \(18 bytes\)/)
    // Read, the file is seen: the write replaces it and the receipt names the bytes it replaced.
    const seen = await read.execute(memory, invocation(memory, read, materialize(memory, context(), { path: "conf.txt" }, "read_file arguments")))
    const replaced = await call(write, { path: "conf.txt", text: "mine\n" })
    assert.equal(replaced["outcome"], "replaced")
    assert.equal(replaced["replaced"], reference(seen), "the replaced bytes stand at the address the read saw")
    assert.equal(readFileSync(join(root, "conf.txt"), "utf8"), "mine\n")
    // from beside text that names the standing content is the pin: the text is written under it.
    const standing = String(replaced["file"])
    const pinned = await call(write, { path: "conf.txt", text: "pinned\n", from: standing }, [parseReference(standing, "file")])
    assert.equal(pinned["outcome"], "replaced")
    assert.equal(pinned["replaced"], standing)
    assert.equal(readFileSync(join(root, "conf.txt"), "utf8"), "pinned\n")
    // A stale from whose edits locate in the standing content lands there, and the receipt says so.
    const located = await call(edit, { path: "conf.txt", from: standing, edits: [{ old: "pinned", new: "edited" }] }, [parseReference(standing, "file")])
    assert.deepEqual(located["changed"], ["1\tedited"])
    assert.match(String(located["note"]), /^from named an earlier version of conf\.txt; every edit located in the standing content sha256:[0-9a-f]{64} and was applied there; what stood rests at sha256:[0-9a-f]{64}: write_file \{"path":"conf\.txt","from":"sha256:[0-9a-f]{64}"\} puts it back$/)
    assert.equal(readFileSync(join(root, "conf.txt"), "utf8"), "edited\n")
    // A stale from whose edit does not locate is refused with the standing reference, as before.
    await assert.rejects(call(edit, { path: "conf.txt", from: standing, edits: [{ old: "nowhere", new: "x" }] }, [parseReference(standing, "file")]), /edit_file refused: from does not name the standing content of conf\.txt/)
    // An end before the start is a count of lines from the start: the window reads lines 3 to 4.
    writeFileSync(join(root, "lines.txt"), Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join("\n") + "\n")
    const window = readFileLines({ path: "lines.txt", start_line: 3, end_line: 2 })
    assert.deepEqual(window, { path: "lines.txt", start: 3, end: 4 })
    await read.execute(memory, invocation(memory, read, materialize(memory, context(), { path: "lines.txt", start_line: 3, end_line: 2 }, "read_file arguments")))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("one edit written as one object is the list of one edit: readers are total, since from pins the standing content", async () => {
  const root = mkdtempSync(join(tmpdir(), "berry-edit-object-"))
  try {
    const files = new FileSystem({ root })
    const tools = new FileTools(files, limits)
    const memory = volatileMemory()
    const write = selected(tools, "write_file")
    const edit = selected(tools, "edit_file")
    const written = decodeJson(memory.get(await write.execute(memory, invocation(memory, write, materialize(memory, context(), { path: "one.txt", text: "alpha\nbeta\n" }, "write_file arguments"))))!.data()) as Record<string, Json>
    const from = written["file"] as string
    const receipt = decodeJson(memory.get(await edit.execute(memory, invocation(memory, edit, materialize(memory, context([parseReference(from, "file")]), { path: "one.txt", from, edits: { old: "beta", new: "gamma" } }, "edit_file arguments"))))!.data()) as Record<string, Json>
    assert.deepEqual(receipt["changed"], ["2\tgamma"], "the one edit landed")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("a named file call projects its explicit argument edge as visible authority", async () => {
  const root = mkdtempSync(join(tmpdir(), "berry-file-projection-"))
  try {
    const memory = volatileMemory()
    const tools = new FileTools(new FileSystem({ root }), limits)
    const processor = new Processor(memory, { resultBytes: 1_000_000, tools: tools.tools })
    const source = memory.append(bytes("value"), [])
    const origin = processor.origin(descriptor(memory, tools.tools), source)
    const request = processor.step(processor.state(origin), ScriptedModel.call("write_file", { path: "value.txt", from: reference(source) }))
    const waiting = processor.state(request)
    assert.equal(waiting.status, "waiting")
    const pending = waiting.status === "waiting" ? waiting.tools[0] : undefined
    assert.ok(pending !== undefined)
    const result = processor.result(request, pending.request, pending.slot, await pending.execute(memory, pending))
    const compiled = processor.compile(result)
    const call = compiled.messages.find((message) => message.role === "assistant")
    const args = call?.role === "assistant" ? call.calls?.[0]?.args : undefined
    const from = isJsonObject(args) ? args["from"] : undefined
    assert.equal(typeof from, "string")
    assert.equal(whole(compiled, String(from)).toString(), source.toString(), "the call's from is spelled as the window speaks it and names the visible source")
    const projected = compiled.messages.at(-1)
    assert.equal(projected?.role, "tool")
    const evidence = projected?.content[0]?.kind === "text" ? JSON.parse(projected.content[0].text) as { result: { value: Record<string, Json> }; references: { address: string }[] } : undefined
    assert.deepEqual(evidence?.result.value, { bytes: 5, file: spelled(compiled, source), outcome: "created", path: "value.txt" })
    assert.deepEqual(evidence?.references.map((held) => held.address), [spelled(compiled, source)], "the receipt's file reference is an edge, so the next edit can name it")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

const applied = async (files: Files, memory: Memory, path: string, edits: readonly Json[]): Promise<string> => {
  const tools = new FileTools(files, limits)
  const read = selected(tools, "read_file")
  const edit = selected(tools, "edit_file")
  const observed = await read.execute(memory, invocation(memory, read, materialize(memory, context(), { path }, "read_file arguments")))
  const argument = materialize(memory, context([observed]), { path, from: reference(observed), edits }, "edit_file arguments")
  const result = await edit.execute(memory, invocation(memory, edit, argument))
  const receipt = JSON.parse(text(memory.get(result)!.data())) as { file: string }
  return text(memory.get(parseReference(receipt.file, "edit_file receipt file"))!.data())
}

test("edit_file climbs the anchor ladder: line endings, trailing whitespace, indentation with re-indent, typographic punctuation, the standing edit", async () => {
  const memory = volatileMemory()
  const source = "function f() {\n    if (ready) {\n        run();   \n    }\n}\nconst s = “quoted” — done\n"
  let standing = source
  const files: Files = { read: () => file(standing), write: async (_path, value) => { if (value.kind === "file") standing = text(await value.read()) } }
  assert.equal(await applied(files, memory, "a.ts", [{ old: "if (ready) {\r\n        run();   \r\n    }", new: "if (ready) { go(); }" }]), "function f() {\n    if (ready) { go(); }\n}\nconst s = “quoted” — done\n", "CRLF in old matches LF in the file")
  standing = source
  assert.equal(await applied(files, memory, "a.ts", [{ old: "        run();", new: "        stop();" }]), source.replace("run();", "stop();"), "an exact substring wins before any forgiving pass")
  standing = source
  assert.equal(await applied(files, memory, "a.ts", [{ old: "    if (ready) {\n        run();\n    }", new: "    if (ready) {\n        stop();\n    }" }]), "function f() {\n    if (ready) {\n        stop();\n    }\n}\nconst s = “quoted” — done\n", "trailing whitespace in the file is forgiven line by line")
  standing = source
  assert.equal(await applied(files, memory, "a.ts", [{ old: "if (ready) {\n    run();   \n}", new: "if (ready) {\n    go();\n}" }]), "function f() {\n    if (ready) {\n        go();\n    }\n}\nconst s = “quoted” — done\n", "indentation is forgiven and the replacement takes the file's")
  standing = source
  assert.equal(await applied(files, memory, "a.ts", [{ old: 'const s = "quoted" - done', new: "const s = plain" }]), source.replace("const s = “quoted” — done", "const s = plain"), "typographic punctuation reads as its ASCII kin")
  standing = source
  assert.equal(await applied(files, memory, "a.ts", [{ old: "absent text", new: "        run();   " }]), source, "an absent old whose new already stands once is an edit already made")
})

test("edit_file refusals teach: the closest lines for an absent anchor, the sites for an ambiguous one, and an insertion tolerates empty old", async () => {
  const memory = volatileMemory()
  const source = "alpha one\nbeta two\ngamma three\nbeta two\n"
  let standing = source
  const files: Files = { read: () => file(standing), write: async (_path, value) => { if (value.kind === "file") standing = text(await value.read()) } }
  await assert.rejects(applied(files, memory, "b.txt", [{ old: "gamma tree", new: "x" }]), /old text does not occur; the closest text is at line 3, column 1: "gamma three" \(the file has "h" where old has nothing\); copy the file's text exactly/)
  await assert.rejects(applied(files, memory, "b.txt", [{ old: "alpha one\nbeta tw0", new: "x" }]), /the closest lines are lines 1-2 \(they hold \d+% of old's text\); they part first at line 2: the file has "beta two", old has "beta tw0"; the file's text there, exactly, to copy as old: "alpha one\\nbeta two"$/)
  const paragraph = "He said no more, but we have always been unusually communicative in a reserved way, and I understood that he meant a great deal more than that. " + "In consequence I am inclined to reserve all judgments. ".repeat(20)
  let longLine = paragraph
  const prose: Files = { read: () => file(longLine), write: async (_path, value) => { if (value.kind === "file") longLine = text(await value.read()) } }
  await assert.rejects(applied(prose, memory, "p.tex", [{ old: "unusually open in a reserved way", new: "x" }]), /closest text is at line 1, column 42: "unusually communicative in a reserved way" \(old says "open" where the file says "communicative"\)/)
  // A long old that begins mid-line is aligned within the line that holds it, whatever its length: the refusal names
  // the column and the one place it parts, never two line heads (overfull-hbox 2026-09-10: a 614-character old).
  const midLine = paragraph.slice(20, 620).replace("reserve all", "reserve any")
  assert.ok(midLine.length === 600 && !midLine.startsWith("He"))
  await assert.rejects(applied(prose, memory, "p.tex", [{ old: midLine, new: "x" }]), /closest text is at line 1, column 22: .*\(old says "ny" where the file says "ll"\); copy the file's text exactly/)
  await assert.rejects(applied(files, memory, "b.txt", [{ after: "beta two", new: "x" }]), /after must be a non-negative integer: the number of the line the insertion follows, 0 for the top; to place text after a passage, replace the passage with itself and the text/)
  await assert.rejects(applied(files, memory, "b.txt", [{ old: "beta two", new: "x" }]), /old text occurs 2 times at lines 2, 4:\n2\tbeta two\n4\tbeta two\nextend old with a neighbouring line/)
  assert.equal(await applied(files, memory, "b.txt", [{ after: 1, old: "", all: false, new: "inserted\n" }]), "alpha one\ninserted\nbeta two\ngamma three\nbeta two\n")
  standing = source
  assert.equal(await applied(files, memory, "b.txt", [{ all: false, expect: "gamma three", new: "gamma 3" }]), source.replace("gamma three", "gamma 3"), "a string in expect is the old text under another name")
  standing = source
  assert.equal(await applied(files, memory, "b.txt", [{ after: "", all: false, old: "alpha one\n", new: "" }]), "beta two\ngamma three\nbeta two\n", "an empty after is no after: the edit is the deletion it names")
  await assert.rejects(applied(files, memory, "b.txt", [{ all: false, expect: 2 }]), /edit_file edit 1\.new must be a string; an edit is \{old, new, all\?, expect\?\} to replace text, or \{after, new\} to insert after a line/)
  standing = source
  await assert.rejects(applied(files, memory, "b.txt", [{ old: "zzzz qqqq wwww", new: "x" }]), /edit_file edit 1: old text does not occur in b\.txt as it stands \(4 lines\); read_file the region and copy old from what it shows/, "where nothing is close the refusal names the file, its length and the road")
  await assert.rejects(applied(files, memory, "b.txt", [{ old: "beta two", new: "x", expect: 3 }]), /edit_file edit 1 expected 3 matches, found 2 at lines 2, 4/)
  await assert.rejects(applied(files, memory, "b.txt", [{ after: 99, new: "x\n" }]), /edit_file edit 1\.after 99 is past the last line 4/)
})

// d8c19e5d 2026-09-21 04:30–04:31: an 8.5 KB edit refused as a mix of {after, expect}, then at 97% with numbered
// lines, was retyped whole each time and the bytes finally read with cat -A.
test("a near miss's refusal carries the file's block verbatim, and the next call copies it as old", async () => {
  const memory = volatileMemory()
  const cell = `<td class="cell">${"wide ".repeat(60)}</td>`
  const source = `<section>\n\t<div id="hero">\n\t\t${cell}  \n\t</div>\n</section>\n`
  let standing = source
  const files: Files = { read: () => file(standing), write: async (_path, value) => { if (value.kind === "file") standing = text(await value.read()) } }
  const retyped = `<div id="hero">\n  ${cell.replace("wide </td>", "wlde </td>")}\n</div>`
  let refusal = ""
  await assert.rejects(applied(files, memory, "index.html", [{ old: retyped, new: "<p>new</p>" }]), error => { refusal = (error as Error).message; return true })
  const block = `\t<div id="hero">\n\t\t${cell}  \n\t</div>`
  assert.ok(refusal.endsWith(`the file's text there, exactly, to copy as old: ${JSON.stringify(block)}`), refusal)
  const copied = JSON.parse(refusal.slice(refusal.indexOf("to copy as old: ") + "to copy as old: ".length)) as string
  assert.equal(await applied(files, memory, "index.html", [{ old: copied, new: "\t<p>new</p>" }]), "<section>\n\t<p>new</p>\n</section>\n", "the block as the refusal gave it is the old the file holds")
  standing = source
  assert.equal(await applied(files, memory, "index.html", [{ after: 1, expect: 1, new: "\t<h1>title</h1>\n" }]), source.replace("<section>\n", "<section>\n\t<h1>title</h1>\n"), "an insertion is one site: expect 1 says so")
  await assert.rejects(applied(files, memory, "index.html", [{ after: 1, expect: 2, new: "x\n" }]), /mixes the two shapes: .*\(received after with expect\)/)
})

test("overlapping edits refuse atomically and teach a combined replacement against the original", async () => {
  const memory = volatileMemory()
  const original = "head\nalpha\nbeta\ntail\n"
  let standing = original
  let writes = 0
  const files: Files = { read: () => file(standing), write: async (_path, value) => { if (value.kind === "file") { standing = text(await value.read()); writes += 1 } } }
  await assert.rejects(applied(files, memory, "batch.txt", [
    { old: "alpha\nbeta", new: "ALPHA\nbeta" },
    { old: "beta", new: "BETA" },
  ]), /original lines 2-3 and 3-3.*All edits address the same original file.*nothing was written.*Combine overlapping changes.*file address returned by the preceding edit as from/)
  assert.equal(standing, original)
  assert.equal(writes, 0)
  assert.equal(await applied(files, memory, "batch.txt", [{ old: "alpha\nbeta", new: "ALPHA\nBETA" }]), "head\nALPHA\nBETA\ntail\n")
  assert.equal(writes, 1)
})

test("an edit that changes nothing says so and leaves the file unwritten", async () => {
  const memory = volatileMemory()
  let writes = 0
  const files: Files = { read: () => file("alpha\nbeta\n"), write: () => { writes += 1 } }
  const tools = new FileTools(files, limits)
  const read = selected(tools, "read_file")
  const edit = selected(tools, "edit_file")
  const observed = await read.execute(memory, invocation(memory, read, materialize(memory, context(), { path: "c.txt" }, "read_file arguments")))
  const same = await edit.execute(memory, invocation(memory, edit, materialize(memory, context([observed]), { path: "c.txt", from: reference(observed), edits: [{ old: "beta", new: "beta" }] }, "edit_file arguments")))
  assert.deepEqual(decodeJson(memory.get(same)!.data()), { bytes: 11, changed: ["2\tbeta"], file: reference(observed), note: "every edit already stood; c.txt was not written" })
  assert.equal(writes, 0, "nothing changed, nothing written")
})

test("read_file shows a line window numbered as cat -n numbers and states the next range; the value stays the whole file", async () => {
  const memory = volatileMemory()
  const body = Array.from({ length: 12 }, (_, at) => `line ${at + 1}`).join("\n") + "\n"
  const files: Files = { read: () => file(body), write: () => undefined }
  const tools = new FileTools(files, limits)
  const processor = new Processor(memory, { resultBytes: 1_000_000, tools: tools.tools })
  const origin = processor.origin(descriptor(memory, tools.tools), memory.append(bytes("value"), []))
  const page = async (args: Json): Promise<Readonly<{ address: string; text: string }>> => {
    const request = processor.step(processor.state(origin), ScriptedModel.call("read_file", args))
    const state = processor.state(request)
    assert.equal(state.status, "waiting")
    const pending = state.status === "waiting" ? state.tools[0] : undefined
    assert.ok(pending !== undefined)
    const value = await pending.execute(memory, pending)
    const head = processor.result(request, pending.request, pending.slot, value)
    const message = processor.compile(head).messages.at(-1)
    assert.ok(message?.role === "tool" && message.content[0]?.kind === "text")
    return { address: message.address, text: (JSON.parse(message.content[0].text) as { result: { content: string } }).result.content }
  }
  const wholeFile = memory.append(bytes(body), [])
  const first = await page({ path: "big.txt", start_line: 1, end_line: 5 })
  assert.equal(first.address, reference(wholeFile))
  assert.match(first.text, /^Partial view of this Block\./)
  assert.match(first.text, /12 lines · showing lines 1:5; continue with read_file \{"path":"big\.txt","start_line":6,"end_line":10\}\n 1\tline 1\n 2\tline 2\n 3\tline 3\n 4\tline 4\n 5\tline 5$/, "the line is the unit: the window is a range of lines, each numbered to the width of the count")
  const last = await page({ path: "big.txt", start_line: 11, end_line: 15 })
  assert.match(last.text, /12 lines · showing lines 11:12 \(end\)\n11\tline 11\n12\tline 12$/)
  const read = selected(tools, "read_file")
  await assert.rejects(read.execute(memory, invocation(memory, read, materialize(memory, context(), { path: "big.txt", start_line: 40 }, "read_file arguments"))), /read_file\.start_line 40 is past the end of big\.txt \(12 lines\); start_line is a line number, at most 12$/)
})

test("one oversized file line supplies a byte continuation over the same whole-file address", async () => {
  const memory = volatileMemory()
  const body = "header\n" + "x".repeat(5000) + "\nend\n"
  const tools = new FileTools({ read: () => file(body), write: () => undefined }, limits)
  const processor = new Processor(memory, { resultBytes: 128, tools: tools.tools })
  const origin = processor.origin(descriptor(memory, tools.tools), memory.append(bytes("value"), []))
  const request = processor.step(processor.state(origin), ScriptedModel.call("read_file", { path: "long.txt", start_line: 2, end_line: 2 }))
  const state = processor.state(request)
  assert.equal(state.status, "waiting")
  const pending = state.status === "waiting" ? state.tools[0] : undefined
  assert.ok(pending)
  const value = await pending.execute(memory, pending)
  const head = processor.result(request, pending.request, pending.slot, value)
  const compiled = processor.compile(head)
  const message = compiled.messages.at(-1)
  assert.ok(message?.role === "tool" && message.content[0]?.kind === "text")
  const result = (JSON.parse(message.content[0].text) as { result: { address: string; content: string } }).result
  assert.equal(whole(compiled, result.address).toString(), memory.append(bytes(body), []).toString())
  assert.equal(message.address, reference(memory.append(bytes(body), [])), "the value is the whole file however little of a line is shown")
  assert.match(result.content, /3 lines · showing lines 2:2 · line 2 is 5000 bytes and is shown to its 128th byte; continue with load \{"from":"sha256:[0-9a-f]{12,64}","start_byte":135,"end_byte":263\}\n2\tx{128}$/, "the byte offset includes the preceding line and its newline")
  assert.doesNotMatch(result.content, /offset|"length"|"limit"/, "range operands name their unit explicitly")
})

test("an image a connected result returns reaches the window as an image part with a stub naming type and size", async () => {
  const memory = volatileMemory()
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 1, 2, 3])
  const files: Files = { read: (path) => path === "board.png" ? Object.freeze({ kind: "file", size: png.length, read: () => png.slice() }) : undefined, write: () => undefined }
  const tools = new FileTools(files, limits)
  const processor = new Processor(memory, { resultBytes: 1_000_000, tools: tools.tools })
  const origin = processor.origin(descriptor(memory, tools.tools), memory.append(bytes("value"), []))
  const request = processor.step(processor.state(origin), ScriptedModel.call("read_file", { path: "board.png" }))
  const state = processor.state(request)
  assert.equal(state.status, "waiting")
  const pending = state.status === "waiting" ? state.tools[0] : undefined
  assert.ok(pending !== undefined)
  const value = await pending.execute(memory, pending)
  const head = processor.result(request, pending.request, pending.slot, value)
  const compiled = processor.compile(head)
  const message = compiled.messages.at(-1)
  assert.ok(message?.role === "tool" && message.content[0]?.kind === "text")
  const evidence = JSON.parse(message.content[0].text) as { result: Record<string, unknown> }
  assert.deepEqual(evidence.result, { address: spelled(compiled, value), mediaType: "image/png", bytes: png.length })
  const picture = message.content[1]
  assert.ok(picture?.kind === "data" && picture.mediaType === "image/png" && picture.address === value.toString())
  assert.deepEqual([...picture.data], [...png])
  assert.equal(imageType(bytes("plain text")), undefined)
  assert.equal(imageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg")
})

test("a write_file receipt names the file Block, its path, size and outcome, and edit_file takes that Block as its compare value", async () => {
  const memory = volatileMemory()
  let standing = ""
  const files: Files = { read: (path) => path === "note.txt" && standing !== "" ? file(standing) : undefined, write: async (_path, value) => { if (value.kind === "file") standing = text(await value.read()) } }
  const tools = new FileTools(files, limits)
  const processor = new Processor(memory, { resultBytes: 1_000_000, tools: tools.tools })
  const origin = processor.origin(descriptor(memory, tools.tools), memory.append(bytes("value"), []))
  const run = async (head: Address, name: string, args: Json) => {
    const request = processor.step(processor.state(head), ScriptedModel.call(name, args))
    const state = processor.state(request)
    assert.equal(state.status, "waiting")
    const pending = state.status === "waiting" ? state.tools[0] : undefined
    assert.ok(pending !== undefined)
    const value = await pending.execute(memory, pending)
    const next = processor.result(request, pending.request, pending.slot, value)
    const context = processor.compile(next)
    const message = context.messages.at(-1)
    assert.ok(message?.role === "tool" && message.content[0]?.kind === "text")
    return { head: next, value, context, evidence: JSON.parse(message.content[0].text) as { result: Record<string, unknown> } }
  }
  const body = "line one\nline two\n"
  const written = await run(origin, "write_file", { path: "note.txt", text: body })
  const once = await run(written.head, "read_file", { path: "note.txt" })
  assert.equal(once.evidence.result["content"], "1\tline one\n2\tline two", "the line is the unit: a whole text shown from line 1 to its end is numbered as cat -n numbers and carries no notice")
  assert.equal("repeated" in (once.evidence as Record<string, unknown>), false, "a first result carries no repetition")
  const twice = await run(once.head, "read_file", { path: "note.txt" })
  assert.equal((twice.evidence as Record<string, unknown>)["repeated"], "the same call with the same argument answered with this same value 2 times in this run", "the loop guard names an identical call with an identical value")
  const raw = memory.append(bytes("#!/usr/bin/env node\nconsole.log(1)\n"), [])
  const tool = tools.tools.find((held) => held.definition.name === "write_file")!
  const positional = memory.append(encodeJson(["note.txt", "text"]), [])
  await assert.rejects(tool.execute(memory, { request: origin, slot: 0, tool: memory.append(encodeJson(tool.definition), []), argument: positional }), (error: unknown) => error instanceof Error && error.message.includes("Parameter schema:") && error.message.includes('"path"') && error.message.includes("Raw call.argument must still match"), "positional arguments are refused with the target schema, never silently rewritten")
  await assert.rejects(tool.execute(memory, { request: origin, slot: 0, tool: memory.append(encodeJson(tool.definition), []), argument: raw }), (error: unknown) => error instanceof Error && error.message.startsWith("write_file argument must be a JSON object of its parameters, and this argument Block is not canonical JSON (") && error.message.includes('beginning "#!/usr/bin/env node') && error.message.endsWith("name its sha256: reference in the field that takes one"), "a text Block handed as the argument is refused by name, with the road")
  const fileBlock = memory.append(bytes(body), [])
  assert.deepEqual(written.evidence.result, { address: spelled(written.context, written.value), value: { bytes: body.length, file: spelled(written.context, fileBlock), outcome: "created", path: "note.txt" } }, "the receipt stands alone: the file's reference, path, size and outcome, never the text")
  assert.equal(text(memory.get(fileBlock)!.data()), body, "the file Block holds the written bytes")
  const edited = await run(written.head, "edit_file", { path: "note.txt", from: reference(fileBlock), edits: [{ old: "line two", new: "line 2" }] })
  assert.equal(standing, "line one\nline 2\n", "the write_file result is the compare value of the next edit")
  const receipt = edited.evidence.result["value"] as Record<string, unknown>
  assert.deepEqual(receipt["changed"], ["2\tline 2"], "an edit receipt quotes the changed lines with their numbers, not the file")
  assert.equal(text(memory.get(whole(edited.context, receipt["file"] as string))!.data()), "line one\nline 2\n", "the receipt names the new content, the next compare value")
})

const receiptOf = (memory: Memory, address: Address): Record<string, Json> => decodeJson(memory.get(address)!.data()) as Record<string, Json>

test("write_file creates: a standing file is changed by edit_file or replaced whole by naming its standing content, and every refusal carries the literal reference", async () => {
  const memory = volatileMemory()
  let standing = "one\n"
  const files: Files = { read: (path) => path === "note.txt" && standing !== "" ? file(standing) : undefined, write: async (_path, value) => { if (value.kind === "file") standing = text(await value.read()) } }
  const write = selected(new FileTools(files, limits), "write_file")
  const call = (args: Json, visible: readonly Address[] = []) => write.execute(memory, invocation(memory, write, materialize(memory, context(visible), args, "write_file arguments")))
  const one = memory.append(bytes("one\n"), [])
  await assert.rejects(call({ path: "note.txt" }), new RegExp(`write_file takes exactly one of text and from: \\{path, text, replace: "${reference(one)}"\\} writes text, \\{path, from, replace: "${reference(one)}"\\} copies a Block; note\\.txt already stands \\(4 bytes\\) and replace names its standing content`), "one refusal names the whole repair")
  const sent = memory.append(bytes("two\n"), [])
  await assert.rejects(call({ path: "note.txt", text: "two\n" }), new RegExp(`write_file refused: note\\.txt already stands \\(4 bytes\\); change it with edit_file \\{path, from: "${reference(one)}", edits\\} at the cost of the changed lines, or replace it whole with write_file \\{path, from: "${reference(sent)}", replace: "${reference(one)}"\\}: the text you sent stands at ${reference(sent)} and need not be sent again, replace names its standing content`), "the refusal keeps the text: the sent text stands as a Block the refusal names for from")
  assert.equal(standing, "one\n", "a refused write leaves the file")
  assert.deepEqual(receiptOf(memory, await call({ path: "note.txt", text: "one\n" })), { bytes: 4, file: reference(one), outcome: "stood", path: "note.txt" }, "writing the standing content is the replay: outcome stood, nothing written")
  const two = memory.append(bytes("two\n"), [])
  const replacedReceipt = receiptOf(memory, await call({ path: "note.txt", text: "two\n", replace: reference(one) }, [one])) as Record<string, unknown>
  assert.deepEqual({ ...replacedReceipt, note: undefined }, { bytes: 4, file: reference(two), outcome: "replaced", path: "note.txt", replaced: reference(one), note: undefined }, "a replaced receipt names what it replaced, the restore's from")
  assert.equal(replacedReceipt["note"], `what stood rests at ${reference(one)}: write_file {"path":"note.txt","from":"${reference(one)}"} puts it back`, "and the road back in the tool's own words")
  assert.equal(standing, "two\n")
  standing = "outside\n"
  const outside = memory.append(bytes("outside\n"), [])
  await assert.rejects(call({ path: "note.txt", text: "three\n", replace: reference(one) }, [one]), new RegExp(`write_file refused: replace does not name the standing content of note\\.txt; the standing content is "${reference(outside)}" \\(8 bytes\\): repeat this call with replace: that reference, or read_file it first`))
  assert.equal(standing, "outside\n")
  await assert.rejects(call({ path: "other.txt", text: "x", replace: reference(two) }, [two]), /write_file\.replace names standing content, but nothing stands at other\.txt; write without replace/)
  await assert.rejects(call({ path: "other.txt" }), /write_file takes exactly one of text and from: \{path, text\} writes text, \{path, from\} copies a Block$/)
})

test("the author's own content needs no standing proof: a path standing with what this tool last wrote there is replaced without replace", async () => {
  const memory = volatileMemory()
  let standing = ""
  const files: Files = { read: (path) => path === "note.txt" && standing !== "" ? file(standing) : undefined, write: async (_path, value) => { if (value.kind === "file") standing = text(await value.read()) } }
  const tools = new FileTools(files, limits)
  const write = selected(tools, "write_file")
  const edit = selected(tools, "edit_file")
  const call = (tool: Tool, args: Json, visible: readonly Address[] = []) => tool.execute(memory, invocation(memory, tool, materialize(memory, context(visible), args, `${tool.definition.name} arguments`)))
  assert.equal(receiptOf(memory, await call(write, { path: "note.txt", text: "one\n" }))["outcome"], "created")
  assert.equal(receiptOf(memory, await call(write, { path: "note.txt", text: "two\n" }))["outcome"], "replaced", "the standing content is what this tool wrote: seen, so no replace is needed")
  assert.equal(standing, "two\n")
  await assert.rejects(call(write, { path: "note.txt" }), /\{path, text\} writes text, \{path, from\} copies a Block$/, "the arity hint asks no replace for the author's own content")
  const two = memory.append(bytes("two\n"), [])
  const edited = receiptOf(memory, await call(edit, { path: "note.txt", from: reference(two), edits: [{ old: "two", new: "three" }] }, [two]))
  assert.equal(standing, "three\n")
  assert.equal(receiptOf(memory, await call(write, { path: "note.txt", text: "four\n" }))["outcome"], "replaced", "what edit_file last wrote is the author's own content too")
  standing = "outside\n"
  const outside = memory.append(bytes("outside\n"), [])
  await assert.rejects(call(write, { path: "note.txt", text: "five\n" }), new RegExp(`already stands \\(8 bytes\\); change it with edit_file \\{path, from: "${reference(outside)}", edits\\}`), "content the tool did not write still needs replace")
  assert.equal(standing, "outside\n")
  assert.equal(typeof edited["file"], "string")
})

test("a refusal for an absent path names what stands nearest, and a placeholder from is absent", async () => {
  const memory = volatileMemory()
  const held: Files = {
    read: (path) => path === "src" ? { kind: "directory", entries: [{ name: "knot.py", value: file("k") }, { name: "kn_util.py", value: file("u") }, { name: "README", value: file("r") }] }
      : path === "src/knot.py" ? file("k") : undefined,
    write: () => undefined,
    list: (path) => path === "src" ? ["knot.py", "kn_util.py", "README"] : undefined,
  }
  const tools = new FileTools(held, limits)
  const read = selected(tools, "read_file")
  const call = (tool: Tool, args: Json) => tool.execute(memory, invocation(memory, tool, materialize(memory, context(), args, `${tool.definition.name} arguments`)))
  await assert.rejects(call(read, { path: "src/kno.py" }), /filesystem value does not stand: src\/kno\.py; src holds knot\.py, kn_util\.py, README/, "the directory's entries, those sharing the name's beginning first")
  await assert.rejects(call(read, { path: "elsewhere/x.py" }), /does not stand: elsewhere\/x\.py; its directory elsewhere does not stand either/)
  let standing = "one\n"
  const files: Files = { read: (path) => path === "note.txt" && standing !== "" ? file(standing) : undefined, write: async (_path, value) => { if (value.kind === "file") standing = text(await value.read()) } }
  const write = selected(new FileTools(files, limits), "write_file")
  await assert.rejects(call(write, { path: "note.txt", text: "two\n", replace: null }), /already stands/, "a null replace is no replace")
  assert.equal(receiptOf(memory, await call(write, { path: "note.txt", text: "one\n", from: "" }))["outcome"], "stood", "an empty from is no from")
  await assert.rejects(call(selected(tools, "write_file"), { path: "src", text: "x" }), /write_file writes one file and src is a directory; name a file under it/)
  const k = memory.append(bytes("k"), [])
  const edit = selected(tools, "edit_file")
  await assert.rejects(edit.execute(memory, invocation(memory, edit, materialize(memory, context([k]), { path: "src", from: reference(k), edits: [{ old: "k", new: "j" }] }, "edit_file arguments"))), /edit_file changes one file and src is a directory; name a file under it/)
})

// dev tape 2026-09-23 06:39:54: read_file picture.jpeg was refused "filesystem value is a symbolic link:
// ./venv/bin/python3.11": the absence's nearest names were read as the whole tree beneath the directory.
test("an absent path's refusal lists its directory and never reads the tree beneath it", async () => {
  const root = mkdtempSync(join(tmpdir(), "berry-absent-"))
  try {
    writeFileSync(join(root, "picture.jpg"), "jpeg")
    for (const directory of ["venv", "venv/bin"]) mkdirSync(join(root, directory))
    symlinkSync("/usr/bin/python3", join(root, "venv", "bin", "python3.11"))
    const memory = volatileMemory()
    const read = selected(new FileTools(new FileSystem({ root }), limits), "read_file")
    const call = (path: string) => read.execute(memory, invocation(memory, read, materialize(memory, context(), { path }, "read_file arguments")))
    await assert.rejects(call("picture.jpeg"), /^Error: filesystem value does not stand: picture\.jpeg; \. holds picture\.jpg, venv$/, "the absence leads, then the directory's names, whatever stands beneath them")
    await assert.rejects(call("venv/bin/python"), /^Error: filesystem value does not stand: venv\/bin\/python; venv\/bin holds python3\.11$/, "a link is a name like any other")
    await assert.rejects(call("venv/lib/site.py"), /^Error: filesystem value does not stand: venv\/lib\/site\.py; its directory venv\/lib does not stand either$/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test("from names content: a write receipt or a call argument given as from is refused with the content it names", async () => {
  const memory = volatileMemory()
  let standing = ""
  const files: Files = { read: (path) => path === "note.txt" && standing !== "" ? file(standing) : undefined, write: async (_path, value) => { if (value.kind === "file") standing = text(await value.read()) } }
  const write = selected(new FileTools(files, limits), "write_file")
  const call = (args: Json, visible: readonly Address[] = []) => write.execute(memory, invocation(memory, write, materialize(memory, context(visible), args, "write_file arguments")))
  const content = memory.append(bytes("hello\n"), [])
  const receipt = memory.append(encodeJson({ bytes: 6, file: reference(content), outcome: "created", path: "note.txt" }), [content])
  await assert.rejects(call({ path: "note.txt", from: reference(receipt) }, [receipt]), new RegExp(`write_file\\.from names a write receipt, not content: the file it names stands at ${reference(content)}; pass that reference as from`))
  const argument = memory.append(encodeJson({ path: "note.txt", text: "hello\n" }), [])
  await assert.rejects(call({ path: "note.txt", from: reference(argument) }, [argument]), /write_file\.from names a call argument, not content: its text is the content, pass it as text/)
  // A receipt of any tool says what an act did; it is never the bytes of a file (a exec receipt was written over a WAL).
  const exec = memory.append(encodeJson({ exitCode: 0, ms: 3, cwd: "/app", stdout: "hello\n", stderr: "", journal: "/logs/j/abc:0" }), [])
  await assert.rejects(call({ path: "note.txt", from: reference(exec) }, [exec]), /write_file\.from names a tool receipt, not content: a receipt says what an act did; a file's bytes stand at the address the receipt's files field names \(stood or earlier\), a stream that rested as its own Block at the address its stdout or stderr names, and text shown inline is passed as text/)
  const process = memory.append(encodeJson({ process: "request:0", state: "exited", events: [{ exit: { code: 0, signal: null } }], delivered: { stdout: 0, stderr: 0 } }), [])
  await assert.rejects(call({ path: "note.txt", from: reference(process) }, [process]), /from names a tool receipt, not content/)
  assert.equal(standing, "", "nothing was written")
  assert.deepEqual(receiptOf(memory, await call({ path: "note.txt", from: reference(content) }, [content])), { bytes: 6, file: reference(content), outcome: "created", path: "note.txt" }, "content itself is placed")
})

test("a read_file window names its path: a whole read is the whole value's window from line 1, a paged read carries its lines, and both answer to the path", () => {
  const whole = readFileWindow({ path: "notes/a.txt" })
  assert.equal(whole?.name, "notes/a.txt")
  assert.equal(whole?.start, 1)
  assert.equal(whole?.end, undefined)
  const paged = readFileWindow({ path: "notes/a.txt", start_line: 40, end_line: 60 })
  assert.deepEqual([paged?.name, paged?.start, paged?.end], ["notes/a.txt", 40, 60])
  assert.equal(paged?.continuation(61, 21), 'read_file {"path":"notes/a.txt","start_line":61,"end_line":81}')
  assert.equal(readFileWindow({ from: "x" }), undefined, "no path, no window")
})

test("read_file reads a PDF as its words while the exact file stands at its own address", async () => {
  const memory = volatileMemory()
  const { pdfDocument } = await import("./pdf-text.test.ts")
  const { pdfText } = await import("../adapters/documents/pdf-text.ts")
  const pdf = pdfDocument(["Quarterly results", "Revenue grew twelve percent."])
  const held: FileValue = Object.freeze({ kind: "file", size: pdf.length, read: () => pdf.slice() })
  const tools = new FileTools({ read: async () => held, write: async () => undefined }, limits, undefined, { pdf: pdfText })
  const tool = selected(tools, "read_file")
  const value = await tool.execute(memory, invocation(memory, tool, materialize(memory, context(), { path: "report.pdf" }, "read_file")))
  const words = text(memory.get(value)!.data())
  assert.match(words, /^\[report\.pdf: PDF text, 1 page, \d+ bytes; the exact file stands at sha256:[0-9a-f]{64}\]\n\n--- page 1 of 1 ---\n/)
  assert.match(words, /Revenue grew twelve percent\./)
  const exact = memory.get(value)!.edges[0]!
  assert.deepEqual(memory.get(exact)!.data(), pdf, "the exact bytes are one edge away for write_file and for tools that want them")
})
