import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { FileRoot } from "../adapters/file-storage.ts"
import { Environment } from "../infra/env.ts"
import { LogConfig, Logger } from "../infra/log.ts"
import type { LogSink } from "../infra/log.ts"
import { ModelCatalog } from "../model/catalog.ts"

class Lines implements LogSink {
  readonly values: string[] = []
  write(line: string): void { this.values.push(line) }
}

test("FileRoot persists one nominal installation identity outside memory", (t) => {
  const firstDirectory = mkdtempSync(join(tmpdir(), "berry-identity-"))
  const secondDirectory = mkdtempSync(join(tmpdir(), "berry-identity-"))
  t.after(() => {
    rmSync(firstDirectory, { recursive: true })
    rmSync(secondDirectory, { recursive: true })
  })

  const first = new FileRoot(firstDirectory, () => "installation-one")
  const reopened = new FileRoot(firstDirectory, () => "must-not-replace")
  const second = new FileRoot(secondDirectory, () => "installation-two")

  assert.equal(first.identity, "installation-one")
  assert.equal(reopened.identity, first.identity)
  assert.notEqual(second.identity, first.identity)
  assert.equal(first.read(), undefined)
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
`)
  const entry = catalog.models.get("small")
  assert.equal(entry?.provider.baseUrl, "http://localhost:9000/v1")
  assert.deepEqual(entry?.reads, ["text"])
  assert.throws(() => ModelCatalog.fromText("providers: {}\nmodels:\n  x:\n    provider: absent\n    wire: x\n"), /unknown provider/)
})
