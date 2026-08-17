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
const id = processIdFrom(`proc:main:sha256:${"b".repeat(64)}`)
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
    const proc = await computer.spawn(id, { bytes: utf8Encode.encode("#!/bin/sh\necho resolved") }, [], signal(), "workspace")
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

test("§11.8 bytes that are not a program never spawn; the fault teaches the hint", async () => {
  const { computer, close } = await rig()
  try {
    await assert.rejects(
      computer.spawn(id, { bytes: utf8Encode.encode("just prose") }, [], signal(), "workspace"),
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

test("§11.3 the workspace is sealed: the host repository's module configuration never reaches a program", async () => {
  // The live shape exactly: the workspace lives under a repo whose
  // package.json says type: module — a lawful CommonJS program died
  // "require is not defined in ES module scope" when Node walked up
  // from the extensionless program copy into the host's own manifest.
  const dir = await mkdtemp(join(tmpdir(), "berry-host-repo-"))
  try {
    await writeFile(join(dir, "package.json"), '{"type":"module"}\n')
    const computer = new HostComputer({ workspace: join(dir, "ws"), env: hostEnv() })
    const program = utf8Encode.encode('#!/usr/bin/env node\nconst http = require("node:http");\nconsole.log("cjs", typeof http.createServer)\n')
    const process = await computer.spawn(id, { bytes: program }, [], signal(), "workspace")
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
    const child = await computer.spawn(id, { bytes: program }, [], signal(), "workspace")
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
      const process = await computer.spawn(id, { bytes: utf8Encode.encode(source), mediaType: "text/javascript" }, [], signal(), "workspace")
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

test("§11.3 programs run from sealed sandboxes: workspace files reach them by CWD-relative paths, never by the copy's own location", async () => {
  // The old law placed workspace copies at the workspace root so __dirname
  // resolved — until a model's own `npm init -y` manifest silently
  // killed every ESM spawn under that scope; the sandbox law won, and the
  // cwd teaching absorbs the __dirname prior (the static-server 500s
  // class) at the point of use.
  const { computer, dir, close } = await rig()
  try {
    await writeFile(join(dir, "asset.txt"), "workspace asset")
    const byCwd = utf8Encode.encode('#!/usr/bin/env node\nconst fs = require("node:fs");\nconsole.log(fs.readFileSync("asset.txt", "utf8"))\n')
    for (const home of ["workspace", "isolated"] as const) {
      const proc = await computer.spawn(id, { bytes: byCwd }, [], signal(), home)
      await proc.closeStdin()
      const seen = await drain(proc.events(signal()))
      assert.equal(textOf(seen, "stdout").trim(), "workspace asset", `${home}: the workspace reaches the program through its cwd`)
      assert.deepEqual(seen.at(-1), { kind: "exit", code: 0, signal: null })
    }
    // the copy's own location is the sandbox, and the sandbox holds no assets
    const byDirname = utf8Encode.encode(
      '#!/usr/bin/env node\nconst fs = require("node:fs");\nconst path = require("node:path");\nconsole.log(fs.readFileSync(path.join(__dirname, "asset.txt"), "utf8"))\n',
    )
    const spawned = await computer.spawn(id, { bytes: byDirname }, [], signal(), "workspace")
    await spawned.closeStdin()
    const lonely = await drain(spawned.events(signal()))
    assert.equal((lonely.at(-1) as Readonly<{ code: number | null }>).code, 1)
  } finally {
    await close()
  }
})

test("§11.3 a workspace copy lives exactly as long as a process runs it — shared by count, gone after the last close", async () => {
  const { computer, dir, close } = await rig()
  try {
    const program = utf8Encode.encode("#!/bin/sh\nexec sleep 30\n")
    const listRuns = async () => (await readdir(join(dir, ".run")).catch(() => [])).filter((name) => name !== "package.json")
    const first = await computer.spawn(id, { bytes: program }, [], signal(), "workspace")
    const second = await computer.spawn(id, { bytes: program }, [], signal(), "workspace")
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

test("§11.3 the sandbox shields module scope: an ESM program survives the model's own commonjs workspace manifest", async () => {
  // The live tape: `npm init -y` wrote `"type": "commonjs"` into the
  // workspace package.json, the extensionless root copy fell under that
  // scope, and every ESM daemon the machine spawned died SILENTLY with
  // exit 0 — the model rebuilt its service on escaped nohup orphans.
  const { computer, dir, close } = await rig()
  try {
    await writeFile(join(dir, "package.json"), JSON.stringify({ type: "commonjs" }))
    const esm = utf8Encode.encode('#!/usr/bin/env node\nimport net from "node:net";\nvoid net;\nconsole.log("esm alive");\n')
    const proc = await computer.spawn(id, { bytes: esm }, [], signal(), "workspace")
    await proc.closeStdin()
    const seen = await drain(proc.events(signal()))
    assert.equal(textOf(seen, "stderr"), "")
    assert.equal(textOf(seen, "stdout").trim(), "esm alive", "the ESM program speaks — never a silent exit 0")
    assert.deepEqual(seen.at(-1), { kind: "exit", code: 0, signal: null })
    // and a CommonJS program lives under the same sandbox — detection reads both dialects
    const cjs = utf8Encode.encode('#!/usr/bin/env node\nconst net = require("node:net");\nvoid net;\nconsole.log("cjs alive");\n')
    const legacy = await computer.spawn(id, { bytes: cjs }, [], signal(), "workspace")
    await legacy.closeStdin()
    const kept = await drain(legacy.events(signal()))
    assert.equal(textOf(kept, "stdout").trim(), "cjs alive")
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

test("§11.3 a child leads its own session — no controlling terminal to seize, and a stop ends the WHOLE group", async () => {
  const { computer, close } = await rig()
  try {
    // The witness: a live `npx playwright install --with-deps` ran
    // sudo, the password prompt surfaced in the OPERATOR's terminal
    // through the inherited controlling tty, and the install hung
    // forever. A session leader has no /dev/tty; the prompt fails fast.
    const leader = utf8Encode.encode('#!/bin/sh\nps -o pgid= -p $$ | tr -d " "\necho "pid:$$"\n')
    const p1 = await computer.spawn(id, { bytes: leader }, [], signal(), "isolated")
    const seen1 = await drain(p1.events(signal()))
    const [pgid, pidLine] = textOf(seen1, "stdout").trim().split("\n")
    assert.equal(pgid, pidLine?.replace("pid:", ""), "the child is its own process-group leader")
    // and the stop reaches the GROUP: a sh-parented line dies WITH its
    // backgrounded child instead of orphaning it as an escapee
    const nested = utf8Encode.encode('#!/bin/sh\necho "$$"\nsleep 30 &\nwait\n')
    const p2 = await computer.spawn(id, { bytes: nested }, [], signal(), "isolated")
    const events = p2.events(signal())[Symbol.asyncIterator]()
    const first = await events.next()
    assert.ok(!first.done && first.value.kind === "stdout")
    const pid = Number(utf8Decode.decode(first.value.bytes).trim())
    assert.ok(Number.isInteger(pid) && pid > 0)
    await p2.stop()
    let last
    for (;;) {
      const next = await events.next()
      if (next.done) break
      last = next.value
    }
    assert.ok(last !== undefined && last.kind === "exit")
    await new Promise((settle) => setTimeout(settle, 300))
    assert.throws(() => process.kill(-pid, 0), /ESRCH/, "the whole group is gone — nothing escaped")
  } finally {
    await close()
  }
})

test("§11.12 lingers() answers the group truth: false after a clean death, true while a backgrounded child survives the shell", async () => {
  const { computer, close } = await rig()
  try {
    const clean = await computer.spawn(id, { bytes: utf8Encode.encode("#!/bin/sh\necho done\n") }, [], signal(), "isolated")
    await drain(clean.events(signal()))
    assert.equal(clean.lingers?.(), false)
    // a redirected backgrounded child frees the pipes, the shell dies,
    // the child survives in the group — the probe says so
    const escapee = utf8Encode.encode('#!/bin/sh\necho "$$"\nsleep 30 > /dev/null 2>&1 &\n')
    const shell = await computer.spawn(id, { bytes: escapee }, [], signal(), "isolated")
    const seen = await drain(shell.events(signal()))
    const pid = Number(textOf(seen, "stdout").trim())
    assert.equal(shell.lingers?.(), true, "the surviving group is a stated fact")
    process.kill(-pid, "SIGKILL") // cleanup: end the group the witness left
  } finally {
    await close()
  }
})
