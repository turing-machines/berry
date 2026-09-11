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
  for (const directory of ["memory", "compiler", "processor", "adapters", "world", "server", "indexer", "composition", "infra", "scripts", "clients/app/src", "utils", "seed/browser", "seed/mcp"]) {
    mkdirSync(join(fixture, directory), { recursive: true })
    for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
      if (entry.isFile() && /\.(ts|tsx|cjs)$/.test(entry.name)) copy(`${directory}/${entry.name}`)
    }
  }
  copy("machine.ts")
  copy("model.ts")
  copy("public.ts")
  copy("clients/desktop/main.cjs")
  copy("clients/desktop/browser-host.cjs")
  const check = () => spawnSync(process.execPath, [join(fixture, "scripts/arch-check.ts")], { encoding: "utf8", timeout: 10_000 })
  const baseline = check()
  assert.equal(baseline.status, 0, baseline.stderr)

  const cases = [
    { file: "public.ts", code: 'import "./cloud/src/machines/host.ts"', forbidden: "./cloud/src/machines/host.ts" },
    { file: "adapters/docker-sandbox.ts", code: 'import "../cloud/src/machines/placements.ts"', forbidden: "../cloud/src/machines/placements.ts" },
    { file: "seed/mcp/client.ts", code: 'import { Machine } from "../../machine.ts"', forbidden: "../../machine.ts" },
    { file: "model.ts", code: 'import type { Memory } from "./memory/memory.ts"', forbidden: "./memory/memory.ts" },
    { file: "model.ts", code: 'import "node:fs"', forbidden: "node:fs" },
    { file: "processor/compile.ts", code: 'import { ModelCatalog } from "../adapters/model-catalog.ts"', forbidden: "../adapters/model-catalog.ts" },
    { file: "adapters/responses-model.ts", code: 'await import("../processor/processor.ts")', forbidden: "../processor/processor.ts" },
    { file: "adapters/responses-model.ts", code: 'import { ModelCatalog } from "./model-catalog.ts"', forbidden: "./model-catalog.ts" },
    { file: "adapters/model-catalog.ts", code: 'import { Machine } from "../machine.ts"', forbidden: "../machine.ts" },
    { file: "composition/governor.ts", code: 'import { ModelFactory } from "../adapters/model-factory.ts"', forbidden: "../adapters/model-factory.ts" },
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
})
