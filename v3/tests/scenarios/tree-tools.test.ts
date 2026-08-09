import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import type { JsonValue } from "../../core/json.ts"
import { readTree } from "../../aci/tree.ts"
import { HostComputer } from "../../adapters/computer/host.ts"
import { seedFromDirectory } from "../../composition/seed.ts"
import { EventHub } from "../../server/events.ts"
import { makeServer } from "../../server/http.ts"
import { ScriptedLlm, call, contextHas, say, turn } from "../helpers/scripted-llm.ts"
import { MAIN, makeRig, walkPath, waitFor } from "../helpers/rig.ts"

/**
 * THE FULL CIRCLE OF A FILE TREE (§11): a workspace directory enters the
 * graph as ONE minted tree through the files framing (import_tree), and a
 * workspace program materializes it back through the machine's own doors
 * (export_tree: the /trees listing, the one byte egress). The graph stays
 * the SSOT; the written directory is a working copy.
 */
test("import_tree mints one tree from a directory and export_tree materializes it back", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "berry-tree-"))
  await mkdir(join(workspace, "game", "js"), { recursive: true })
  await mkdir(join(workspace, "game", "node_modules"), { recursive: true })
  const html = "<!doctype html><script type=module src=./js/app.js></script>\n"
  const binary = new Uint8Array([0x0a, 0x00, 0xff, 0x0a, 0x42])
  await writeFile(join(workspace, "game", "index.html"), html)
  await writeFile(join(workspace, "game", "js", "app.js"), "console.log('hi')\n")
  await writeFile(join(workspace, "game", "data.bin"), binary)
  // Skipped by the walk: hidden entries and node_modules never enter.
  await writeFile(join(workspace, "game", ".secret"), "not yours\n")
  await writeFile(join(workspace, "game", "node_modules", "skip.js"), "never\n")

  const env: { BERRY_URL: string } = { BERRY_URL: "" }
  const computer = new HostComputer({ workspace, stopGraceMs: 500, env })
  const seed = await seedFromDirectory(resolve(import.meta.dirname, "..", "..", "seed"))
  const treeId = { block: "" }
  const llm = new ScriptedLlm([
    turn([call("import_tree", { dir: "game" })]),
    // Gates match CONTENT the pass actually shows — the projected tree
    // line, the submit's own words — never tool names or instruction
    // prose, which stand in every window.
    turn([say("imported")], contextHas("[screen tree ")),
    turn(() => [call("export_tree", { tree: treeId.block, dir: "copy" })], contextHas("unfold the tree")),
    turn([say("materialized")], contextHas("into copy")),
  ])
  const rig = makeRig(llm, computer, seed)
  await rig.machine.start(seed)

  await rig.machine.submit(MAIN, "import the game directory")
  await waitFor(async () => llm.remaining() <= 2, 15_000)
  await rig.machine.idle()

  // ONE address for the whole directory: the result names the minted
  // manifest, and the manifest reads back with exactly the walked files.
  const snapshot = await rig.records.snapshot()
  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  const importCall = path.find((e) => e.role === "tool_call" && e.text === "import_tree")!
  const importResult = path.find(
    (e) => e.role === "tool_result" && (e.payload as { [k: string]: JsonValue })["call"] === importCall.id,
  )!
  const payload = importResult.payload as { [k: string]: JsonValue }
  assert.equal(payload["status"], "ok")
  const minted = payload["tree"]
  assert.ok(typeof minted === "string", "the result names the minted tree")
  const manifest = await rig.records.getBlock(snapshot, minted as never)
  const held = readTree(manifest!.payload)!
  assert.deepEqual([...held.files.keys()].sort(), ["data.bin", "index.html", "js/app.js"])
  // The caller's window shows the tree as its one line, pins included —
  // the projection IS the revision vocabulary.
  assert.ok(JSON.stringify(llm.seen[1]).includes("[screen tree "), "the window projects the minted tree line")

  // Materialize back through the machine's own doors.
  const events = new EventHub()
  const server = makeServer(rig.machine, events, { root: "main", model: "test" })
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", () => ready()))
  const address = server.address()
  assert.ok(address !== null && typeof address === "object")
  env.BERRY_URL = `http://127.0.0.1:${String(address.port)}`
  try {
    treeId.block = minted as string
    await rig.machine.submit(MAIN, "unfold the tree into copy")
    await waitFor(async () => llm.remaining() === 0, 15_000)
    await rig.machine.idle()

    const finalPath = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
    assert.equal(finalPath[finalPath.length - 1]!.text, "materialized")
    assert.equal(await readFile(join(workspace, "copy", "index.html"), "utf8"), html)
    assert.equal(await readFile(join(workspace, "copy", "js", "app.js"), "utf8"), "console.log('hi')\n")
    assert.deepEqual([...(await readFile(join(workspace, "copy", "data.bin")))], [...binary], "binary bytes round-trip exact")
  } finally {
    await new Promise<void>((closed) => server.close(() => closed()))
  }
})

test("a written file is already a block: the result pairs it, a fence pins it, nothing is retyped", async () => {
  // THE CLASS, off the dashboard tape: files the model had just written
  // with its own tools got RETYPED into fences, and the retyped app.js
  // drifted 11817 -> 11057 bytes. The seam law: the write itself lands
  // the bytes in the graph, the result pairs path with block, and
  // delivery is a pin — a drift has nothing left to drift.
  const workspace = await mkdtemp(join(tmpdir(), "berry-pin-"))
  const computer = new HostComputer({ workspace, stopGraceMs: 500 })
  const seed = await seedFromDirectory(resolve(import.meta.dirname, "..", "..", "seed"))
  const js = "console.log('pinned, not retyped')\n"
  const written = { block: "" }
  const llm = new ScriptedLlm([
    turn([call("write_file", { file: "game.js", content: js })]),
    turn([say("written")], contextHas('"files":[{"path":"game.js"')),
    turn(
      () => [
        say(
          "Delivering:\n```html screen path=index.html\n<!doctype html><script src=./game.js></script>\n```\n" +
            "```js screen path=game.js at=" +
            written.block +
            "\n```",
        ),
      ],
      contextHas("deliver the game"),
    ),
  ])
  const rig = makeRig(llm, computer, seed)
  await rig.machine.start(seed)

  await rig.machine.submit(MAIN, "draft game.js")
  await waitFor(async () => llm.remaining() <= 1, 15_000)
  await rig.machine.idle()

  // The write's own result pairs the path with the block its bytes stand
  // at — the ack that makes the pin possible.
  const snapshot = await rig.records.snapshot()
  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  const writeCall = path.find((e) => e.role === "tool_call" && e.text === "write_file")!
  const writeResult = path.find(
    (e) => e.role === "tool_result" && (e.payload as { [k: string]: JsonValue })["call"] === writeCall.id,
  )!
  const pairs = (writeResult.payload as { [k: string]: JsonValue })["files"] as readonly { path: string; block: string }[]
  assert.equal(pairs.length, 1)
  assert.equal(pairs[0]!.path, "game.js")
  written.block = pairs[0]!.block

  await rig.machine.submit(MAIN, "deliver the game")
  await waitFor(async () => llm.remaining() === 0, 15_000)
  await rig.machine.idle()

  // The delivered tree holds the EXACT block the write produced: same id,
  // same bytes — a retype is structurally impossible on this road.
  const finalPath = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  const after = await rig.records.snapshot()
  let held: ReturnType<typeof readTree> | undefined
  for (const entry of finalPath) {
    const parts = (entry.payload as { parts?: readonly { kind: string; block?: string }[] }).parts
    if (!Array.isArray(parts)) continue
    for (const part of parts) {
      if (part.kind !== "block" || typeof part.block !== "string") continue
      const referenced = await rig.records.getBlock(after, part.block as never)
      const read = referenced === undefined ? undefined : readTree(referenced.payload)
      if (read !== undefined) held = read
    }
  }
  assert.ok(held !== undefined, "the fences settled as one tree")
  assert.equal(held.files.get("game.js"), written.block, "the tree pins the written block itself")
  const descriptor = await rig.records.getBlock(snapshot, written.block as never)
  const bytes = await rig.blobs.get((descriptor!.payload as { blob: string }).blob as never)
  assert.equal(Buffer.from(bytes!).toString("utf8"), js, "byte-for-byte the file the tool wrote")
})
