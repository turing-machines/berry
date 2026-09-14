import assert from "node:assert/strict"
import test from "node:test"
import { createRequire } from "node:module"
import { createHash } from "node:crypto"
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
const require = createRequire(import.meta.url)
const { UpdateCandidate } = require("../clients/desktop/updates/candidate.cjs")
const { UpdateCommand } = require("../clients/desktop/updates/command.cjs")

function fixture(t: { after(callback: () => void): void }) {
  const root = mkdtempSync(join(tmpdir(), "berry-candidate-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const file = join(root, "update.exe"), directory = join(root, "staging"), state = join(root, "state")
  mkdirSync(state)
  const bytes = Buffer.from("vendor verified package bytes")
  writeFileSync(file, bytes)
  const event = { version: "1.1.0", downloadedFile: file, files: [{ url: "update.exe", sha512: createHash("sha512").update(bytes).digest("base64"), size: bytes.length }] }
  const release = { version: "1.1.0", platform: "win32", arch: "x64" }
  let unpacked = 0
  const archive = { extension: ".exe", unpack: async (_file: string, output: string) => {
    unpacked++
    const runtime = join(output, "runtime")
    mkdirSync(join(runtime, "node"), { recursive: true })
    mkdirSync(join(runtime, "dist", "composition"), { recursive: true })
    writeFileSync(join(runtime, "node", "node.exe"), "candidate Node")
    writeFileSync(join(runtime, "dist", "composition", "runtime-probe.js"), "candidate reader")
    writeFileSync(join(runtime, "release.json"), JSON.stringify(release))
    return runtime
  } }
  return { root, file, directory, state, event, release, archive, unpacked: () => unpacked }
}

test("preflight uses only the delivered reader, with read-only state grants and the prepared head", async t => {
  const data = fixture(t), signal = new AbortController().signal
  const commands: { executable: string; args: string[] }[] = []
  const command = { run: async (executable: string, args: string[]) => { commands.push({ executable, args }); return { stdout: JSON.stringify({ version: 1, compatible: true, storage: 1, head: "saved-head" }) } } }
  const candidate = new UpdateCandidate({ ...data, command, platform: "win32", arch: "x64" })
  await candidate.stage(data.event, signal)
  await candidate.inspect({ directory: data.state, head: "saved-head" }, signal)
  assert.equal(commands.length, 1)
  assert.ok(commands[0]!.executable.startsWith(data.directory))
  assert.ok(commands[0]!.args.includes("--permission"))
  assert.ok(commands[0]!.args.includes(`--allow-fs-read=${data.state}`))
  assert.ok(commands[0]!.args.every(arg => !arg.startsWith("--allow-fs-write")))
  await assert.rejects(candidate.inspect({ directory: data.state, head: "another-head" }, signal), { code: "update_incompatible" })
  writeFileSync(data.file, "changed installer")
  await assert.rejects(candidate.confirm(signal), /installer changed/)
  await candidate.clear()
  assert.deepEqual(readdirSync(data.directory), [])
})

test("changed downloads and release/platform mismatches cannot execute candidate code", async t => {
  const data = fixture(t), signal = new AbortController().signal
  const candidate = new UpdateCandidate({ ...data, platform: "win32", arch: "x64", command: { run: () => { throw new Error("Must not execute") } } })
  await assert.rejects(candidate.stage({ ...data.event, files: [{ ...data.event.files[0], sha512: Buffer.alloc(64).toString("base64") }] }, signal), /changed after download/)
  assert.equal(data.unpacked(), 0)
  data.release.version = "wrong-release"
  await assert.rejects(candidate.stage(data.event, signal), /does not match/)
  assert.deepEqual(readdirSync(data.directory), [])
  await assert.rejects(candidate.inspect({ directory: data.state }, signal), /not ready/)
})

test("update subprocesses do not inherit provider credentials or Node injection options", async () => {
  const command = new UpdateCommand({ PATH: process.env["PATH"], SystemRoot: process.env["SystemRoot"], BERRY_SECRET: "fixture", NODE_OPTIONS: "--invalid-injected-option" })
  const result = await command.run(process.execPath, ["-e", "process.stdout.write(JSON.stringify({secret:!!process.env.BERRY_SECRET,options:!!process.env.NODE_OPTIONS}))"], { cwd: process.cwd(), signal: new AbortController().signal })
  assert.deepEqual(JSON.parse(result.stdout), { secret: false, options: false })
})
