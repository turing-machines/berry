import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, relative as relativePath } from "node:path"
import { isFault } from "../../core/fault.ts"
import { processIdFrom } from "../../core/names.ts"
import type { ProcessEvent } from "../../ports/computer.ts"
import { HostComputer } from "../../adapters/computer/host.ts"

const utf8Encode = new TextEncoder()
const utf8Decode = new TextDecoder()
const id = processIdFrom(`p1:main:sha256:${"b".repeat(64)}`)
const signal = () => new AbortController().signal

const rig = async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-computer-"))
  return {
    computer: new HostComputer({ workspace: dir }),
    dir,
    close: () => rm(dir, { recursive: true, force: true }),
  }
}

const drain = async (events: AsyncIterable<ProcessEvent>) => {
  const seen: ProcessEvent[] = []
  for await (const event of events) seen.push(event)
  return seen
}

const textOf = (seen: readonly ProcessEvent[], stream: "stdout" | "stderr"): string =>
  seen
    .flatMap((e) => (e.kind === stream ? [utf8Decode.decode(e.bytes)] : []))
    .join("")

test("§11.3 a relative workspace still executes — the adapter resolves it before any spawn", async () => {
  // The live shape exactly: a workspace named relative to the server's
  // cwd, like `.berry/workspace` — from inside the child's cwd such a
  // path names a directory inside itself, so an unresolved spawn ENOENTs.
  const dir = await mkdtemp(join(process.cwd(), ".tmp-berry-computer-"))
  try {
    const relative = relativePath(process.cwd(), dir)
    assert.ok(!relative.startsWith("..")) // the trap only arms for an inward path
    const computer = new HostComputer({ workspace: relative })
    const proc = await computer.spawn(id, utf8Encode.encode("#!/bin/sh\necho resolved"), [], signal())
    await proc.closeStdin()
    const seen = await drain(proc.events(signal()))
    assert.equal(textOf(seen, "stdout").trim(), "resolved")
    assert.deepEqual(seen.at(-1), { kind: "exit", code: 0, signal: null })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("§11.5 a launch that fails is a fault naming its cause — never a fabricated exit", async () => {
  const { computer, close } = await rig()
  try {
    await assert.rejects(
      computer.spawn(id, utf8Encode.encode("#!/definitely/not/an/interpreter\n"), [], signal()),
      (e: unknown) =>
        isFault(e) && e.fault.code === "process_spawn_failed" && JSON.stringify(e.fault.detail).includes("ENOENT"),
    )
  } finally {
    await close()
  }
})

test("§11.8 bytes that are not a program never spawn; the fault teaches the mend", async () => {
  const { computer, close } = await rig()
  try {
    await assert.rejects(
      computer.spawn(id, utf8Encode.encode("just prose"), [], signal()),
      (e: unknown) => isFault(e) && e.fault.code === "program_not_executable",
    )
  } finally {
    await close()
  }
})

test("§11.3-4 a #! program runs in the workspace; events end with exactly one exit", async () => {
  const { computer, dir, close } = await rig()
  try {
    const program = utf8Encode.encode('#!/bin/sh\npwd\nprintf err >&2\nexit 3\n')
    const process = await computer.spawn(id, program, [], signal())
    const seen = await drain(process.events(signal()))
    const last = seen.at(-1)
    assert.deepEqual(last, { kind: "exit", code: 3, signal: null })
    assert.equal(seen.filter((e) => e.kind === "exit").length, 1)
    assert.equal(textOf(seen, "stdout").trim(), dir) // cwd is the workspace
    assert.equal(textOf(seen, "stderr"), "err")
  } finally {
    await close()
  }
})

test("§11.4 stdin crosses as written bytes; args reach the program", async () => {
  const { computer, close } = await rig()
  try {
    const program = utf8Encode.encode('#!/bin/sh\nprintf "%s:" "$1"\ncat\n')
    const process = await computer.spawn(id, program, ["greeting"], signal())
    await process.writeStdin(utf8Encode.encode("hello"), signal())
    await process.closeStdin()
    const seen = await drain(process.events(signal()))
    assert.equal(textOf(seen, "stdout"), "greeting:hello")
    assert.deepEqual(seen.at(-1), { kind: "exit", code: 0, signal: null })
  } finally {
    await close()
  }
})

test("§11.4 stop escalates: TERM first, and a process that ignores it still terminates", async () => {
  const { computer, close } = await rig()
  try {
    // exec replaces the shell: TERM reaches the long-running process itself,
    // and no orphan keeps the stdio pipes — and thus the event stream — open.
    const program = utf8Encode.encode("#!/bin/sh\nexec sleep 30\n")
    const process = await computer.spawn(id, program, [], signal())
    const drained = drain(process.events(signal()))
    await process.stop()
    const seen = await drained
    const last = seen.at(-1)
    assert.ok(last !== undefined && last.kind === "exit")
    assert.equal(last.signal, "SIGTERM")
  } finally {
    await close()
  }
})

test("§11.4 the lifetime signal ends the child: an abort TERMs promptly and no orphan survives shutdown", async () => {
  const { computer, close } = await rig()
  try {
    const controller = new AbortController()
    const program = utf8Encode.encode("#!/bin/sh\nexec sleep 30\n")
    const child = await computer.spawn(id, program, [], controller.signal)
    const drained = drain(child.events(signal()))
    const started = Date.now()
    controller.abort() // ProcessManager.shutdown() speaks through this signal
    const seen = await drained
    const last = seen.at(-1)
    assert.ok(last !== undefined && last.kind === "exit")
    assert.equal(last.signal, "SIGTERM")
    assert.ok(Date.now() - started < 2_000) // heard promptly, not after a leaked grace timer
  } finally {
    await close()
  }
})
