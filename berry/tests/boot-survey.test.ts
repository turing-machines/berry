import assert from "node:assert/strict"
import test from "node:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FileSystem } from "../adapters/computer/file-system.ts"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { Composition } from "../composition/runtime.ts"
import type { Address } from "../memory/address.ts"
import { parseJson } from "../utils/parse-json.cjs"
import type { Files } from "../world/files.ts"
import { Workspace, type SeenPointer } from "../world/workspace.ts"

// Stan staging trace 2026-09-23: the workspace is every program's HOME, so Chromium profiles, npm's cache and XDG
// state stood at its root; each boot read all of it (690 files, 57 MB) through the sandbox bridge, 14–22 s.
const home = (root: string): void => {
  writeFileSync(join(root, "index.html"), "<h1>Kebabs</h1>")
  mkdirSync(join(root, "site", ".well-known"), { recursive: true })
  writeFileSync(join(root, "site", ".well-known", "security.txt"), "contact")
  mkdirSync(join(root, ".berry-browser-probe", "Default", "Cache"), { recursive: true })
  writeFileSync(join(root, ".berry-browser-probe", "Default", "Cache", "data_1"), new Uint8Array(512 * 1024))
  mkdirSync(join(root, ".npm", "_cacache"), { recursive: true })
  writeFileSync(join(root, ".npm", "_cacache", "index"), "npm")
  mkdirSync(join(root, ".config", "google-chrome-for-testing", "Crash Reports"), { recursive: true })
  writeFileSync(join(root, ".config", "google-chrome-for-testing", "Crash Reports", "settings.dat"), "crash")
  writeFileSync(join(root, ".bash_history"), "ls\n")
}

test("programs' own state at the workspace root is never surveyed; work under a dot name inside a project is", async () => {
  const root = mkdtempSync(join(tmpdir(), "berry-home-"))
  try {
    home(root)
    const surveyed = await new FileSystem({ root }).survey(1_000)
    assert.deepEqual(surveyed.files.map(file => file.path), ["index.html", "site/.well-known/security.txt"])
    assert.equal(surveyed.partial, false)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test("an unchanged file is known at birth by its stat: its bytes cross the boundary only when it changed", async () => {
  const root = mkdtempSync(join(tmpdir(), "berry-seen-"))
  try {
    home(root)
    writeFileSync(join(root, "notes.txt"), "one")
    const inner = new FileSystem({ root })
    let reads = 0
    // Bytes cross the boundary when a file value is read, not when it is looked up.
    const files: Files = { read: async path => { const value = await inner.read(path); return value?.kind === "file" ? { ...value, read: () => { reads += 1; return value.read() } } : value },
      write: (path, value) => inner.write(path, value), survey: entries => inner.survey(entries), stat: path => inner.stat(path) }
    const memory = volatileMemory()
    let held: Address | undefined
    const pointer: SeenPointer = { read: () => held, write: address => { held = address } }
    const bounds = { bytes: 1024 * 1024, fileBytes: 1024 * 1024, entries: 1_000 }

    const first = new Workspace(files, bounds, pointer)
    assert.deepEqual(await first.retain(memory), { files: 3, bytes: 25, read: 3, skipped: 0, partial: false })
    assert.equal(reads, 3, "the first birth reads the person's three files and nothing of the programs' state")
    const seen = await first.seen("notes.txt")
    assert.ok(seen)

    reads = 0
    const second = new Workspace(files, bounds, pointer)
    assert.deepEqual(await second.retain(memory), { files: 3, bytes: 25, read: 0, skipped: 0, partial: false }, "the same files are retained")
    assert.equal(reads, 0, "an unchanged workspace costs a survey, never its bytes")
    assert.ok((await second.seen("notes.txt"))?.equals(seen), "the file is seen at the address its bytes stand at")

    writeFileSync(join(root, "notes.txt"), "two!")
    utimesSync(join(root, "notes.txt"), new Date(), new Date(Date.now() + 5_000))
    reads = 0
    const third = new Workspace(files, bounds, pointer)
    assert.deepEqual(await third.retain(memory), { files: 3, bytes: 26, read: 1, skipped: 0, partial: false })
    assert.equal(reads, 1, "only the changed file is read")
    assert.equal(new TextDecoder().decode(memory.get((await third.seen("notes.txt"))!)!.data()), "two!")

    // A pointer naming what does not stand (a birth that ended before its record was published, a restored
    // checkpoint) costs one full reading, never a wrong address.
    reads = 0
    const lost = new Workspace(files, bounds, { read: () => held, write: () => undefined })
    assert.deepEqual(await lost.retain(volatileMemory()), { files: 3, bytes: 26, read: 3, skipped: 0, partial: false })
    assert.equal(reads, 3)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

const catalog = ModelCatalog.fromText(`
providers:
  router: {protocol: openrouter, auth_env: OPENROUTER_API_KEY}
models:
  chat: {provider: router, wire: vendor/chat, max_output: 1024, modalities: {input: [text], output: [text]}, upstream: [Vendor], context: 100000, price: {input: 1, output: 2}}
`)

type Line = Readonly<{ level: string; event: string; data: Record<string, any> }>

test("a birth is timed by its phases, the workspace facts ride with them, and a birth past its budget is a warning", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "berry-birth-"))
  try {
    mkdirSync(join(root, "workspace"), { recursive: true })
    home(join(root, "workspace"))
    const log = join(root, "machine.log")
    const boot = async (): Promise<void> => {
      const runtime = new Composition({ environment: { BERRY_DIR: join(root, "state"), BERRY_WORKSPACE: join(root, "workspace"), BERRY_MODEL: "chat", BERRY_COMPUTER_UNSAFE: "1",
        OPENROUTER_API_KEY: "fixture-key", SERPER_API_KEY: "", LOG_FILE: log, BERRY_BOOT_BUDGET_MS: "1" }, catalog, models: { create: () => ({ generate: async () => ScriptedModel.say("Ready") }) } })
      await runtime.ready
      await runtime.shutdown()
    }
    await boot()
    await boot()
    const births = readFileSync(log, "utf8").split("\n").filter(line => line !== "").map(line => parseJson(line, { repair: false }) as Line).filter(line => line.event === "machine.ready")
    assert.equal(births.length, 2)
    for (const birth of births) {
      assert.equal(birth.level, "warn", "a birth past its budget stands in a warn-level log")
      assert.equal(birth.data.budgetMs, 1)
      for (const phase of ["compiled", "started", "sessions", "workspace", "computer", "recall"]) assert.equal(typeof birth.data.phases[phase], "number", phase)
      assert.ok(birth.data.ms >= birth.data.phases.recall)
    }
    assert.deepEqual([births[0]!.data.workspace.files, births[0]!.data.workspace.read], [2, 2], "the first birth reads the person's two files, never the programs' state")
    assert.deepEqual([births[1]!.data.workspace.files, births[1]!.data.workspace.read], [2, 0], "the second birth knows them by their stat")
  } finally { rmSync(root, { recursive: true, force: true }) }
})
