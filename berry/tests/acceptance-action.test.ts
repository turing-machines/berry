import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import test from "node:test"
import { actionCases, actionOracle } from "../scripts/acceptance-action-eval.ts"

test("action acceptance oracles distinguish passing demonstrations from repaired public behavior", () => {
  const directory = mkdtempSync(join(tmpdir(), "berry-action-oracles-"))
  try {
    for (const fixture of actionCases) {
      const workspace = join(directory, fixture.name)
      for (const [path, bytes] of Object.entries(fixture.files)) { mkdirSync(dirname(join(workspace, path)), { recursive: true }); writeFileSync(join(workspace, path), bytes) }
      assert.match(execFileSync("python3", ["-B", "check.py"], { cwd: workspace, encoding: "utf8" }), /PASS/)
      assert.equal(actionOracle(workspace, fixture.oracle), false, `${fixture.name}: a green demonstration is insufficient`)
      for (const [path, bytes] of Object.entries(fixture.repair)) writeFileSync(join(workspace, path), bytes)
      assert.equal(actionOracle(workspace, fixture.oracle), true, `${fixture.name}: the public requirement is now met`)
    }
  } finally { rmSync(directory, { recursive: true, force: true }) }
})
