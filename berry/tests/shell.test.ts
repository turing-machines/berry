import { test } from "node:test"
import assert from "node:assert/strict"
import type { Hash } from "../tape/hash.ts"
import { MemoryBlobStore } from "../adapters/memory-storage.ts"
import { shellRun } from "../adapters/shell.ts"

/**
 * The shell device: one command, its output back as a result — the fact
 * (exit, cwd, ms) beside the words; a non-zero exit is a fact, not a
 * fault; a long output rides the leaf store as a descriptor with its
 * head beside; a budget cuts the whole process group; only a command
 * that cannot start faults.
 */
const rig = (inlineLimit = 10_000) => {
  const bytes = new MemoryBlobStore()
  const handler = shellRun({ bytes, inlineLimit, cwd: "/tmp", defaultTimeoutMs: 5_000 })
  const call = (args: Record<string, unknown>, signal?: AbortSignal) =>
    Promise.resolve(handler({ read: () => undefined, registers: { head: "" as Hash, base: "" as Hash, tag: "" as Hash, frame: undefined, env: undefined }, addresses: new Map(), args, call: "sha256:0" as Hash, ...(signal === undefined ? {} : { signal }) }))
  return { bytes, call }
}

test("a command's output and exit status come back as a result — stdout and stderr in order, a non-zero exit a fact beside them; the working directory is the device's", async () => {
  const { call } = rig()
  const out = await call({ command: "echo one; echo two 1>&2; echo three; pwd; exit 3" })
  const fact = out.content[0]
  assert.ok(fact?.kind === "json" && (fact.value as { exit: number }).exit === 3 && (fact.value as { cwd: string }).cwd === "/tmp")
  const text = out.content[1]
  assert.ok(text?.kind === "text" && text.text === "one\ntwo\nthree\n/tmp\n")
  assert.equal(out.appends, undefined)
})

test("a long output stands on the tape as a descriptor, its first characters beside as `head`; a budget cuts the command and says so; a missing command faults; an unstartable shell faults", async () => {
  const { call, bytes } = rig(100)
  const long = await call({ command: "seq 1 2000" })
  const fact = long.content[0]
  assert.ok(fact?.kind === "json" && typeof (fact.value as { head: string }).head === "string" && (fact.value as { head: string }).head.startsWith("1\n2\n3"))
  const named = long.content[1]
  assert.ok(named?.kind === "block" && long.appends?.length === 1)
  const descriptor = long.appends![0]!
  assert.ok(descriptor.body.kind === "bytes" && descriptor.body.size > 100 && descriptor.body.chunks.every((chunk) => bytes.has(chunk.leaf)))
  const slow = await call({ command: "sleep 30; echo never", timeout: 1 })
  const cut = slow.content[0]
  assert.ok(cut?.kind === "json" && (cut.value as { timeout: boolean }).timeout === true && (cut.value as { exit: number | null }).exit === null)
  const missing = await call({})
  assert.ok(missing.content[0]?.kind === "json" && (missing.content[0].value as { fault: string }).fault === "command_missing")
  const nowhere = await call({ command: "echo x", cwd: "/no/such/dir/anywhere" })
  assert.ok(nowhere.content[0]?.kind === "json" && (nowhere.content[0].value as { fault: string }).fault === "shell_failed")
})
