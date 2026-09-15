import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

test("benchmark continuation preserves its first return and faulting phase; exhaustion opens no continuation", () => {
  const directory = mkdtempSync(join(tmpdir(), "berry-runner-witness-"))
  try {
    const runner = readFileSync(new URL("../bench/terminal-bench/src/berry_terminal_bench/task.ts", import.meta.url), "utf8")
    writeFileSync(join(directory, "task.ts"), runner.replace('"../composition/runtime.ts"', '"./runtime.ts"'))
    writeFileSync(join(directory, "instruction.md"), "fixture task")
    // As in the production machine, the head stands only after the asynchronous origin commit that ready awaits.
    writeFileSync(join(directory, "runtime.ts"), `
let head: string | undefined
export class Composition {
  modelName = "fixture"
  ready = Promise.resolve().then(() => { head = "first" })
  world = {
    get head() { if (head === undefined) throw new Error("machine is not started"); return head },
    status: process.env.TEST_STATUS,
    resume: async () => ({steps: 2}),
    input: async () => { head = "second"; this.world.status = "ready"; throw new Error("continuation failed") },
    compile: () => ({messages: []}),
  }
  shutdown = async () => {}
}
`)
    const run = (status: string) => {
      const output = execFileSync(process.execPath, [join(directory, "task.ts"), "--file", join(directory, "instruction.md")], { env: { PATH: process.env["PATH"], BERRY_DEADLINE_S: "600", TEST_STATUS: status }, encoding: "utf8", timeout: 5000 })
      return JSON.parse(output.trim().split("\n").at(-1)!).berry
    }
    const failed = run("terminal")
    assert.equal(failed.outcome, "fault")
    assert.equal(failed.origin, "first")
    assert.deepEqual({ head: failed.firstReturn.head, status: failed.firstReturn.status, steps: failed.firstReturn.steps }, { head: "first", status: "terminal", steps: 2 })
    assert.equal(failed.secondLook.head, "second")
    assert.equal(failed.secondLook.status, "ready")
    assert.ok(failed.secondLook.elapsedMs >= 0 && failed.secondLook.remainingMs > 90_000)
    assert.equal(failed.contextBytes, undefined, "no fabricated configuration default")
    const exhausted = run("ready")
    assert.equal(exhausted.outcome, "exhausted")
    assert.equal(exhausted.secondLook, undefined)
    assert.equal(exhausted.head, "first")
  } finally { rmSync(directory, { recursive: true, force: true }) }
})
