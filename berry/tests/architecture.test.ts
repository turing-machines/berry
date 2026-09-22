import assert from "node:assert/strict"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import test from "node:test"

test("architecture rejects model, adapter and governor responsibility leaks", async t => {
  const root = fileURLToPath(new URL("..", import.meta.url))
  const fixture = mkdtempSync(join(tmpdir(), "berry-architecture-"))
  t.after(() => rmSync(fixture, { recursive: true, force: true }))
  const copy = (file: string): void => {
    mkdirSync(dirname(join(fixture, file)), { recursive: true })
    copyFileSync(join(root, file), join(fixture, file))
  }
  // Copy only the source inspected by the checker; runtime state and credentials
  // never enter the fixture. Mutations exercise the real checker in isolation.
  const copyDirectory = (directory: string): void => {
    mkdirSync(join(fixture, directory), { recursive: true })
    for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
      if (entry.isDirectory()) copyDirectory(`${directory}/${entry.name}`)
      if (entry.isFile() && /\.(ts|tsx|cjs)$/.test(entry.name)) copy(`${directory}/${entry.name}`)
    }
  }
  for (const directory of ["llmjson", "memory", "compiler", "processor", "adapters", "world", "server", "indexer", "composition", "infra", "scripts", "clients/app/src", "utils", "seed/browser", "seed/mcp", "seed/terminal"]) copyDirectory(directory)
  copy("machine.ts")
  copy("model.ts")
  copy("public.ts")
  copy("clients/desktop/main.cjs")
  copy("clients/desktop/browser-host.cjs")
  const check = () => spawnSync(process.execPath, [join(fixture, "scripts/arch-check.ts")], { encoding: "utf8", timeout: 10_000 })
  const baseline = check()
  assert.equal(baseline.status, 0, baseline.stderr)

  const cases = [
    { file: "llmjson/fold.ts", code: 'import "../utils/schema.ts"', forbidden: "../utils/schema.ts" },
    { file: "llmjson/fold.ts", code: 'import "../model.ts"', forbidden: "../model.ts" },
    { file: "llmjson/fold.ts", code: 'import "node:fs"', forbidden: "node:fs" },
    { file: "public.ts", code: 'import "./cloud/src/machines/host.ts"', forbidden: "./cloud/src/machines/host.ts" },
    { file: "adapters/computer/docker/docker-sandbox.ts", code: 'import "../cloud/src/machines/placements.ts"', forbidden: "../cloud/src/machines/placements.ts" },
    { file: "seed/mcp/client.ts", code: 'import { Machine } from "../../machine.ts"', forbidden: "../../machine.ts" },
    { file: "seed/terminal/main.ts", code: 'import { Machine } from "../../machine.ts"', forbidden: "../../machine.ts" },
    { file: "model.ts", code: 'import type { Memory } from "./memory/memory.ts"', forbidden: "./memory/memory.ts" },
    { file: "model.ts", code: 'import "node:fs"', forbidden: "node:fs" },
    { file: "processor/compile.ts", code: 'import { ModelCatalog } from "../adapters/models/model-catalog.ts"', forbidden: "../adapters/models/model-catalog.ts" },
    { file: "adapters/models/responses/responses-model.ts", code: 'await import("../../../processor/processor.ts")', forbidden: "../../../processor/processor.ts" },
    { file: "adapters/models/responses/responses-model.ts", code: 'import { ModelCatalog } from "../model-catalog.ts"', forbidden: "../model-catalog.ts" },
    { file: "adapters/models/responses/responses-codec.ts", code: 'import { MiniMaxResponsesDialect } from "../minimax/minimax-responses.ts"', forbidden: "../minimax/minimax-responses.ts" },
    { file: "adapters/models/minimax/minimax-responses.ts", code: 'import "../../../machine.ts"', forbidden: "../../../machine.ts" },
    { file: "adapters/models/model-catalog.ts", code: 'import { Machine } from "../machine.ts"', forbidden: "../machine.ts" },
    { file: "composition/governor.ts", code: 'import { ModelFactory } from "../adapters/models/model-factory.ts"', forbidden: "../adapters/models/model-factory.ts" },
    { file: "composition/services.ts", code: 'import { ModelScheduler } from "../adapters/models/model-scheduler.ts"', forbidden: "../adapters/models/model-scheduler.ts" },
    { file: "composition/runtime.ts", code: "const floor = entry.reasoningFloor", forbidden: undefined },
  ] as const
  for (const scenario of cases) await t.test(`${scenario.file}: ${scenario.forbidden ?? "provider effort lowering"}`, () => {
    const path = join(fixture, scenario.file)
    const original = readFileSync(path, "utf8")
    try {
      writeFileSync(path, `${original}\n${scenario.code}\n`)
      const result = check()
      assert.equal(result.status, 1, result.stderr)
      assert.ok(result.stderr.includes(scenario.forbidden === undefined
        ? "composition/runtime.ts lowers model effort to endpoint capabilities"
        : `${scenario.file} imports forbidden ${scenario.forbidden}`), result.stderr)
    } finally {
      writeFileSync(path, original)
    }
  })
  // A program that sends work out holds no hands for it (phone tape 2026-09-19T22:54–23:11Z: the chat listed the
  // work skills beside "work is a task's", and did the work itself on the root line). The seed's programs enter the
  // fixture here; the real seed passes, and each road back to the hands is refused by name.
  const seedFiles = (directory: string): readonly string[] => readdirSync(join(root, directory), { withFileTypes: true })
    .flatMap(entry => entry.isDirectory() ? seedFiles(`${directory}/${entry.name}`) : entry.name.endsWith(".md") ? [`${directory}/${entry.name}`] : [])
  for (const file of seedFiles("seed")) copy(file)
  const seeded = check()
  assert.equal(seeded.status, 0, seeded.stderr)
  const delegating = [
    { file: "seed/chat.md", edit: (text: string) => `${text}\n[[computer-work]]\n`, reached: "chat sends work out and reaches computer-work, which offers exec" },
    { file: "seed/screen-work.md", edit: (text: string) => `${text}\n[[computer-work]]\n`, reached: "chat sends work out and reaches computer-work" },
    { file: "seed/chat.md", edit: (text: string) => text.replace("\n  - task\n", "\n  - task\n  - language\n"), reached: "chat sends work out and reaches language, which offers build" },
    { file: "seed/voice/voice.md", edit: (text: string) => `${text}\n{{browser/browser-work}}\n`, reached: "voice sends work out and reaches browser-work, which offers browser" },
  ] as const
  for (const scenario of delegating) await t.test(`${scenario.file}: ${scenario.reached}`, () => {
    const path = join(fixture, scenario.file)
    const original = readFileSync(path, "utf8")
    try {
      writeFileSync(path, scenario.edit(original))
      const result = check()
      assert.equal(result.status, 1, result.stderr)
      assert.ok(result.stderr.includes(scenario.reached), result.stderr)
    } finally {
      writeFileSync(path, original)
    }
  })
  const unowned = "adapters/unowned/nested/escape.ts"
  mkdirSync(dirname(join(fixture, unowned)), { recursive: true })
  writeFileSync(join(fixture, unowned), "export const escape = true\n")
  const result = check()
  assert.equal(result.status, 1)
  assert.match(result.stderr, /adapters\/unowned\/nested\/escape.ts has no adapter import law/)
})
