import assert from "node:assert/strict"
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { FileSystem } from "../adapters/file-system.ts"
import { ScriptedModel } from "../adapters/scripted-model.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { Address } from "../memory/address.ts"
import { edgeSet } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { materialize, type Tool, type ToolInvocation } from "../processor/invocation.ts"
import { parseReference, reference } from "../processor/references.ts"
import { decodeJson, encodeJson, isJsonObject } from "../utils/json.ts"
import type { Context } from "../processor/model.ts"
import { Processor } from "../processor/processor.ts"
import { FileTools, type FileValue } from "../world/files.ts"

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

test("FileSystem confines paths, rejects symbolic links, and atomically replaces files", () => {
  const root = mkdtempSync(join(tmpdir(), "berry-files-"))
  const outside = mkdtempSync(join(tmpdir(), "berry-outside-"))
  try {
    writeFileSync(join(outside, "secret"), "outside")
    symlinkSync(outside, join(root, "escape"))
    const files = new FileSystem({ root, spellings: { "/workspace": root } })

    assert.throws(() => files.read("../secret"), /escapes its root/)
    assert.throws(() => files.read("escape/secret"), /parent is not a directory/)
    files.write("/workspace/nested/value.txt", file("first"))
    files.write("nested/value.txt", file("second"))
    const observed = files.read("nested/value.txt")
    assert.equal(observed?.kind, "file")
    assert.equal(observed?.kind === "file" ? text(observed.read()) : undefined, "second")

    const changed: FileValue = { kind: "file", size: 1, read: () => bytes("changed") }
    assert.throws(() => files.write("nested/value.txt", changed), /file changed while writing/)
    assert.equal(text((files.read("nested/value.txt") as Extract<FileValue, { kind: "file" }>).read()), "second")
    assert.throws(() => files.write("rejected", directory(["child", changed])), /file changed while writing/)
    assert.equal(files.read("rejected"), undefined)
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
    const readDirectory = selected(tools, "read_directory")
    const writeDirectory = selected(tools, "write_directory")

    const writeArgument = materialize(memory, context(), { path: "note.txt", text: "alpha\nbeta\n" }, "write_file arguments")
    assert.deepEqual(decodeJson(memory.get(writeArgument)!.data()), { path: "note.txt", text: "alpha\nbeta\n" })
    const written = await write.execute(memory, invocation(memory, write, writeArgument))
    assert.equal(text(memory.get(written)!.data()), "alpha\nbeta\n")

    const dependency = memory.append(bytes("dependency"), [])
    const composite = memory.append(bytes("byte face"), [dependency])
    const fromArgument = materialize(memory, context([composite]), { path: "face.txt", from: reference(composite) }, "write_file arguments")
    const normalized = await write.execute(memory, invocation(memory, write, fromArgument))
    assert.equal(normalized.equals(composite), false)
    assert.deepEqual(memory.get(normalized)?.edges, [])
    assert.equal(text(memory.get(normalized)!.data()), "byte face")

    const readArgument = materialize(memory, context(), { path: "note.txt" }, "read_file arguments")
    const observed = await read.execute(memory, invocation(memory, read, readArgument))
    assert.equal(observed.toString(), written.toString())
    const editArgument = materialize(memory, context([observed]), {
      path: "note.txt",
      from: reference(observed),
      edits: [{ old: "alpha", new: "ALPHA" }, { after: 2, new: "gamma\n" }],
    }, "edit_file arguments")
    const edited = await edit.execute(memory, invocation(memory, edit, editArgument))
    assert.equal(text(memory.get(edited)!.data()), "ALPHA\nbeta\ngamma\n")
    assert.equal((await edit.execute(memory, invocation(memory, edit, editArgument))).toString(), edited.toString())

    files.write("note.txt", file("concurrent"))
    await assert.rejects(edit.execute(memory, invocation(memory, edit, editArgument)), /file changed/)

    files.write("source", directory(
      ["a.txt", file("A")],
      ["nested", directory(["b.txt", file("B")])],
    ))
    const directoryArgument = materialize(memory, context(), { path: "source" }, "read_directory arguments")
    const graph = await readDirectory.execute(memory, invocation(memory, readDirectory, directoryArgument))
    const rootBlock = memory.get(graph)
    assert.ok(rootBlock !== undefined)
    assert.deepEqual(decodeJson(rootBlock.data()), {
      entries: [
        { edge: rootBlock.edges.findIndex((edge) => text(memory.get(edge)!.data()) === "A"), kind: "file", name: "a.txt" },
        { edge: rootBlock.edges.findIndex((edge) => text(memory.get(edge)!.data()).includes("b.txt")), kind: "directory", name: "nested" },
      ],
    })

    const copyArgument = materialize(memory, context([graph]), { path: "copy", from: reference(graph) }, "write_directory arguments")
    assert.equal((await writeDirectory.execute(memory, invocation(memory, writeDirectory, copyArgument))).toString(), graph.toString())
    assert.equal((await writeDirectory.execute(memory, invocation(memory, writeDirectory, copyArgument))).toString(), graph.toString())
    const copied = files.read("copy")
    assert.equal(copied?.kind, "directory")
    const nested = copied?.kind === "directory" ? copied.entries.find((entry) => entry.name === "nested")?.value : undefined
    const nestedFile = nested?.kind === "directory" ? nested.entries[0]?.value : undefined
    assert.equal(nestedFile?.kind === "file" ? text(nestedFile.read()) : undefined, "B")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

const descriptor = (memory: Memory): Address => {
  const entry = memory.append(bytes("entry"), [])
  const edges = edgeSet([entry])
  return memory.append(contextDescriptorData(
    { name: "root", description: "root", parameters: { type: "object", additionalProperties: true } },
    edges.findIndex((edge) => edge.equals(entry)),
  ), edges)
}

test("a named file call projects its explicit argument edge as visible authority", async () => {
  const root = mkdtempSync(join(tmpdir(), "berry-file-projection-"))
  try {
    const memory = volatileMemory()
    const tools = new FileTools(new FileSystem({ root }), limits)
    const processor = new Processor(memory, { resultBytes: 1_000_000, tools: tools.tools })
    const source = memory.append(bytes("value"), [])
    const origin = processor.origin(descriptor(memory), source)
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
    assert.equal(compiled.addresses.includes(parseReference(from, "write_file.from").toString()), true)
    const projected = compiled.messages.at(-1)
    assert.equal(projected?.role, "tool")
    assert.equal(projected?.content[0]?.kind === "text" ? JSON.parse(projected.content[0].text).result.content : undefined, "value")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
