import assert from "node:assert/strict"
import test from "node:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FileSystem } from "../adapters/file-system.ts"
import { HostComputer } from "../adapters/host-computer.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { Context } from "../model.ts"
import { materialize, type Tool } from "../processor/invocation.ts"
import { parseReference } from "../processor/references.ts"
import { decodeJson, encodeJson, type Json } from "../utils/json.ts"
import { ComputerTools } from "../world/computer-tools.ts"
import { FileTools } from "../world/files.ts"
import { Workspace } from "../world/workspace.ts"

const context = (addresses: readonly Address[] = []): Context => Object.freeze({ request: "request", system: "", messages: [], tools: [], addresses: addresses.map(String) })
const run = async (tool: Tool, memory: Memory, args: Json, visible: readonly Address[] = []): Promise<Readonly<Record<string, Json>>> => {
  const argument = materialize(memory, context(visible), args, `${tool.definition.name} arguments`)
  const value = await tool.execute(memory, { request: memory.append(new TextEncoder().encode(`${tool.definition.name}-${Math.random()}`), []), slot: 0, tool: memory.append(encodeJson(tool.definition), []), argument })
  return decodeJson(memory.get(value)!.data()) as Readonly<Record<string, Json>>
}
const named = (tools: readonly Tool[], name: string): Tool => tools.find((tool) => tool.definition.name === name)!

test("the world at birth and the file receipt: a line that removes or changes a file the machine saw names it with the address of what stood, and write_file {from} puts it back", { timeout: 20_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "berry-workspace-"))
  try {
    writeFileSync(join(root, "a.txt"), "alpha\n")
    mkdirSync(join(root, "sub"))
    writeFileSync(join(root, "sub", "b.txt"), "beta\n")
    writeFileSync(join(root, "big.bin"), new Uint8Array(2 * 1024 * 1024))
    mkdirSync(join(root, ".git"))
    writeFileSync(join(root, ".git", "index"), "x")
    mkdirSync(join(root, "__pycache__"))
    writeFileSync(join(root, "__pycache__", "m.pyc"), "c")
    const files = new FileSystem({ root })
    const workspace = new Workspace(files, { bytes: 8 * 1024 * 1024, fileBytes: 1024 * 1024, entries: 1_000 })
    const memory = volatileMemory()
    const retained = workspace.retain(memory)
    assert.deepEqual(retained, { files: 2, bytes: 11, skipped: 1, partial: false }, "the two small files are retained at birth, the big one is surveyed and skipped, .git is not entered")
    const computer = new HostComputer({ root, environment: { PATH: process.env["PATH"] }, isolated: false, terminationGraceMs: 200 })
    const tools = new ComputerTools(computer, 1_048_576, undefined, true, workspace)
    const fileTools = new FileTools(files, { bytes: 16 * 1024 * 1024, entries: 1_000, depth: 32 }, workspace)
    try {
      const receipt = await run(named(tools.tools, "bash"), memory, { command: "rm a.txt && echo new > c.txt && printf x >> sub/b.txt && printf y >> big.bin && printf z >> .git/index && printf q >> __pycache__/m.pyc" })
      assert.equal(receipt["exitCode"], 0)
      const changes = receipt["files"] as Readonly<Record<string, Json>>
      assert.deepEqual(changes["created"], [{ path: "c.txt", bytes: 4 }], "a created file is named with its size")
      const removed = changes["removed"] as readonly Readonly<Record<string, Json>>[]
      assert.equal(removed.length, 1)
      assert.equal(removed[0]!["path"], "a.txt")
      assert.equal(removed[0]!["bytes"], 6)
      assert.match(String(removed[0]!["stood"]), /^sha256:[0-9a-f]{64}$/, "the removed file's bytes stand at the address the receipt names")
      const changed = changes["changed"] as readonly Readonly<Record<string, Json>>[]
      assert.deepEqual(changed.map((change) => change["path"]), ["big.bin", "sub/b.txt"])
      assert.equal(changed[1]!["bytes"], 6)
      assert.match(String(changed[1]!["stood"]), /^sha256:/, "a changed file the machine saw names what stood")
      assert.equal(changed[0]!["stood"], undefined, "the big file was surveyed, never retained: no address stands for it")
      assert.match(String(receipt["note"]), /^the line removed a\.txt: write_file \{"path":"a\.txt","from":"sha256:[0-9a-f]{64}"\} puts its bytes as last seen back; changed big\.bin \(now 2\.0 MB\); sub\/b\.txt \(now 6 B; write_file \{"path":"sub\/b\.txt","from":"sha256:[0-9a-f]{64}"\} puts its bytes as last seen back\); created 1 file \(c\.txt 4 B\)\.$/, "the note leads with the literal repair, names a few changes with their new size, and the paths stand once more in files")
      assert.equal(readFileSync(join(root, ".git", "index"), "utf8"), "xz", ".git was touched and not reported: the survey does not enter it")
      assert.equal(readFileSync(join(root, "__pycache__", "m.pyc"), "utf8"), "cq", "a cache was touched and not reported: the survey does not enter caches")
      // The road back: the removed file returns whole from the record.
      const stood = parseReference(removed[0]!["stood"], "stood")
      const restored = await run(named(fileTools.tools, "write_file"), memory, { path: "a.txt", from: String(removed[0]!["stood"]) }, [stood])
      assert.equal(restored["outcome"], "created")
      assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "alpha\n")
      // A file read_file saw is seen at its bytes: the next line that changes it names what stood.
      const read = named(fileTools.tools, "read_file")
      await read.execute(memory, { request: memory.append(new TextEncoder().encode("read"), []), slot: 0, tool: memory.append(encodeJson(read.definition), []), argument: materialize(memory, context(), { path: "c.txt" }, "read_file arguments") })
      const again = await run(named(tools.tools, "bash"), memory, { command: "printf more >> c.txt" })
      const moved = (again["files"] as Readonly<Record<string, Json>>)["changed"] as readonly Readonly<Record<string, Json>>[]
      assert.equal(moved[0]!["path"], "c.txt")
      assert.match(String(moved[0]!["stood"]), /^sha256:/, "read_file made the file seen")
      const quiet = await run(named(tools.tools, "bash"), memory, { command: "true" })
      assert.equal(quiet["files"], undefined, "a line that moves nothing says nothing of files")
      // The bytes a line wrote are seen: a file cp made is absorbed, so the next line that removes it names what stood.
      await run(named(tools.tools, "bash"), memory, { command: "printf fixed > d.bin && cp d.bin e.bin" })
      const gone = await run(named(tools.tools, "bash"), memory, { command: "rm e.bin" })
      const removedE = ((gone["files"] as Readonly<Record<string, Json>>)["removed"] as readonly Readonly<Record<string, Json>>[])[0]!
      assert.equal(removedE["path"], "e.bin")
      assert.match(String(removedE["stood"]), /^sha256:/, "a file a line created stands at the address of its bytes")
      assert.equal(memory.get(parseReference(removedE["stood"], "stood"))!.data().length, 5)
      assert.match(String(gone["note"]), /^the line removed e\.bin: write_file \{"path":"e\.bin","from":"sha256:[0-9a-f]{64}"\} puts its bytes as last seen back\.$/)
      // A time that moved over the same bytes is not a change of content: the file stood.
      const touched = await run(named(tools.tools, "bash"), memory, { command: "touch -d '2001-01-01' d.bin" })
      const touchedD = ((touched["files"] as Readonly<Record<string, Json>>)["changed"] as readonly Readonly<Record<string, Json>>[])[0]!
      assert.equal(touchedD["path"], "d.bin")
      assert.match(String(touchedD["stood"]), /^sha256:/, "the same bytes stood: stood is decided by content, not by time")
      assert.equal(touchedD["earlier"], undefined)
    } finally {
      await tools.shutdown()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("a text parameter takes the address of a text Block in place of the text, for every tool at the one argument reader: the record keeps the address, the tool receives the text", { timeout: 20_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "berry-read-through-"))
  try {
    const files = new FileSystem({ root })
    const workspace = new Workspace(files, { bytes: 8 * 1024 * 1024, fileBytes: 1024 * 1024, entries: 1_000 })
    const memory = volatileMemory()
    workspace.retain(memory)
    const computer = new HostComputer({ root, environment: { PATH: process.env["PATH"] }, isolated: false, terminationGraceMs: 200 })
    const tools = new ComputerTools(computer, 1_048_576, undefined, true, workspace)
    const fileTools = new FileTools(files, { bytes: 16 * 1024 * 1024, entries: 1_000, depth: 32 }, workspace)
    try {
      const line = memory.append(new TextEncoder().encode("printf through-the-address"), [])
      const ran = await run(named(tools.tools, "bash"), memory, { command: `sha256:${line}` }, [line])
      assert.equal(ran["stdout"], "through-the-address", "bash ran the Block's text as its line")
      const text = memory.append(new TextEncoder().encode("alpha\nbeta\n"), [])
      const written = await run(named(fileTools.tools, "write_file"), memory, { path: "a.txt", text: `sha256:${text}` }, [text])
      assert.equal(written["outcome"], "created")
      assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "alpha\nbeta\n", "write_file wrote the Block's text")
      const replacement = memory.append(new TextEncoder().encode("gamma"), [])
      const edited = await run(named(fileTools.tools, "edit_file"), memory, { path: "a.txt", from: String(written["file"]), edits: [{ old: "beta", new: `sha256:${replacement}` }] }, [replacement, parseReference(written["file"], "file")])
      assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "alpha\ngamma\n", "an edit's new text by address, at any depth; from stays the address it is")
      assert.match(String(edited["file"]), /^sha256:/)
      const binary = memory.append(new Uint8Array([0xff, 0xfe, 0x00, 0x01]), [])
      await assert.rejects(run(named(fileTools.tools, "write_file"), memory, { path: "b.txt", text: `sha256:${binary}` }, [binary]), /write_file\.text names sha256:[0-9a-f]{64}, a Block that is not text \(4 bytes\): a text parameter takes text or the address of a text Block; bytes go to the computer with write_file \{path, from\}/)
      const copied = await run(named(fileTools.tools, "write_file"), memory, { path: "b.bin", from: `sha256:${binary}` }, [binary])
      assert.equal(copied["outcome"], "created", "from is the address itself and places the bytes")
      assert.equal(readFileSync(join(root, "b.bin")).length, 4)
    } finally {
      await tools.shutdown()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
