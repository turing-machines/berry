import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import type { JsonValue } from "../../core/json.ts"
import { BLOB_TYPE } from "../../core/block.ts"
import { decodeBlobPayload } from "../../core/blob.ts"
import { HostComputer } from "../../adapters/computer/host.ts"
import { seedFromDirectory } from "../../composition/seed.ts"
import { ScriptedLlm, call, contextHas, say, turn } from "../helpers/scripted-llm.ts"
import { MAIN, makeRig, walkPath, waitFor } from "../helpers/rig.ts"

/**
 * The seeded file tools (read_file, write_file, edit_file) are ordinary
 * Computer programs: JSON input on stdin, workspace-relative paths, JSON
 * result on stdout. The witness runs the real seed image against a real
 * shell and checks the workspace file itself.
 */
test("seeded file tools write, read and edit a workspace file end to end", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "berry-files-"))
  const computer = new HostComputer({ workspace, stopGraceMs: 500 })
  const seed = await seedFromDirectory(resolve(import.meta.dirname, "..", "..", "seed"))

  const llm = new ScriptedLlm([
    turn([call("write_file", { file: "notes.txt", content: "alpha\nbeta\n" })]),
    turn([call("read_file", { file: "notes.txt" })], contextHas("created")),
    turn([call("edit_file", { file: "notes.txt", old: "beta", new: "gamma" })], contextHas("alpha")),
    // old equal to new is an ASSERTION: ok, replacements 0, the snippet as
    // proof. A live model asked exactly this — and the refusal it got sent
    // it into a three-call shell detour to learn what this answer states.
    turn([call("edit_file", { file: "notes.txt", old: "gamma", new: "gamma" })], contextHas("replacements")),
    turn([say("edited")], contextHas("noop")),
  ])
  const rig = makeRig(llm, computer, seed)
  await rig.machine.start(seed)

  await rig.machine.submit(MAIN, "keep a note in notes.txt")
  await waitFor(async () => llm.remaining() === 0, 15_000)
  await rig.machine.idle()

  // The workspace file is the final truth of the tool chain.
  assert.equal(await readFile(join(workspace, "notes.txt"), "utf8"), "alpha\ngamma\n")

  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  assert.equal(path[path.length - 1]!.text, "edited")
  const results = path.filter((e) => e.role === "tool_result")
  const settled = results.map((e) => (e.payload as { [k: string]: unknown })["status"])
  assert.ok(
    settled.filter((s) => s === "ok").length >= 3,
    `each file tool call settles ok, observed: ${settled.join(",")}`,
  )
})

/**
 * The full circle that keeps the graph the SSOT: a workspace file is a
 * draft; import_file (whole framing) admits its exact bytes as one blob
 * block on the trajectory; execution then runs FROM THE BLOCK, never from
 * the filesystem.
 */
test("import_file admits exact file bytes as one blob and sys_exec runs the imported block", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "berry-import-"))
  const computer = new HostComputer({ workspace, stopGraceMs: 500 })
  const seed = await seedFromDirectory(resolve(import.meta.dirname, "..", "..", "seed"))
  const content = "#!/bin/sh\necho from-imported-file\n"
  const imported = { block: "" }

  const llm = new ScriptedLlm([
    turn([call("write_file", { file: "greet.sh", content })]),
    turn([call("import_file", { file: "greet.sh" })], contextHas("created")),
    turn([say("imported")], contextHas("import_file")),
    turn(() => [call("sys_exec", { at: { block: imported.block } })], contextHas("run the import")),
    turn([say("ran the imported blob")], contextHas("from-imported-file")),
  ])
  const rig = makeRig(llm, computer, seed)
  await rig.machine.start(seed)

  await rig.machine.submit(MAIN, "draft greet.sh and import it")
  await waitFor(async () => llm.remaining() <= 2, 15_000)
  await rig.machine.idle()

  // The import result references exactly one blob block holding the file's
  // exact bytes, newlines included — one artifact, one immutable blob.
  const snapshot = await rig.records.snapshot()
  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  const importCall = path.find((e) => e.role === "tool_call" && e.text === "import_file")!
  const importResult = path.find(
    (e) => e.role === "tool_result" && (e.payload as { [k: string]: JsonValue })["call"] === importCall.id,
  )!
  assert.equal((importResult.payload as { [k: string]: JsonValue })["status"], "ok")
  const parts = (importResult.payload as { [k: string]: JsonValue })["parts"] as readonly JsonValue[]
  const blobBlocks = []
  for (const part of parts) {
    const id = (part as { [k: string]: JsonValue })["block"] as string
    const block = await rig.records.getBlock(snapshot, id as never)
    if (block !== undefined && block.type === BLOB_TYPE) blobBlocks.push(block)
  }
  assert.equal(blobBlocks.length, 1, "exactly one blob part on the import result")
  const descriptor = decodeBlobPayload(blobBlocks[0]!.payload)
  const bytes = await rig.blobs.get(descriptor.blob)
  assert.deepEqual(Buffer.from(bytes!).toString("utf8"), content)

  // Act two: the imported blob runs natively from the graph.
  imported.block = blobBlocks[0]!.id
  await rig.machine.submit(MAIN, "run the import")
  await waitFor(async () => llm.remaining() === 0, 15_000)
  await rig.machine.idle()
  const finalPath = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  assert.equal(finalPath[finalPath.length - 1]!.text, "ran the imported blob")
})
