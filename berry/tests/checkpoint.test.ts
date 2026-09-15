import assert from "node:assert/strict"
import test from "node:test"
import { createHash } from "node:crypto"
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readlinkSync, lstatSync, existsSync, rmSync, readdirSync, unlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { symlinkSync } from "node:fs"
import { MachineCheckpoint } from "../adapters/storage/machine-checkpoint.ts"
import { CheckpointArchive } from "../adapters/storage/checkpoint-archive.ts"
import { extract } from "tar"
import { FileStorage, FileHead } from "../adapters/storage/file-storage.ts"
import { Memory } from "../memory/memory.ts"
import { Machine } from "../machine.ts"
import { exportBundle } from "../memory/bundle.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { setImmediate as yieldHost } from "node:timers/promises"

const setup = async (t: test.TestContext) => {
  const root = mkdtempSync(join(tmpdir(), "berry-checkpoint-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const state = join(root, "state"), workspace = join(root, "workspace")
  mkdirSync(state); mkdirSync(workspace)
  const memory = new Memory(new FileStorage(join(state, "blocks")))
  const body = memory.append(Buffer.from("checkpoint fixture"), [])
  const descriptor = memory.append(contextDescriptorData({ name: "fixture", description: "fixture", parameters: { type: "object", additionalProperties: false } }, 0), [body])
  const model = new ScriptedModel([ScriptedModel.say("saved response")])
  const machine = new Machine({ memory, heads: new FileHead(state), model: () => model, resultBytes: 100000 })
  await machine.start(exportBundle(memory, descriptor), memory.append(Buffer.from("{}"), []))
  const checkpoint = new MachineCheckpoint({ bytes: 10 * 1048576, entries: 1000 })
  const signal = AbortSignal.timeout(10000)
  return { root, state, workspace, memory, machine, checkpoint, signal }
}

test("checkpoint capture yields during payload writes and cancellation removes only its incomplete destination", async t => {
  const f = (await setup(t))
  const head = f.machine.head.toString()
  const destination = join(f.root, "interrupted")
  const cancellation = new AbortController()
  const capture = f.checkpoint.capture(f.state, f.workspace, destination, cancellation.signal)
  const rejected = assert.rejects(capture, /stop checkpoint|aborted/)
  const deadline = AbortSignal.timeout(5000)
  while (!existsSync(join(destination, "files")) || !readdirSync(join(destination, "files")).length) {
    await yieldHost(undefined, { signal: deadline })
  }
  assert.equal(existsSync(join(destination, "manifest.json")), false, "the manifest cannot publish before payload writes finish")
  cancellation.abort(new Error("stop checkpoint"))
  await rejected
  assert.equal(existsSync(destination), false)
  assert.equal(new FileHead(f.state).read()?.toString(), head)
  assert.ok(f.memory.get(f.machine.head))
})

test("download archive restores through the common checkpoint reader and never overwrites another download", async t => {
  const f = (await setup(t))
  const checkpoint = new MachineCheckpoint({ bytes: 10 * 1048576, entries: 1000, excludeWorkspace: [".berry-browser"] })
  mkdirSync(join(f.workspace, ".berry-browser"))
  writeFileSync(join(f.workspace, ".berry-browser", "Cookies"), "private site session")
  writeFileSync(join(f.workspace, "report.txt"), "portable result")
  const source = join(f.root, "checkpoint"), archive = join(f.root, "machine.tar.gz")
  const receipt = await checkpoint.capture(f.state, f.workspace, source, f.signal)
  const transport = new CheckpointArchive()
  await transport.write(source, receipt, archive, f.signal)
  const original = readFileSync(archive)
  await assert.rejects(transport.write(source, receipt, archive, f.signal), /EEXIST/)
  assert.deepEqual(readFileSync(archive), original)
  rmSync(source, { recursive: true }); rmSync(f.state, { recursive: true }); rmSync(f.workspace, { recursive: true })
  mkdirSync(source)
  await extract({ file: archive, cwd: source, strict: true })
  const restored = join(f.root, "restored")
  assert.deepEqual(await f.checkpoint.restore(source, receipt.manifestHash, restored, f.signal), receipt)
  assert.equal(readFileSync(join(restored, "workspace/report.txt"), "utf8"), "portable result")
  assert.equal(existsSync(join(restored, "workspace/.berry-browser")), false)
})

test("checkpoint restores executable selected history and files after loss of source, excluding service credentials", async t => {
  const f = (await setup(t))
  await f.machine.run(1)
  const head = f.machine.head.toString()
  f.memory.append(Buffer.from("unselected orphan"), [])
  writeFileSync(join(f.state, "installation-secret.json"), "must not export")
  writeFileSync(join(f.state, "runtime-format.json"), '{"storage":1}')
  mkdirSync(join(f.workspace, "empty"))
  writeFileSync(join(f.workspace, "run.sh"), "#!/bin/sh\necho restored\n", { mode: 0o755 })
  symlinkSync("run.sh", join(f.workspace, "run"))
  symlinkSync("/outside/must-not-be-followed", join(f.workspace, "external"))
  const backup = join(f.root, "backup")
  const receipt = await f.checkpoint.capture(f.state, f.workspace, backup, f.signal)
  assert.equal(receipt.head, head)
  assert.ok(!readFileSync(join(backup, "manifest.json"), "utf8").includes("installation-secret"))
  assert.ok(readdirSync(join(backup, "files")).every(name => !lstatSync(join(backup, "files", name)).isSymbolicLink()))
  rmSync(f.state, { recursive: true }); rmSync(f.workspace, { recursive: true })
  const target = join(f.root, "recovered")
  assert.deepEqual(await f.checkpoint.restore(backup, receipt.manifestHash, target, f.signal), receipt)
  const state = join(target, "state")
  assert.equal(readFileSync(join(state, "runtime-format.json"), "utf8"), '{"storage":1}')
  const recovered = new Machine({ memory: new Memory(new FileStorage(join(state, "blocks"))), heads: new FileHead(state), model: () => new ScriptedModel([]), resultBytes: 100000 })
  await recovered.start()
  assert.equal(recovered.head.toString(), head)
  assert.equal(recovered.status, "terminal")
  assert.equal(readFileSync(join(target, "workspace/run.sh"), "utf8"), "#!/bin/sh\necho restored\n")
  assert.equal(lstatSync(join(target, "workspace/run.sh")).mode & 0o777, 0o755)
  assert.equal(readlinkSync(join(target, "workspace/run")), "run.sh")
  assert.equal(readlinkSync(join(target, "workspace/external")), "/outside/must-not-be-followed")
  await assert.rejects(f.checkpoint.restore(backup, receipt.manifestHash, target, f.signal), /EEXIST/)
  assert.equal(new FileHead(state).read()?.toString(), head)
})

test("checkpoint refuses tampering, traversal, symlink parents, incomplete closure and cancelled copies", async t => {
  const f = (await setup(t))
  writeFileSync(join(f.workspace, "data.txt"), "valuable")
  const backup = join(f.root, "backup")
  const receipt = await f.checkpoint.capture(f.state, f.workspace, backup, f.signal)
  const manifestPath = join(backup, "manifest.json"), encoded = readFileSync(manifestPath)
  const manifest = JSON.parse(encoded.toString())
  const restore = () => f.checkpoint.restore(backup, receipt.manifestHash, join(f.root, "recovery"), f.signal)
  writeFileSync(join(backup, "files/0"), "corrupted")
  await assert.rejects(restore(), /size|checksum/)
  assert.equal(existsSync(join(f.root, "recovery")), false)
  unlinkSync(join(backup, "files/0"))
  symlinkSync(join(f.root, manifest.entries[0].path), join(backup, "files/0"))
  await assert.rejects(restore(), /ELOOP/)
  assert.equal(existsSync(join(f.root, "recovery")), false)
  writeFileSync(manifestPath, "{}")
  await assert.rejects(restore(), /manifest checksum/)
  for (const path of ["../escaped", "/absolute", "workspace/../escaped", "workspace/link/escape"]) {
    const malformed = Buffer.from(JSON.stringify({ ...manifest, entries: [{ path, kind: "file", mode: 0o600, bytes: 0, hash: "0".repeat(64) }] }))
    writeFileSync(manifestPath, malformed)
    const digest = createHash("sha256").update(malformed).digest("hex")
    await assert.rejects(f.checkpoint.restore(backup, digest, join(f.root, "recovery"), f.signal), /entry|path|parent/)
    assert.equal(existsSync(join(f.root, "recovery")), false)
  }
  const linkedParent = Buffer.from(JSON.stringify({ ...manifest, entries: [
    { path: "workspace/link", kind: "link", mode: 0o777, target: "/tmp" },
    { path: "workspace/link/escape", kind: "file", mode: 0o600, bytes: 0, hash: "0".repeat(64) },
  ] }))
  writeFileSync(manifestPath, linkedParent)
  await assert.rejects(f.checkpoint.restore(backup, createHash("sha256").update(linkedParent).digest("hex"), join(f.root, "recovery"), f.signal), /parent/)
  writeFileSync(manifestPath, encoded)
  const empty = Buffer.from(JSON.stringify({ ...manifest, entries: [] }))
  writeFileSync(manifestPath, empty)
  await assert.rejects(f.checkpoint.restore(backup, createHash("sha256").update(empty).digest("hex"), join(f.root, "recovery"), f.signal), /absent block/)
  await assert.rejects(f.checkpoint.capture(f.state, f.workspace, join(f.root, "cancelled"), AbortSignal.abort()), /abort/i)
  assert.equal(existsSync(join(f.root, "cancelled")), false)
  assert.equal(readFileSync(join(f.workspace, "data.txt"), "utf8"), "valuable")
})
