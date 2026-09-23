import assert from "node:assert/strict"
import test from "node:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FileSystem } from "../adapters/computer/file-system.ts"
import { HostComputer } from "../adapters/computer/host-computer.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { Context } from "../model.ts"
import { materialize, type Tool } from "../processor/invocation.ts"
import { parseReference } from "../processor/references.ts"
import { decodeJson, encodeJson, type Json } from "../utils/json.ts"
import { ComputerTools } from "../world/computer-tools.ts"
import { FileTools, type Files, type FileStat } from "../world/files.ts"
import { Workspace } from "../world/workspace.ts"

const context = (addresses: readonly Address[] = []): Context => Object.freeze({ request: "request", system: "", messages: [], tools: [], addresses: addresses.map(String) })
const run = async (tool: Tool, memory: Memory, args: Json, visible: readonly Address[] = []): Promise<Readonly<Record<string, Json>>> => {
  const argument = materialize(memory, context(visible), args, `${tool.definition.name} arguments`)
  const value = await tool.execute(memory, { request: memory.append(new TextEncoder().encode(`${tool.definition.name}-${Math.random()}`), []), slot: 0, tool: memory.append(encodeJson(tool.definition), []), argument })
  return decodeJson(memory.get(value)!.data()) as Readonly<Record<string, Json>>
}
const named = (tools: readonly Tool[], name: string): Tool => tools.find((tool) => tool.definition.name === name)!

test("partial surveys cannot establish absence, but changes observed on both sides remain facts", async () => {
  const files: Files = { read: () => undefined, write: () => undefined }
  const workspace = new Workspace(files, { bytes: 1024, fileBytes: 1024, entries: 2 })
  const memory = volatileMemory()
  const before = [{ path: "hidden-after", size: 1, mtimeMs: 1 }, { path: "both", size: 1, mtimeMs: 1 }]
  const after = [{ path: "hidden-before", size: 1, mtimeMs: 1 }, { path: "both", size: 2, mtimeMs: 2 }]
  for (const beforePartial of [false, true]) for (const afterPartial of [false, true]) {
    const result = await workspace.absorb(memory, { files: before, partial: beforePartial }, { files: after, partial: afterPartial })
    assert.deepEqual(result.created.map((file) => file.path), beforePartial ? [] : ["hidden-before"])
    assert.deepEqual(result.removed.map((file) => file.path), afterPartial ? [] : ["hidden-after"])
    assert.deepEqual(result.changed, [{ path: "both", size: 2 }])
    assert.equal(result.partial, beforePartial || afterPartial)
  }
})

test("retention skips external read races and excess bytes, but does not hide a Memory failure", async () => {
  const stats: FileStat[] = ["lookup-race", "read-race", "grown", "small"].map((path) => ({ path, size: 1, mtimeMs: 1 }))
  const files: Files = {
    read: (path) => {
      if (path === "lookup-race") throw new Error("disappeared before lookup")
      return { kind: "file", size: 1, read: () => {
        if (path === "read-race") throw new Error("disappeared before read")
        return new Uint8Array(path === "grown" ? 2048 : 1)
      } }
    },
    write: () => undefined,
    survey: () => ({ files: stats, partial: false }),
    stat: (path) => stats.find((stat) => stat.path === path),
  }
  const memory = volatileMemory()
  for (const birth of [false, true]) {
    const workspace = new Workspace(files, { bytes: 1024, fileBytes: 1024, entries: 10 })
    if (birth) assert.deepEqual(await workspace.retain(memory), { files: 1, bytes: 1, read: 1, skipped: 3, partial: false })
    else await workspace.absorb(memory, { files: [], partial: false }, await files.survey!(10))
    for (const path of ["lookup-race", "read-race", "grown"]) assert.equal(await workspace.seen(path), undefined)
    assert.ok(await workspace.seen("small"))
  }
  const broken = volatileMemory()
  broken.append = () => { throw new Error("storage failure") }
  const workspace = new Workspace(files, { bytes: 1024, fileBytes: 1024, entries: 10 })
  await assert.rejects(async () => await workspace.retain(broken), /storage failure/)
  await assert.rejects(async () => await workspace.absorb(broken, { files: [], partial: false }, await files.survey!(10)), /storage failure/)
})

test("a known oversized candidate does not starve a later small new file", async () => {
  const mib = 1024 * 1024
  const before = [{ path: "large", size: 9 * mib, mtimeMs: 1 }]
  const after = [{ path: "large", size: 9 * mib, mtimeMs: 2 }, { path: "small", size: 1, mtimeMs: 2 }]
  const files: Files = {
    read: (path) => { const stat = after.find((held) => held.path === path)!; return { kind: "file", size: stat.size, read: () => new Uint8Array(stat.size) } },
    write: () => undefined,
    stat: (path) => after.find((held) => held.path === path),
  }
  const memory = volatileMemory()
  const workspace = new Workspace(files, { bytes: 20 * mib, fileBytes: 10 * mib, entries: 10 })
  await workspace.saw("large", memory.append(new Uint8Array(9 * mib), []))
  await workspace.absorb(memory, { files: before, partial: false }, { files: after, partial: false })
  assert.ok(await workspace.seen("small"))
})

test("a survey that cannot read its root is partial, not an empty complete workspace", async () => {
  const root = mkdtempSync(join(tmpdir(), "berry-survey-"))
  const files = new FileSystem({ root })
  rmSync(root, { recursive: true })
  assert.deepEqual(await files.survey(10), { files: [], partial: true })
})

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
    const retained = await workspace.retain(memory)
    assert.deepEqual(retained, { files: 2, bytes: 11, read: 2, skipped: 1, partial: false }, "the two small files are retained at birth, the big one is surveyed and skipped, .git is not entered")
    const computer = new HostComputer({ root, environment: { PATH: process.env["PATH"] }, isolated: false, terminationGraceMs: 200 })
    const tools = new ComputerTools(computer, 1_048_576, undefined, true, workspace)
    const fileTools = new FileTools(files, { bytes: 16 * 1024 * 1024, entries: 1_000, depth: 32 }, workspace)
    try {
      const receipt = await run(named(tools.tools, "exec"), memory, { command: "rm a.txt && echo new > c.txt && printf x >> sub/b.txt && printf y >> big.bin && printf z >> .git/index && printf q >> __pycache__/m.pyc" })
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
      const again = await run(named(tools.tools, "exec"), memory, { command: "printf more >> c.txt" })
      const moved = (again["files"] as Readonly<Record<string, Json>>)["changed"] as readonly Readonly<Record<string, Json>>[]
      assert.equal(moved[0]!["path"], "c.txt")
      assert.match(String(moved[0]!["stood"]), /^sha256:/, "read_file made the file seen")
      const quiet = await run(named(tools.tools, "exec"), memory, { command: "true" })
      assert.equal(quiet["files"], undefined, "a line that moves nothing says nothing of files")
      // The bytes a line wrote are seen: a file cp made is absorbed, so the next line that removes it names what stood.
      await run(named(tools.tools, "exec"), memory, { command: "printf fixed > d.bin && cp d.bin e.bin" })
      const gone = await run(named(tools.tools, "exec"), memory, { command: "rm e.bin" })
      const removedE = ((gone["files"] as Readonly<Record<string, Json>>)["removed"] as readonly Readonly<Record<string, Json>>[])[0]!
      assert.equal(removedE["path"], "e.bin")
      assert.match(String(removedE["stood"]), /^sha256:/, "a file a line created stands at the address of its bytes")
      assert.equal(memory.get(parseReference(removedE["stood"], "stood"))!.data().length, 5)
      assert.match(String(gone["note"]), /^the line removed e\.bin: write_file \{"path":"e\.bin","from":"sha256:[0-9a-f]{64}"\} puts its bytes as last seen back\.$/)
      // A time that moved over the same bytes is not a change of content: the file stood.
      const touched = await run(named(tools.tools, "exec"), memory, { command: "touch -d '2001-01-01' d.bin" })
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
    await workspace.retain(memory)
    const computer = new HostComputer({ root, environment: { PATH: process.env["PATH"] }, isolated: false, terminationGraceMs: 200 })
    const tools = new ComputerTools(computer, 1_048_576, undefined, true, workspace)
    const fileTools = new FileTools(files, { bytes: 16 * 1024 * 1024, entries: 1_000, depth: 32 }, workspace)
    try {
      const line = memory.append(new TextEncoder().encode("printf through-the-address"), [])
      const ran = await run(named(tools.tools, "exec"), memory, { command: `sha256:${line}` }, [line])
      assert.equal(ran["stdout"], "through-the-address", "exec ran the Block's text as its line")
      const receipt = memory.append(encodeJson(ran), [])
      await assert.rejects(run(named(fileTools.tools, "write_file"), memory, { path: "receipt.txt", from: `sha256:${receipt}` }, [receipt]), /from names a tool receipt, not content/, "a real current exec receipt cannot masquerade as the stream's bytes")
      assert.equal(await files.read("receipt.txt"), undefined)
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
