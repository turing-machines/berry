import assert from "node:assert/strict"
import test from "node:test"
import { createRequire } from "node:module"
import { createHash } from "node:crypto"
import { mkdtempSync, readdirSync, readFileSync, statSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { resolve, join, basename } from "node:path"
import { Composition, FileSystem, ModelCatalog } from "../public.ts"

const require = createRequire(import.meta.url)
const { UpdateCandidate } = require("../clients/desktop/updates/candidate.cjs")
const { UpdateCommand } = require("../clients/desktop/updates/command.cjs")
const { packageArchive } = require("../clients/desktop/updates/archives.cjs")

test("the packaged candidate reads a standing machine without changing any stored byte", { timeout: 180_000, skip: !process.env["BERRY_VERIFY_DESKTOP_UPDATE"] }, async t => {
  const directory = mkdtempSync(join(tmpdir(), "berry-packaged-update-"))
  const state = join(directory, "state"), workspace = join(directory, "workspace")
  const resources = resolve(process.env["BERRY_UPDATE_RESOURCES"] ?? "clients/desktop")
  const release = JSON.parse(readFileSync(join(resources, "runtime", "release.json"), "utf8"))
  assert.equal(release.platform, process.platform, "execute this acceptance on the target operating system")
  const command = new UpdateCommand(process.env)
  const archive = packageArchive({ platform: process.platform, arch: process.arch, command,
    tool: join(resources, "runtime", "archive", process.platform === "win32" ? "7z.exe" : "7zz"), installed: process.env["BERRY_UPDATE_INSTALLED"] })
  const packages = process.env["BERRY_UPDATE_ARTIFACT"] ? [resolve(process.env["BERRY_UPDATE_ARTIFACT"])]
    : readdirSync("clients/desktop/release").filter(file => file.endsWith(archive.extension)).map(file => resolve("clients/desktop/release", file))
  assert.equal(packages.length, 1, "select exactly one platform package")
  const file = packages[0]!
  const runtime = new Composition({ catalog: ModelCatalog.fromText("providers: { fixture: { protocol: openai, auth_env: UNUSED } }\nmodels: { fixture: { provider: fixture, wire: fixture, max_output: 128 } }"),
    environment: { BERRY_DIR: state, BERRY_WORKSPACE: workspace, BERRY_MODEL: "fixture", LOG: "off" },
    files: new FileSystem({ root: workspace, create: true }), computer: { spawn: async () => { throw new Error("No tools during update acceptance") } },
    models: { create: () => ({ generate: async () => ({ items: [{ kind: "text", text: "This history must survive an update." }], finishReason: "stop" }) }) },
  })
  await runtime.ready
  const candidate = new UpdateCandidate({ archive, command, directory: join(directory, "candidates"), platform: process.platform, arch: process.arch })
  t.after(async () => { await candidate.clear(); await runtime.shutdown(); rmSync(directory, { recursive: true, force: true }) })
  await runtime.ready
  await runtime.world.input([{ kind: "text", text: "Keep this conversation." }])
  assert.equal((await runtime.prepareUpdate()).ready, true)
  const snapshot = (directory: string): unknown => Object.fromEntries(readdirSync(directory).sort().map(file => {
    const absolute = join(directory, file)
    return [file, statSync(absolute).isDirectory() ? snapshot(absolute) : createHash("sha256").update(readFileSync(absolute)).digest("hex")]
  }))
  const before = snapshot(state), head = runtime.world.head.toString()
  const event = { version: release.version, downloadedFile: file, files: [{ url: basename(file), size: statSync(file).size, sha512: createHash("sha512").update(readFileSync(file)).digest("base64") }] }
  const signal = AbortSignal.timeout(150_000)
  await candidate.stage(event, signal)
  assert.equal((await candidate.inspect({ directory: state, head }, signal)).head, head)
  assert.deepEqual(snapshot(state), before)
  runtime.cancelUpdate()
  await runtime.world.input([{ kind: "text", text: "The installed version can continue." }])
})
