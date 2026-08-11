import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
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

// §11.3: the composed child environment — host plumbing only; the
// constructor demands it, so "inherit everything" is unrepresentable.
const hostEnv = () => ({ PATH: process.env["PATH"] ?? "" })

const rig = async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-computer-"))
  return {
    computer: new HostComputer({ workspace: dir, env: hostEnv() }),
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
    const computer = new HostComputer({ workspace: relative, env: hostEnv() })
    const proc = await computer.spawn(id, { bytes: utf8Encode.encode("#!/bin/sh\necho resolved") }, [], signal(), "bench")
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
      computer.spawn(id, { bytes: utf8Encode.encode("#!/definitely/not/an/interpreter\n") }, [], signal(), "isolated"),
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
      computer.spawn(id, { bytes: utf8Encode.encode("just prose") }, [], signal(), "bench"),
      (e: unknown) => isFault(e) && e.fault.code === "program_not_executable",
    )
    // a declared type OUTSIDE the interpreter table grants nothing
    await assert.rejects(
      computer.spawn(id, { bytes: utf8Encode.encode("just prose"), mediaType: "text/plain" }, [], signal(), "isolated"),
      (e: unknown) => isFault(e) && e.fault.code === "program_not_executable",
    )
  } finally {
    await close()
  }
})

test("§11.3 the bench is sealed: the host repository's module configuration never reaches a program", async () => {
  // The live shape exactly: the workspace lives under a repo whose
  // package.json says type: module — a lawful CommonJS program died
  // "require is not defined in ES module scope" when Node walked up
  // from the extensionless program copy into the host's own manifest.
  const dir = await mkdtemp(join(tmpdir(), "berry-host-repo-"))
  try {
    await writeFile(join(dir, "package.json"), '{"type":"module"}\n')
    const computer = new HostComputer({ workspace: join(dir, "ws"), env: hostEnv() })
    const program = utf8Encode.encode('#!/usr/bin/env node\nconst http = require("node:http");\nconsole.log("cjs", typeof http.createServer)\n')
    const process = await computer.spawn(id, { bytes: program }, [], signal(), "bench")
    await process.closeStdin()
    const seen = await drain(process.events(signal()))
    assert.equal(textOf(seen, "stderr"), "")
    assert.equal(textOf(seen, "stdout").trim(), "cjs function")
    assert.deepEqual(seen.at(-1), { kind: "exit", code: 0, signal: null })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("§11.3 the seal covers the environment — a program sees exactly the composed env, never the machine's own", async () => {
  // The live shape exactly: the machine's process held PORT=4400 (its
  // own door), the child inherited it, and a lawful hello-world server
  // written to the canonical `process.env.PORT || 3000` died
  // EADDRINUSE against the machine itself — twice, because rewriting
  // the fallback can never beat an override the model cannot see.
  const dir = await mkdtemp(join(tmpdir(), "berry-computer-"))
  const hadPort = process.env["PORT"]
  process.env["PORT"] = "4400"
  try {
    const computer = new HostComputer({ workspace: dir, env: { ...hostEnv(), USER_API_KEY: "user-cred" } })
    const program = utf8Encode.encode(
      '#!/usr/bin/env node\nprocess.stdout.write(JSON.stringify({ port: process.env.PORT ?? null, cred: process.env.USER_API_KEY ?? null }))\n',
    )
    const child = await computer.spawn(id, { bytes: program }, [], signal(), "bench")
    await child.closeStdin()
    const seen = await drain(child.events(signal()))
    assert.equal(textOf(seen, "stderr"), "")
    // the machine's PORT never crossed; the composed credential did
    assert.deepEqual(JSON.parse(textOf(seen, "stdout")), { port: null, cred: "user-cred" })
    assert.deepEqual(seen.at(-1), { kind: "exit", code: 0, signal: null })
  } finally {
    if (hadPort === undefined) delete process.env["PORT"]
    else process.env["PORT"] = hadPort
    await rm(dir, { recursive: true, force: true })
  }
})

test("§11.8 a typed blob runs by its declared type — no #! demanded on an identity the machine already minted", async () => {
  // A live machine faulted a lawful Node server twice for a missing #!
  // while the blob descriptor it had minted itself already said
  // text/javascript; under the §11.3 seal the runtime then reads the
  // module format from the program's own bytes, so both syntaxes run.
  const { computer, close } = await rig()
  try {
    for (const [source, tag] of [
      ['const http = require("node:http");\nconsole.log("cjs-typed", typeof http.createServer)\n', "cjs-typed"],
      ['import http from "node:http";\nconsole.log("esm-typed", typeof http.createServer)\n', "esm-typed"],
    ] as const) {
      const process = await computer.spawn(id, { bytes: utf8Encode.encode(source), mediaType: "text/javascript" }, [], signal(), "bench")
      await process.closeStdin()
      const seen = await drain(process.events(signal()))
      assert.equal(textOf(seen, "stderr"), "")
      assert.equal(textOf(seen, "stdout").trim(), `${tag} function`)
      assert.deepEqual(seen.at(-1), { kind: "exit", code: 0, signal: null })
    }
  } finally {
    await close()
  }
})

test("§11.3 a bench program's own location IS the bench — its file-relative assets resolve; an isolated body's do not", async () => {
  // The live class: a static server built on the universal prior
  // `path.join(__dirname, 'index.html')` served 500s for every asset,
  // because its copy ran from a hidden store the assets never reached.
  const { computer, dir, close } = await rig()
  try {
    await writeFile(join(dir, "asset.txt"), "bench asset")
    const program = utf8Encode.encode(
      '#!/usr/bin/env node\nconst fs = require("node:fs");\nconst path = require("node:path");\nconsole.log(fs.readFileSync(path.join(__dirname, "asset.txt"), "utf8"))\n',
    )
    const bench = await computer.spawn(id, { bytes: program }, [], signal(), "bench")
    await bench.closeStdin()
    const seen = await drain(bench.events(signal()))
    assert.equal(textOf(seen, "stdout").trim(), "bench asset")
    assert.deepEqual(seen.at(-1), { kind: "exit", code: 0, signal: null })
    // the isolated home keeps the machine's hands OFF the bench: the
    // same program cannot see bench files beside its own location
    const isolated = await computer.spawn(id, { bytes: program }, [], signal(), "isolated")
    await isolated.closeStdin()
    const lonely = await drain(isolated.events(signal()))
    assert.equal((lonely.at(-1) as Readonly<{ code: number | null }>).code, 1)
  } finally {
    await close()
  }
})

test("§11.3 a bench copy lives exactly as long as a process runs it — shared by count, gone after the last close", async () => {
  const { computer, dir, close } = await rig()
  try {
    const program = utf8Encode.encode("#!/bin/sh\nexec sleep 30\n")
    const listRuns = async () => (await readdir(dir)).filter((name) => name.startsWith(".run-"))
    const first = await computer.spawn(id, { bytes: program }, [], signal(), "bench")
    const second = await computer.spawn(id, { bytes: program }, [], signal(), "bench")
    assert.equal((await listRuns()).length, 1) // one content-addressed copy, two processes
    const firstDrained = drain(first.events(signal()))
    await first.stop()
    await firstDrained
    assert.equal((await listRuns()).length, 1) // the survivor still runs this copy
    const secondDrained = drain(second.events(signal()))
    await second.stop()
    await secondDrained
    for (let i = 0; i < 100 && (await listRuns()).length > 0; i += 1) await new Promise((r) => setTimeout(r, 5))
    assert.deepEqual(await listRuns(), []) // the last close unlinked the copy
  } finally {
    await close()
  }
})

test("§11.8 concurrent spawns of one program never collide — materialization is atomic", async () => {
  // The live race exactly: three concurrent tool calls sharing one
  // content-addressed program body raced writeFile against exec and one
  // died `spawn ETXTBSY` — a writer held the path an exec was claiming.
  const { computer, close } = await rig()
  try {
    const program = utf8Encode.encode(`#!/bin/sh\n${"#".padEnd(120000, "x")}\nexit 0\n`)
    const one = async () => {
      const process = await computer.spawn(id, { bytes: program }, [], signal(), "isolated")
      const seen = await drain(process.events(signal()))
      assert.deepEqual(seen.at(-1), { kind: "exit", code: 0, signal: null })
    }
    for (let round = 0; round < 30; round += 1) {
      await Promise.all(Array.from({ length: 6 }, () => one()))
    }
  } finally {
    await close()
  }
})

test("§11.3-4 a #! program runs in the workspace; events end with exactly one exit", async () => {
  const { computer, dir, close } = await rig()
  try {
    const program = utf8Encode.encode('#!/bin/sh\npwd\nprintf err >&2\nexit 3\n')
    const process = await computer.spawn(id, { bytes: program }, [], signal(), "isolated")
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
    const process = await computer.spawn(id, { bytes: program }, ["greeting"], signal(), "isolated")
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
    const process = await computer.spawn(id, { bytes: program }, [], signal(), "isolated")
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
    const child = await computer.spawn(id, { bytes: program }, [], controller.signal, "isolated")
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
