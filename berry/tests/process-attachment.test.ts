import assert from "node:assert/strict"
import test from "node:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { HostComputer } from "../adapters/computer/host-computer.ts"
import { ProcessAttachment } from "../world/process-attachment.ts"
import { livenessWords } from "../processor/liveness.ts"
import { meterRepeats } from "../world/receipt.ts"

const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes)
const said = (events: readonly { kind: string; bytes?: Uint8Array }[]): string => events.filter((event) => event.kind === "stdout").map((event) => text(event.bytes!)).join("")

test("an attachment waits for the next pause in output by default and for the exit when asked; its cursor counts what it delivered", { timeout: 15000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "berry-attachment-"))
  const computer = new HostComputer({ root, environment: { PATH: process.env["PATH"] }, isolated: false, terminationGraceMs: 200 })
  try {
    const paused = new ProcessAttachment(await computer.spawn({ request: "paused", command: "echo one; sleep 1.2; echo two" }, new AbortController().signal), 1_000_000)
    const first = await paused.observe(5_000)
    assert.equal(first.state, "running")
    assert.equal(said(first.events), "one\n", "the default wait returns at the first pause in output")
    assert.deepEqual(first.delivered, { stdout: 4, stderr: 0 })
    const rest = await paused.observe(5_000, undefined, "exit")
    assert.equal(rest.state, "exited", "until exit waits through pauses to the end")
    assert.equal(said(rest.events), "two\n")
    assert.deepEqual(rest.delivered, { stdout: 8, stderr: 0 }, "the cursor is the total delivered so far")
    const whole = new ProcessAttachment(await computer.spawn({ request: "whole", command: "echo a; sleep 0.8; echo b" }, new AbortController().signal), 1_000_000)
    const all = await whole.observe(5_000, undefined, "exit")
    assert.equal(all.state, "exited")
    assert.equal(said(all.events), "a\nb\n", "one wait until exit delivers everything at once")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("liveness rides the observation: the CPU time since the previous look and the youngest process as the kernel names it, no verdict", { timeout: 15000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "berry-attachment-"))
  const computer = new HostComputer({ root, environment: { PATH: process.env["PATH"] }, isolated: false, terminationGraceMs: 200 })
  const attachments: ProcessAttachment[] = []
  try {
    const spinning = new ProcessAttachment(await computer.spawn({ request: "spinning", command: "while :; do :; done" }, new AbortController().signal), 1_000_000)
    attachments.push(spinning)
    const first = await spinning.observe(400)
    assert.equal(first.state, "running")
    assert.ok(first.liveness !== undefined, "a live process the computer can see carries its liveness")
    assert.equal(first.liveness.since, "launch", "the first look counts from the launch")
    assert.ok(first.liveness.cpuMs > 100, `a spinning shell used CPU time: ${first.liveness.cpuMs} ms`)
    assert.equal(first.liveness.youngest?.command, "bash")
    const second = await spinning.observe(300)
    assert.equal(second.liveness?.since, "look", "a later look counts from the previous one")
    assert.ok(second.liveness !== undefined && second.liveness.cpuMs > 100 && second.liveness.cpuMs < first.liveness.cpuMs + 400, "the cursor moved: the time since the last look, not the total")
    const waiting = new ProcessAttachment(await computer.spawn({ request: "waiting", command: "cat" }, new AbortController().signal), 1_000_000)
    attachments.push(waiting)
    const look = await waiting.observe(300)
    assert.equal(look.liveness?.youngest?.command, "cat")
    assert.equal(look.liveness?.youngest?.state, "S", "a process reading stdin sleeps")
    assert.match(look.liveness?.youngest?.stdin ?? "", /^a (socket|pipe)$/, "its stdin is the channel the machine holds, spoken as what it is")
    assert.equal(look.liveness?.writtenBytes, 0, "a cat that reads stdin writes nothing to files")
    assert.match(livenessWords(look.liveness!), /^(no CPU time|\d+ ms of CPU time) in the \d+ ms since the launch, nothing written to files; the youngest process, cat, is sleeping( in \w+)?, its stdin a (socket|pipe)$/)
    const writing = new ProcessAttachment(await computer.spawn({ request: "writing", command: `dd if=/dev/zero of=${root}/out.bin bs=1M count=8 status=none && sleep 5` }, new AbortController().signal), 1_000_000)
    attachments.push(writing)
    const wrote = await writing.observe(600)
    assert.ok(wrote.liveness !== undefined && wrote.liveness.writtenBytes >= 8 * 1024 * 1024, `a line that writes a file shows its bytes: ${wrote.liveness?.writtenBytes}`)
    assert.match(livenessWords(wrote.liveness!), /\d+\.\d MB written to files \([^)]+\/s\)/, "the words carry the bytes and the rate")
    const exited = await waiting.stop()
    assert.equal(exited.liveness, undefined, "an exited process has no liveness")
  } finally {
    // Tests never hang: every process the test launched is ended before the runner is left with its handles.
    await Promise.all(attachments.map((attachment) => attachment.stop()))
    rmSync(root, { recursive: true, force: true })
  }
})

test("the meter: a line repeated three times or more in a row is written once and counted", () => {
  assert.equal(meterRepeats("tick\ntick\ntick\ntick\ndone\n"), "tick\n[the same line 3 more times]\ndone\n")
  assert.equal(meterRepeats("a\na\nb\n"), "a\na\nb\n", "two in a row are written as they came")
  assert.equal(meterRepeats("\n\n\n\nx"), "\n\n\n\nx", "a blank run stays")
})
