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
    const files = new FileSystem({ root })
    const workspace = new Workspace(files, { bytes: 8 * 1024 * 1024, fileBytes: 1024 * 1024, entries: 1_000 })
    const memory = volatileMemory()
    const retained = workspace.retain(memory)
    assert.deepEqual(retained, { files: 2, bytes: 11, skipped: 1, partial: false }, "the two small files are retained at birth, the big one is surveyed and skipped, .git is not entered")
    const computer = new HostComputer({ root, environment: { PATH: process.env["PATH"] }, isolated: false, terminationGraceMs: 200 })
    const tools = new ComputerTools(computer, 1_048_576, undefined, true, workspace)
    const fileTools = new FileTools(files, { bytes: 16 * 1024 * 1024, entries: 1_000, depth: 32 }, workspace)
    try {
      const receipt = await run(named(tools.tools, "bash"), memory, { command: "rm a.txt && echo new > c.txt && printf x >> sub/b.txt && printf y >> big.bin && printf z >> .git/index" })
      assert.equal(receipt["exitCode"], 0)
      const changes = receipt["files"] as Readonly<Record<string, Json>>
      assert.deepEqual(changes["created"], ["c.txt"])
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
      assert.match(String(receipt["note"]), /^the line removed a\.txt \(its bytes as last seen stand at sha256:[0-9a-f]{64}\), changed 2 files, created 1 file; files names each with the address its bytes stand at where the machine had seen them \(1 of the changed\), and write_file \{path, from\} puts them back\.$/, "the note names the removal and counts the rest; the paths stand once, in files")
      assert.equal(readFileSync(join(root, ".git", "index"), "utf8"), "xz", ".git was touched and not reported: the survey does not enter it")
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
    } finally {
      await tools.shutdown()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
