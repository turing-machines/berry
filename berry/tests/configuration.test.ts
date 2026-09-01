import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { FileEpochs, FileStorage } from "../adapters/file-storage.ts"
import { Environment } from "../infra/env.ts"
import { LogConfig, Logger } from "../infra/log.ts"
import type { LogSink } from "../infra/log.ts"
import { ModelCatalog } from "../model/catalog.ts"
import { BlockDraft } from "../memory/block.ts"
import { Memory } from "../memory/memory.ts"

class Lines implements LogSink {
  readonly values: string[] = []
  write(line: string): void { this.values.push(line) }
}

test("FileEpochs persists one nominal installation identity outside memory", (t) => {
  const firstDirectory = mkdtempSync(join(tmpdir(), "berry-identity-"))
  const secondDirectory = mkdtempSync(join(tmpdir(), "berry-identity-"))
  t.after(() => {
    rmSync(firstDirectory, { recursive: true })
    rmSync(secondDirectory, { recursive: true })
  })

  const first = new FileEpochs(firstDirectory, () => "installation-one", () => "epoch-one")
  const reopened = new FileEpochs(firstDirectory, () => "must-not-replace", () => "must-not-mint")
  const second = new FileEpochs(secondDirectory, () => "installation-two", () => "epoch-two")

  assert.equal(first.identity, "installation-one")
  assert.equal(reopened.identity, first.identity)
  assert.notEqual(second.identity, first.identity)
  assert.equal(first.read(), undefined)
})

test("FileEpochs switches Memory and head together only after a staged head stands", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "berry-epochs-"))
  t.after(() => rmSync(directory, { recursive: true }))
  const names = ["epoch-one", "epoch-two"]
  const epochs = new FileEpochs(directory, () => "installation", () => names.shift() ?? "epoch-extra")
  const memory = new Memory(epochs)
  const old = memory.append(BlockDraft.data([{ kind: "text", text: "old" }]))
  epochs.write(old)

  assert.equal(epochs.active, "epoch-one")
  assert.equal(memory.contains(old), true)
  const stage = epochs.stage()
  const fresh = stage.memory.append(BlockDraft.data([{ kind: "text", text: "fresh" }]))
  stage.head.write(fresh)
  assert.equal(memory.contains(old), true)
  assert.equal(memory.contains(fresh), false)

  stage.activate()

  assert.equal(epochs.active, "epoch-two")
  assert.equal(epochs.read()?.equals(fresh), true)
  assert.equal(memory.contains(fresh), true)
  assert.equal(memory.contains(old), false)
  assert.equal(existsSync(join(directory, "epochs", "epoch-one", "memory", old.digest)), true)
  assert.equal(readFileSync(join(directory, "epoch"), "utf8"), "epoch-two\n")

  const reopened = new FileEpochs(directory, () => "must-not-replace", () => "must-not-mint")
  assert.equal(reopened.identity, "installation")
  assert.equal(reopened.active, "epoch-two")
  assert.equal(reopened.read()?.equals(fresh), true)
})

test("FileEpochs keeps the old epoch authoritative when a stage is incomplete", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "berry-epochs-failed-"))
  t.after(() => rmSync(directory, { recursive: true }))
  const names = ["epoch-one", "epoch-two"]
  const epochs = new FileEpochs(directory, () => "installation", () => names.shift() ?? "epoch-extra")
  const memory = new Memory(epochs)
  const old = memory.append(BlockDraft.data([{ kind: "text", text: "old" }]))
  epochs.write(old)
  const stage = epochs.stage()
  stage.memory.append(BlockDraft.data([{ kind: "text", text: "unselected" }]))

  assert.throws(() => stage.activate(), /no selected head/)
  assert.equal(epochs.active, "epoch-one")
  assert.equal(epochs.read()?.equals(old), true)
  assert.equal(memory.contains(old), true)
})

test("FileEpochs admits a pre-epoch installation as one complete legacy epoch", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "berry-epochs-legacy-"))
  t.after(() => rmSync(directory, { recursive: true }))
  const legacyMemory = new Memory(new FileStorage(join(directory, "memory")))
  const old = legacyMemory.append(BlockDraft.data([{ kind: "text", text: "legacy" }]))
  writeFileSync(join(directory, "identity"), "legacy-installation\n")
  writeFileSync(join(directory, "head"), `${old.value}\n`)

  const epochs = new FileEpochs(directory, () => "must-not-replace", () => "epoch-fresh")
  const memory = new Memory(epochs)

  assert.equal(epochs.identity, "legacy-installation")
  assert.equal(epochs.active, "legacy")
  assert.equal(epochs.read()?.equals(old), true)
  assert.equal(memory.contains(old), true)
  assert.equal(readFileSync(join(directory, "epoch"), "utf8"), "legacy\n")
})

test("Environment admits a file without overriding explicit authority", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "berry-env-"))
  t.after(() => rmSync(directory, { recursive: true }))
  const path = join(directory, ".env")
  writeFileSync(path, "A=file\nB=second\n")
  const environment = new Environment({ A: "explicit" })
  environment.load(path)
  assert.deepEqual(environment.snapshot(), { A: "explicit", B: "second" })
})

test("Logger applies one channel threshold", () => {
  const lines = new Lines()
  const logger = new Logger("model", new LogConfig("fault,model=info"), lines)
  logger.trace("hidden")
  logger.info("shown", { value: 1 })
  assert.equal(lines.values.length, 1)
  assert.match(lines.values[0] ?? "", /info model shown/)
})

test("Logger channels share one sink and retain per-boundary thresholds", () => {
  const lines = new Lines()
  const root = new Logger("berry", new LogConfig("fault,world=info,machine=trace"), lines)

  root.info("hidden")
  root.channel("world").info("queued", { run: 3 })
  root.channel("machine").trace("cycle", { step: 2 })

  assert.equal(lines.values.length, 2)
  assert.match(lines.values[0] ?? "", /info world queued .*"run":3/)
  assert.match(lines.values[1] ?? "", /trace machine cycle .*"step":2/)
})

test("Logger cannot alter a transition when its data or sink refuses", () => {
  const refusing = new Logger("machine", new LogConfig("trace"), { write: () => { throw new Error("disk refused") } })
  assert.doesNotThrow(() => refusing.info("transition", { head: "standing" }))

  const cyclic: { self?: unknown } = {}
  cyclic.self = cyclic
  assert.doesNotThrow(() => new Logger("machine", new LogConfig("trace"), new Lines()).info("transition", cyclic))
})

test("ModelCatalog turns provider differences into immutable data", () => {
  const catalog = ModelCatalog.fromText(`
providers:
  local:
    protocol: openai
    auth_env: LOCAL_KEY
    base_url: http://localhost:9000/v1/
models:
  small:
    provider: local
    wire: small-1
    context_window: 8192
    max_output: 1024
    reasoning_effort: high
`)
  const entry = catalog.entry("small")
  assert.equal(entry?.provider.baseUrl, "http://localhost:9000/v1")
  assert.equal(entry.contextWindow, 8192)
  assert.equal(entry.maxOutput, 1024)
  assert.equal(entry.reasoningEffort, "high")
  assert.deepEqual(entry?.inputModalities, ["text"])
  assert.throws(() => ModelCatalog.fromText("providers: {}\nmodels:\n  x:\n    provider: absent\n    wire: x\n"), /unknown provider/)
  assert.throws(() => ModelCatalog.fromText("providers:\n  p:\n    protocol: openai\n    auth_env: KEY\nmodels:\n  x:\n    provider: p\n    wire: x\n    max_output: 1\n"), /context_window.*positive integer/)
  assert.throws(() => ModelCatalog.fromText("providers:\n  p:\n    protocol: openai\n    auth_env: KEY\nmodels:\n  x:\n    provider: p\n    wire: x\n    context_window: 100\n    max_output: 100\n"), /max_output.*smaller than context_window/)
  assert.throws(() => ModelCatalog.fromText("providers:\n  p:\n    protocol: openai\n    auth_env: KEY\nmodels:\n  x:\n    provider: p\n    wire: x\n    context_window: 100\n    max_output: 10\n    reasoning_effort: enormous\n"), /reasoning_effort.*expected/)
})
