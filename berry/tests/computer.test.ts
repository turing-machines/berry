import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Json } from "../tape/hash.ts"
import { isJsonRecord } from "../tape/hash.ts"
import { draftOf } from "../tape/block.ts"
import { MemoryBlobStore, MemoryTape } from "../adapters/memory-storage.ts"
import { Processor } from "../processor/processor.ts"
import { writeRegister } from "../processor/registers.ts"
import type { HandlerOutcome } from "../processor/handler.ts"
import { TRAP_TABLE } from "../processor/instructions.ts"
import { ScriptedModel, say, trap } from "../adapters/scripted-model.ts"
import { Port } from "../world/port.ts"
import type { Computer, Launch, Process, ProcessEvent } from "../world/computer.ts"
import { clipChars } from "../tape/hash.ts"
import { commandProgram, computerRun, launchOf, scrubbedEnv } from "../world/computer.ts"
import { mirrorWorkspace, mountDisk, remounting, cwdFallback } from "../world/disk.ts"
import { HostComputer, sandboxAvailable, sandboxedArgv } from "../adapters/host-computer.ts"

/**
 * The computer (§8): the device's atoms, observed. Every test pins a
 * law bought by a named incident on a live predecessor tape — the
 * projection, the seals, the bounded run tool call.
 */

const utf8 = new TextEncoder()
const utf8back = new TextDecoder()

const factOf = (outcome: HandlerOutcome): { readonly [key: string]: Json } => {
  const part = outcome.content[0]
  assert.ok(part !== undefined && part.kind === "json" && isJsonRecord(part.value), "the result leads with one json fact")
  return part.value
}

const textOf = (value: Json | undefined): string => {
  assert.ok(typeof value === "string")
  return value
}

/** A fixture over the real host: a machine for the addressing law, a blob store
 * for spill, a tmp workspace that dies with the test. */
const fixture = (opts?: Readonly<{ budgetMs?: number; inlineLimit?: number; graceMs?: number; env?: Readonly<{ [name: string]: string }> }>) => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-computer-"))
  const processor = new Processor(new MemoryTape(), new ScriptedModel([]), TRAP_TABLE)
  const port = new Port(processor)
  const blobs = new MemoryBlobStore()
  const computer = new HostComputer({ workspace, env: opts?.env ?? scrubbedEnv(process.env, []), graceMs: opts?.graceMs ?? 500 })
  const handler = computerRun({
    computer,
    bytes: blobs,
    budgetMs: opts?.budgetMs ?? 10_000,
    ...(opts?.inlineLimit === undefined ? {} : { inlineLimit: opts.inlineLimit }),
  })
  const call = port.put("call frame")
  const run = (args: Json): Promise<HandlerOutcome> =>
    Promise.resolve(handler({ read: processor.read, scan: () => [], registers: processor.state().registers, args, call }))
  const drop = (): void => rmSync(workspace, { recursive: true, force: true })
  return { workspace, processor, port, blobs, run, drop }
}

// ── the projection: one program contract, one table, one consumer ──────

test("projection: #! and ELF exec directly, declared types exec by the table, prose is no program", () => {
  assert.deepEqual(launchOf({ bytes: utf8.encode("#!/bin/sh\necho hi\n") })?.interpreter, [])
  assert.deepEqual(launchOf({ bytes: new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x02]) })?.interpreter, [])
  assert.deepEqual(launchOf({ bytes: utf8.encode("print(1)"), mediaType: "text/x-python" })?.interpreter, ["python3"])
  assert.deepEqual(launchOf({ bytes: utf8.encode("console.log(1)"), mediaType: "text/javascript" })?.interpreter, ["node"])
  // undeclared prose never sniffs into a program
  assert.equal(launchOf({ bytes: utf8.encode("install the server") }), undefined)
})

test("projection: a simple command execs with $@, an operator line keeps the shell alive", () => {
  const simple = utf8back.decode(commandProgram("echo hi").bytes)
  assert.equal(simple, '#!/bin/sh\nexec echo hi "$@"\n')
  // the incident: `sleep 180 && echo TICK` under exec became bare sleep
  const operator = utf8back.decode(commandProgram("sleep 180 && echo TICK").bytes)
  assert.equal(operator, "#!/bin/sh\nsleep 180 && echo TICK\n")
})

test("the fault clip cuts by characters, never bytes", () => {
  // a byte clip through "héllo" tears the two-byte é in half; the clip
  // holds the torn tail back instead of diagnostic mojibake
  assert.equal(clipChars(utf8.encode("héllo"), 2), "h")
})

// ── the run tool call over the real host ─────────────────────────────────

test("run is cuttable from the console — the turn's signal ends the group and the fault names the operator", async () => {
  const { workspace, processor, port, run, drop } = fixture({ budgetMs: 10_000, graceMs: 200 })
  try {
    const life = new AbortController()
    const handler = computerRun({
      computer: new HostComputer({ workspace, env: scrubbedEnv(process.env, []), graceMs: 200 }),
      bytes: new MemoryBlobStore(),
      budgetMs: 10_000,
    })
    const call = port.put("call frame")
    const running = Promise.resolve(
      handler({ read: processor.read, scan: () => [], registers: processor.state().registers, args: "sleep 30", call, signal: life.signal }),
    )
    setTimeout(() => life.abort(), 150)
    const outcome = await running
    const fact = factOf(outcome)
    assert.equal(fact["fault"], "run_interrupted") // the operator's cut, never a fabricated budget
    assert.ok((fact["ms"] as number) < 5000) // the group died at the cut, not at the budget
    void run
  } finally {
    drop()
  }
})

test("run through the machine: echo commits as a pair with the exit fact", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-computer-"))
  const model = new ScriptedModel([trap("run", { program: "echo hello" }), say("ran")])
  const computer = new HostComputer({ workspace, env: scrubbedEnv(process.env, []) })
  const handler = computerRun({ computer, bytes: new MemoryBlobStore(), budgetMs: 10_000 })
  const tape = new MemoryTape()
  const processor = new Processor(tape, model, { ...TRAP_TABLE, run: handler })
  new Port(processor).deliver("go")
  await processor.drain()
  const pairs: string[] = []
  for (const hash of tape.scan()) {
    const block = processor.read(hash)
    if (block?.body.kind === "result") pairs.push(JSON.stringify(block.body.content))
  }
  assert.ok(pairs.some((held) => held.includes("hello\\n") && held.includes('"code":0')))
  // the copy died with its process: the sandbox holds only its manifest sandbox
  assert.deepEqual(readdirSync(join(workspace, ".run")), ["package.json"])
  rmSync(workspace, { recursive: true, force: true })
})

test("a written payload stands under the one name the caller gives it — writing the name again overwrites", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-place-"))
  try {
    const computer = new HostComputer({ workspace, env: scrubbedEnv(process.env, []) })
    computer.writeFile("It's Friday.mp4", utf8.encode("the clip"))
    assert.equal(readFileSync(join(workspace, "It's Friday.mp4"), "utf8"), "the clip")
    // the newest bytes stand under the name
    computer.writeFile("It's Friday.mp4", utf8.encode("the newer clip"))
    assert.equal(readFileSync(join(workspace, "It's Friday.mp4"), "utf8"), "the newer clip")
    // NAMES only: nothing else commits beside it — no hex twin, no alias
    assert.deepEqual(readdirSync(workspace), ["It's Friday.mp4"])
  } finally {
    rmSync(workspace, { recursive: true, force: true })
  }
})

test("writeFile writes at a relative path INSIDE the workspace — the folder is born with its first file, and no name walks out", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "berry-uploads-"))
  try {
    const computer = new HostComputer({ workspace, env: scrubbedEnv(process.env, []) })
    // the endpoint's road: the mail commits in one folder under its own name
    computer.writeFile("uploads/It's Friday.mp4", utf8.encode("the clip"))
    assert.equal(readFileSync(join(workspace, "uploads", "It's Friday.mp4"), "utf8"), "the clip")
    // the workspace wall: a dotted segment anywhere refuses whole
    assert.throws(() => computer.writeFile("../escape", utf8.encode("x")), /never beside it/)
    assert.throws(() => computer.writeFile("uploads/../../escape", utf8.encode("x")), /never beside it/)
  } finally {
    rmSync(workspace, { recursive: true, force: true })
  }
})

test("the channel's input side: a tape payload is written under the name the caller gives it and the program reads it", async () => {
  // the incident, second lesson: a hex-named twin stated a live model
  // to speak hex paths at the computer — an address is the language
  // processor's memory, so files maps NAME → address and only the
  // name touches the filesystem
  const { processor, port, blobs, run, drop } = fixture()
  try {
    const payload = utf8.encode("the attached bytes")
    const blob = blobs.write(payload)
    const [descriptor] = port.commit([draftOf({ kind: "bytes", blob, mediaType: "video/mp4", size: payload.length }, "world")])
    assert.ok(descriptor !== undefined)
    const fact = factOf(await run({ program: "cat", args: ["clip.mp4"], files: { "clip.mp4": descriptor.id as string } }))
    assert.equal(textOf(fact["stdout"]), "the attached bytes")
    assert.deepEqual(fact["files"], ["clip.mp4"]) // the result states the placement
    // a bound name resolves too; a non-bytes block states
    writeRegister(processor.state().registers, { name: "clip", block: descriptor.id })
    const named = factOf(await run({ program: "cat", args: ["also.mp4"], files: { "also.mp4": "clip" } }))
    assert.equal(textOf(named["stdout"]), "the attached bytes")
    const wrong = factOf(await run({ program: "true", files: { "words.txt": port.put("just words") as string } }))
    assert.equal(wrong["fault"], "file_not_bytes")
    // the dead notation states the map — an address list names no files
    const listed = factOf(await run({ program: "true", files: [descriptor.id as string] }))
    assert.equal(listed["fault"], "files_invalid")
    // the workspace wall holds through the channel too
    const walked = factOf(await run({ program: "true", files: { "../escape": descriptor.id as string } }))
    assert.equal(walked["fault"], "files_invalid")
  } finally {
    drop()
  }
})

test("args ride $@ on the exec branch; a bare string is the program", async () => {
  const { run, drop } = fixture()
  const fact = factOf(await run({ program: "echo", args: ["hi", "there"] }))
  assert.equal(textOf(fact["stdout"]), "hi there\n")
  const bare = factOf(await run("echo bare"))
  assert.equal(textOf(bare["stdout"]), "bare\n")
  drop()
})

test("an operator line runs whole — the incident's other half", async () => {
  const { run, drop } = fixture()
  const fact = factOf(await run({ program: "echo a && echo b" }))
  assert.equal(textOf(fact["stdout"]), "a\nb\n")
  drop()
})

test("stdin reaches the program; a non-zero exit is a fact, never a fault", async () => {
  const { run, drop } = fixture()
  const fed = factOf(await run({ program: "cat", input: "ping" }))
  assert.equal(textOf(fed["stdout"]), "ping")
  const failed = factOf(await run({ program: "false" }))
  assert.deepEqual(failed["exit"], { code: 1, signal: null })
  assert.equal(failed["fault"], undefined)
  drop()
})

test("multi-line prose faults with the diagnostic — never guessed into a program", async () => {
  const { run, drop } = fixture()
  const fact = factOf(await run({ program: "install the server\nthen run it" }))
  assert.equal(fact["fault"], "program_not_executable")
  assert.match(textOf(fact["hint"]), /never guessed/)
  drop()
})

test("a #! record runs by name — the bytes are the program", async () => {
  const { processor, port, run, drop } = fixture()
  const record = port.put("#!/bin/sh\necho from-record\n")
  writeRegister(processor.state().registers, { name: "script", block: record })
  const fact = factOf(await run({ program: "script" }))
  assert.equal(textOf(fact["stdout"]), "from-record\n")
  drop()
})

test("a typed descriptor routes by its DECLARED type through the one table", async () => {
  // the port-level test: a fake computer records what the projection
  // handed it — the incident was a lawful server faulted for a missing #!
  // while its descriptor already said text/javascript
  const processor = new Processor(new MemoryTape(), new ScriptedModel([]), TRAP_TABLE)
  const port = new Port(processor)
  const blobs = new MemoryBlobStore()
  const source = utf8.encode('print("hi")')
  const blob = blobs.write(source)
  const [descriptor] = port.commit([draftOf({ kind: "bytes", blob, mediaType: "text/x-python", size: source.length }, "world")])
  assert.ok(descriptor !== undefined)
  writeRegister(processor.state().registers, { name: "prog", block: descriptor.id })
  const seen: { launch?: Launch; args?: readonly string[] } = {}
  const fake: Computer = {
    writeFile: () => undefined,
    spawn: (launch, args) => {
      seen.launch = launch
      seen.args = args
      const child: Process = {
        writeStdin: () => Promise.resolve(),
        closeStdin: () => Promise.resolve(),
        orphans: () => false,
        events: async function* (): AsyncGenerator<ProcessEvent> {
          yield { kind: "stdout", bytes: utf8.encode("ok") }
          yield { kind: "exit", code: 0, signal: null }
        },
      }
      return Promise.resolve(child)
    },
  }
  const handler = computerRun({ computer: fake, bytes: blobs, budgetMs: 1000 })
  const fact = factOf(
    await handler({ read: processor.read, scan: () => [], registers: processor.state().registers, args: { program: "prog", args: ["--x"] }, call: descriptor.id }),
  )
  assert.deepEqual(seen.launch?.interpreter, ["python3"])
  assert.deepEqual([...(seen.launch?.bytes ?? [])], [...source])
  assert.deepEqual(seen.args, ["--x"])
  assert.equal(textOf(fact["stdout"]), "ok")
})

test("a descriptor whose payload's key died answers as its tombstone", async () => {
  const { processor, port, blobs, run, drop } = fixture()
  const gone = new MemoryBlobStore().write(utf8.encode("shredded")) // an address the fixture's blob store never held
  assert.ok(!blobs.has(gone))
  const [descriptor] = port.commit([draftOf({ kind: "bytes", blob: gone, mediaType: "text/x-python", size: 8 }, "world")])
  assert.ok(descriptor !== undefined)
  writeRegister(processor.state().registers, { name: "dead", block: descriptor.id })
  const fact = factOf(await run({ program: "dead" }))
  assert.equal(fact["fault"], "blob_shredded")
  drop()
})

test("the manifest sandbox: an ESM program survives a commonjs workspace manifest", async () => {
  // the incident: npm wrote `"type": "commonjs"` into the workspace and
  // every ESM daemon died silently with exit 0
  const { workspace, processor, port, blobs, run, drop } = fixture()
  writeFileSync(join(workspace, "package.json"), '{"type":"commonjs"}\n')
  const source = utf8.encode('import { basename } from "node:path"\nconsole.log("esm", basename("/x/ok"))\n')
  const blob = blobs.write(source)
  const [descriptor] = port.commit([draftOf({ kind: "bytes", blob, mediaType: "text/javascript", size: source.length }, "world")])
  assert.ok(descriptor !== undefined)
  writeRegister(processor.state().registers, { name: "esm", block: descriptor.id })
  const fact = factOf(await run({ program: "esm" }))
  assert.deepEqual(fact["exit"], { code: 0, signal: null })
  assert.equal(textOf(fact["stdout"]), "esm ok\n")
  // the sandbox manifest is the neutral sandbox, and the workspace manifest stood unrevised
  assert.equal(readFileSync(join(workspace, ".run", "package.json"), "utf8"), "{}\n")
  assert.equal(readFileSync(join(workspace, "package.json"), "utf8"), '{"type":"commonjs"}\n')
  drop()
})

test("the environment sandbox: the child sees no machine address, no provider key", async () => {
  const scrubbed = scrubbedEnv(
    { PATH: process.env["PATH"], BERRY_PORT: "8787", LOG: "debug", OPENAI_API_KEY: "sk-x", KEEP: "yes" },
    ["OPENAI_API_KEY"],
  )
  assert.deepEqual(Object.keys(scrubbed).sort(), ["KEEP", "PATH"])
  const { run, drop } = fixture({ env: scrubbed })
  const fact = factOf(
    await run({ program: "printenv BERRY_PORT || echo NO-PORT; printenv OPENAI_API_KEY || echo NO-KEY; printenv KEEP" }),
  )
  assert.equal(textOf(fact["stdout"]), "NO-PORT\nNO-KEY\nyes\n")
  drop()
})

test("the filesystem sandbox: the machine's own directory does not exist from inside a program — the key is unreadable, the partition and the workspace stand, the host's tools keep working", async (t) => {
  // the sandboxed line, stated once
  assert.deepEqual(sandboxedArgv({ hide: "/m", show: ["/m/disk"] }, "/m/disk/workspace", ["sh", "-c", "ls"]), [
    "bwrap", "--dev-bind", "/", "/", "--tmpfs", "/m", "--bind", "/m/disk", "/m/disk", "--chdir", "/m/disk/workspace", "--die-with-parent", "--", "sh", "-c", "ls",
  ])
  if (!sandboxAvailable()) {
    t.skip("bubblewrap is not on this host — the sandbox cannot be observed here")
    return
  }
  // a machine directory: the key beside the tape, the partition with its workspace
  const machine = mkdtempSync(join(tmpdir(), "berry-machine-"))
  const disk = join(machine, "disk")
  const workspace = join(disk, "workspace")
  mkdirSync(workspace, { recursive: true })
  writeFileSync(join(machine, "peer.key"), "THE PRIVATE HALF", "utf8")
  writeFileSync(join(machine, "tape.log"), "{}", "utf8")
  writeFileSync(join(disk, "system.md"), "the declaration\n", "utf8")
  try {
    const processor = new Processor(new MemoryTape(), new ScriptedModel([]), TRAP_TABLE)
    const port = new Port(processor)
    const computer = new HostComputer({ workspace, env: scrubbedEnv(process.env, []), graceMs: 500, sandbox: { hide: machine, show: [disk] } })
    const handler = computerRun({ computer, bytes: new MemoryBlobStore(), budgetMs: 10_000 })
    const call = port.put("call frame")
    const run = (args: Json): Promise<HandlerOutcome> => Promise.resolve(handler({ read: processor.read, scan: () => [], registers: processor.state().registers, args, call }))
    const fact = factOf(
      await run({
        program:
          "pwd; ls ../.. ; cat ../../peer.key 2>&1; cat ../../tape.log 2>&1; echo ---; cat ../system.md; echo --- ; echo hi > probe.txt && cat probe.txt; echo ---; ls /usr/bin >/dev/null && echo tools-stand",
      }),
    )
    const out = textOf(fact["stdout"])
    assert.match(out, new RegExp(`^${workspace}\n`)) // the cwd is the workspace
    assert.doesNotMatch(out, /THE PRIVATE HALF/) // the key does not exist from inside
    assert.match(out, /peer\.key: No such file or directory/)
    assert.match(out, /tape\.log: No such file or directory/)
    assert.match(out, /---\nthe declaration\n---\nhi\n---\ntools-stand/) // the partition reads, the workspace writes, the host's tools stand
    assert.equal(readFileSync(join(workspace, "probe.txt"), "utf8"), "hi\n") // the workspace's write is real on the host
    assert.equal((fact["exit"] as { code: number }).code, 0)
    // the stop still reaches THROUGH the sandbox: a budget cut TERMs the
    // group — bubblewrap and every child it holds — and the run returns
    // with the cut's own fact (the group probe after exit races the
    // dying children by nature, as it does unsealed — it is a probe,
    // never asserted here)
    const cut = computerRun({ computer, bytes: new MemoryBlobStore(), budgetMs: 300 })
    const eternal = factOf(await Promise.resolve(cut({ read: processor.read, scan: () => [], registers: processor.state().registers, args: { program: "sleep 30 & sleep 30 & wait" }, call })))
    assert.equal(eternal["fault"], "run_budget_exhausted")
    assert.ok(isJsonRecord(eternal["exit"]) && eternal["exit"]["signal"] === "SIGTERM")
  } finally {
    rmSync(machine, { recursive: true, force: true })
  }
})

test("output beyond the inline ceiling goes to the blob store; the result writes the descriptor", async () => {
  const { blobs, run, drop } = fixture({ inlineLimit: 8 })
  const outcome = await run({ program: "echo 0123456789abcdef" })
  const fact = factOf(outcome)
  const stdout = fact["stdout"]
  assert.ok(isJsonRecord(stdout))
  assert.equal(stdout["size"], 17)
  assert.match(textOf(stdout["head"]), /^0123456789abcdef/)
  // the descriptor rides appends and its json-written address matches —
  // the result commits before the appends, so the address is a string
  const descriptor = (outcome.appends ?? [])[0]
  assert.ok(descriptor !== undefined && descriptor.body.kind === "bytes")
  assert.equal(utf8back.decode(blobs.read(descriptor.body.blob)), "0123456789abcdef\n")
  drop()
})

test("the budget ends an eternal program — TERM, then KILL, and the result states", async () => {
  const { run, drop } = fixture({ budgetMs: 250, graceMs: 200 })
  const started = Date.now()
  const fact = factOf(await run({ program: "sleep 30" }))
  assert.equal(fact["fault"], "run_budget_exhausted")
  const exit = fact["exit"]
  assert.ok(isJsonRecord(exit) && exit["signal"] === "SIGTERM")
  assert.ok(Date.now() - started >= 250)
  drop()
})

test("orphans: a shell that backgrounded a child and died leaves the fact, never a silent ok", async () => {
  const { run, drop } = fixture()
  const fact = factOf(await run({ program: "sleep 2 >/dev/null 2>&1 & echo bg" }))
  assert.equal(textOf(fact["stdout"]), "bg\n")
  assert.equal(fact["orphans"], true)
  drop()
})

test("a launch that fails is ONE named fault, never a fabricated exit", async () => {
  // the port: whichever road the errno takes — a sync throw or an error
  // event — one rejection, no fabricated exit (seven mute `exit
  // null/null` records once stated nothing)
  const workspace = mkdtempSync(join(tmpdir(), "berry-computer-"))
  const host = new HostComputer({ workspace, env: scrubbedEnv(process.env, []) })
  await assert.rejects(
    host.spawn({ bytes: utf8.encode("#!/bin/sh\n"), interpreter: ["berry-absent-interpreter"] }, [], new AbortController().signal),
    /ENOENT/,
  )
  rmSync(workspace, { recursive: true, force: true })
  // the tool call: the rejection meets the one named fault
  const processor = new Processor(new MemoryTape(), new ScriptedModel([]), TRAP_TABLE)
  const port = new Port(processor)
  const failing: Computer = { spawn: () => Promise.reject(new Error("ETXTBSY: text file busy")), writeFile: () => undefined }
  const handler = computerRun({ computer: failing, bytes: new MemoryBlobStore(), budgetMs: 1000 })
  const call = port.put("call frame")
  const fact = factOf(await handler({ read: processor.read, scan: () => [], registers: processor.state().registers, args: "echo hi", call }))
  assert.equal(fact["fault"], "process_spawn_failed")
  assert.match(textOf(fact["observed"]), /ETXTBSY/)
})

test("the workspace's mirror: disk/… writes the same files inside a shell command, and the tree never follows the loop", async () => {
  const disk = mkdtempSync(join(tmpdir(), "berry-mirror-"))
  try {
    writeFileSync(join(disk, "system.md"), "mirror test\n")
    const workspace = join(disk, "workspace")
    mirrorWorkspace(disk, workspace)
    mirrorWorkspace(disk, workspace) // idempotent: whatever stands, stands
    // the machine's own notation is valid in the shell: cwd is the
    // workspace, so disk/workspace/<file> IS <file>
    const computer = new HostComputer({ workspace, env: scrubbedEnv(process.env, []) })
    const handler = computerRun({ computer, bytes: new MemoryBlobStore(), budgetMs: 10_000 })
    const processor = new Processor(new MemoryTape(), new ScriptedModel([]), TRAP_TABLE)
    const port = new Port(processor)
    const call = port.put("call frame")
    const fact = factOf(
      await handler({
        read: processor.read,
        scan: () => [],
        registers: processor.state().registers,
        args: { program: "echo mirrored > disk/workspace/note.txt && cat note.txt" },
        call,
      }),
    )
    assert.equal(textOf(fact["stdout"]), "mirrored\n")
    // the walk survives the loop the mirror creates on the filesystem:
    // a symlink is machinery, never content
    const { drafts } = (await import("../world/tree.ts")).treeDrafts(disk)
    const written = JSON.stringify(drafts)
    assert.match(written, /note\.txt/)
    assert.ok(!written.includes('"disk":'), "the mirror must stay out of the tree")
  } finally {
    rmSync(disk, { recursive: true, force: true })
  }
})

test("the workspace's cwd for the look — a bare file name falls to the workspace before its fault stands", async () => {
  const disk = mkdtempSync(join(tmpdir(), "berry-cwd-"))
  try {
    writeFileSync(join(disk, "system.md"), "cwd test\n")
    mkdirSync(join(disk, "workspace"), { recursive: true })
    writeFileSync(join(disk, "workspace", "frame.md"), "the frame's words\n")
    const processor = new Processor(new MemoryTape(), new ScriptedModel([]), TRAP_TABLE)
    const port = new Port(processor)
    mountDisk(processor, port, disk)
    const load = cwdFallback(TRAP_TABLE["load"] as NonNullable<(typeof TRAP_TABLE)["load"]>, "disk/workspace")
    const call = port.put("call frame")
    const hit = await load({ read: processor.read, scan: () => [], registers: processor.state().registers, args: { name: "frame.md" }, call })
    assert.match(JSON.stringify(hit.content), /the frame's words/) // the bare name found its workspace home
    const miss = await load({ read: processor.read, scan: () => [], registers: processor.state().registers, args: { name: "nowhere.md" }, call })
    assert.match(JSON.stringify(miss.content), /"observed":"nowhere.md"/) // both misses keep the original diagnostic
  } finally {
    rmSync(disk, { recursive: true, force: true })
  }
})

test("the workspace refreshes on the look — a daemon's fresh file reads name_unknown once, then loads", async () => {
  // a running process writes ASYNCHRONOUSLY: no run tool call rides its
  // write, so the tree lags until a tool call remounts — the failed look's
  // own outcome carries the remount, and the retry sees the file
  const disk = mkdtempSync(join(tmpdir(), "berry-workspace-look-"))
  writeFileSync(join(disk, "system.md"), "You are the workspace test.\n")
  const blobs = new MemoryBlobStore()
  const load = remounting(TRAP_TABLE["load"] as never, disk, blobs)
  const model = new ScriptedModel([
    trap("load", { name: "disk/fresh.md" }),
    trap("load", { name: "disk/fresh.md" }),
    say("seen"),
  ])
  const tape = new MemoryTape()
  const processor = new Processor(tape, model, { ...TRAP_TABLE, load })
  const port = new Port(processor)
  mountDisk(processor, port, disk, blobs)
  writeFileSync(join(disk, "fresh.md"), "written by a daemon\n") // behind the machine's back
  port.deliver("show fresh.md")
  await processor.drain()
  const results: string[] = []
  for (const hash of tape.scan()) {
    const block = processor.read(hash)
    if (block?.body.kind === "result") results.push(JSON.stringify(block.body.content))
  }
  assert.match(String(results[0]), /name_unknown/) // the first look misses — and remounts
  assert.match(String(results[1]), /written by a daemon/) // the retry sees the daemon's file
  rmSync(disk, { recursive: true, force: true })
})

test("the workspace: a program writes a file into the partition and the model loads it by path", async () => {
  // one filesystem as the shared memory of both machines — the workspace
  // IS the disk: the tool call's own outcome carries the remount, so the
  // file is on the tape before the model's next look
  const disk = mkdtempSync(join(tmpdir(), "berry-workspace-"))
  writeFileSync(join(disk, "system.md"), "You are the workspace test.\n")
  const blobs = new MemoryBlobStore()
  const computer = new HostComputer({ workspace: disk, env: scrubbedEnv(process.env, []) })
  const handler = remounting(computerRun({ computer, bytes: blobs, budgetMs: 10_000 }), disk, blobs)
  const model = new ScriptedModel([
    trap("run", { program: "echo workspace > note.md" }),
    trap("load", { name: "disk/note.md" }),
    say("closed"),
  ])
  const tape = new MemoryTape()
  const processor = new Processor(tape, model, { ...TRAP_TABLE, run: handler })
  const port = new Port(processor)
  mountDisk(processor, port, disk, blobs)
  port.deliver("go")
  await processor.drain()
  const results: string[] = []
  for (const hash of tape.scan()) {
    const block = processor.read(hash)
    if (block?.body.kind === "result") results.push(JSON.stringify(block.body.content))
  }
  // the run's pair, then the load's pair carrying the file the program wrote
  assert.ok(results.some((held) => held.includes('"code":0')))
  assert.ok(results.some((held) => held.includes("workspace\\n")))
  // the register moved with the tool call: `disk` names the remounted root
  const root = processor.state().registers.bindings.get("disk")
  assert.ok(root !== undefined)
  const written = JSON.stringify(processor.read(root)?.body)
  assert.match(written, /note\.md/)
  rmSync(disk, { recursive: true, force: true })
})

test("run without a program states the tool call's shape", async () => {
  const { run, drop } = fixture()
  const fact = factOf(await run({}))
  assert.equal(fact["fault"], "program_missing")
  assert.match(textOf(fact["expected"]), /^run /) // the diagnostic is the tool call's own
  drop()
})
