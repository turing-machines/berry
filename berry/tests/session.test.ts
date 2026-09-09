import assert from "node:assert/strict"
import test from "node:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { HostComputer } from "../adapters/host-computer.ts"
import { Session } from "../world/session.ts"
import { meterRepeats } from "../world/receipt.ts"

const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes)
const said = (events: readonly { kind: string; bytes?: Uint8Array }[]): string => events.filter((event) => event.kind === "stdout").map((event) => text(event.bytes!)).join("")

test("a session waits for the next pause in output by default and for the exit when asked; its cursor counts what it delivered", { timeout: 15000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "berry-session-"))
  const computer = new HostComputer({ root, environment: { PATH: process.env["PATH"] }, isolated: false, terminationGraceMs: 200 })
  try {
    const paused = new Session(await computer.spawn({ request: "paused", command: "echo one; sleep 1.2; echo two" }, new AbortController().signal), 1_000_000)
    const first = await paused.observe(5_000)
    assert.equal(first.state, "running")
    assert.equal(said(first.events), "one\n", "the default wait returns at the first pause in output")
    assert.deepEqual(first.delivered, { stdout: 4, stderr: 0 })
    const rest = await paused.observe(5_000, undefined, "exit")
    assert.equal(rest.state, "exited", "until exit waits through pauses to the end")
    assert.equal(said(rest.events), "two\n")
    assert.deepEqual(rest.delivered, { stdout: 8, stderr: 0 }, "the cursor is the total delivered so far")
    const whole = new Session(await computer.spawn({ request: "whole", command: "echo a; sleep 0.8; echo b" }, new AbortController().signal), 1_000_000)
    const all = await whole.observe(5_000, undefined, "exit")
    assert.equal(all.state, "exited")
    assert.equal(said(all.events), "a\nb\n", "one wait until exit delivers everything at once")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("the meter: a line repeated three times or more in a row is written once and counted", () => {
  assert.equal(meterRepeats("tick\ntick\ntick\ntick\ndone\n"), "tick\n[the same line 3 more times]\ndone\n")
  assert.equal(meterRepeats("a\na\nb\n"), "a\na\nb\n", "two in a row are written as they came")
  assert.equal(meterRepeats("\n\n\n\nx"), "\n\n\n\nx", "a blank run stays")
})
