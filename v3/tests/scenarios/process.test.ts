import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import type { JsonValue } from "../../core/json.ts"
import { headNameFrom } from "../../core/names.ts"
import { blockIdFromText } from "../../core/codec.ts"
import { encodeProcessId } from "../../core/process.ts"
import { HostComputer } from "../../adapters/computer/host.ts"
import { ScriptedLlm, call, contextHas, say, turn } from "../helpers/scripted-llm.ts"
import { MAIN, makeRig, testSeed, walkPath, waitFor } from "../helpers/rig.ts"

const makeComputer = async (): Promise<HostComputer> =>
  new HostComputer({ workspace: await mkdtemp(join(tmpdir(), "berry-ws-")), stopGraceMs: 500 })

test("sys_exec runs an emitted shebang program; its output flows back to the launching Head as process records", async () => {
  const llm = new ScriptedLlm([
    // Emit the program, name it, run it — one output, resolved through the
    // speculative Ref overlay (§5).
    turn([
      say("#!/bin/sh\necho out-line\n"),
      call("sys_ref", { name: "program/echo" }),
      call("sys_exec", { at: { ref: "program/echo" } }),
    ]),
    // Delivery of the process records; unmatched passes in between are empty
    // and commit nothing.
    turn([say("saw the output")], contextHas("out-line")),
  ])
  const rig = makeRig(llm, await makeComputer())
  await rig.machine.start(testSeed())

  await rig.machine.submit(MAIN, "start the echo program")
  await waitFor(async () => llm.remaining() === 0, 10_000)
  await rig.machine.idle()

  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  assert.equal(path[path.length - 1]!.text, "saw the output")
  // The exec result carries the ProcessId postcondition.
  assert.ok(
    path.some((e) => e.role === "tool_result" && JSON.stringify(e.payload).includes("process:v1:main:")),
    "sys_exec must settle with the exact process field",
  )
})

test("a Computer-backed user tool streams bounded process records into its result parts", async () => {
  const llm = new ScriptedLlm([
    turn([
      say('#!/bin/sh\ncat > /dev/null\necho hello-from-tool\n'),
      call("sys_ref", { name: "code/hello" }),
      call("sys_bind", {
        key: "tools/hello",
        value: { description: "say hello", input: { type: "object" } },
        at: { ref: "code/hello" },
      }),
    ]),
    turn([say("tool ready")], contextHas("binding tools/hello set")),
    turn([call("hello", { who: "world" })], contextHas("invoke it")),
    turn([say("tool says hello")], contextHas("hello-from-tool")),
  ])
  const rig = makeRig(llm, await makeComputer())
  await rig.machine.start(testSeed())

  await rig.machine.submit(MAIN, "make a hello tool")
  await waitFor(async () => llm.remaining() <= 2)
  await rig.machine.idle()
  await rig.machine.submit(MAIN, "invoke it")
  await waitFor(async () => llm.remaining() === 0, 10_000)
  await rig.machine.idle()

  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  assert.equal(path[path.length - 1]!.text, "tool says hello")
  const resultEntry = path.filter((e) => e.role === "tool_result").pop()!
  const payload = resultEntry.payload as { [k: string]: unknown }
  assert.equal(payload["status"], "ok")
  assert.ok(Array.isArray(payload["parts"]) && (payload["parts"] as unknown[]).length >= 2)
})

test("sys_stdin writes pinned bytes into a live process and sys_stop settles only after the durable exit", async () => {
  const llm = new ScriptedLlm([
    turn([
      say('#!/bin/sh\nwhile read line; do echo "got $line"; done\n'),
      call("sys_ref", { name: "program/repeater" }),
      call("sys_exec", { at: { ref: "program/repeater" } }),
    ]),
    // Once the process id is visible, write to stdin: the input block is the
    // assistant message emitted in the same output.
    turn(
      (ctx) => {
        const processId = findProcessId(ctx)
        return [say("ping\n"), call("sys_stdin", { process: processId })]
      },
      contextHas("started"),
    ),
    // The echoed line comes back; stop the process.
    turn(
      (ctx) => [call("sys_stop", { process: findProcessId(ctx) })],
      contextHas("got ping"),
    ),
    turn([say("stopped cleanly")], contextHas("stopped")),
  ])
  const rig = makeRig(llm, await makeComputer())
  await rig.machine.start(testSeed())

  await rig.machine.submit(MAIN, "start the repeater")
  await waitFor(async () => llm.remaining() === 0, 15_000)
  await rig.machine.idle()

  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  assert.equal(path[path.length - 1]!.text, "stopped cleanly")
})

test("sys_exec with launch stdin one-shots a read-to-end program: bytes written, EOF, exit on its own", async () => {
  // The class: a detached exec of a stdin-reading tool program hung forever
  // on an open pipe — ok ack, zero output, two zombie processes — and the
  // model confabulated a stdin convention instead of seeing the wait.
  const llm = new ScriptedLlm([
    turn([
      say("#!/bin/sh\ntr 'a-z' 'A-Z'\n"),
      call("sys_ref", { name: "program/upper" }),
    ]),
    turn(
      [
        say("one-shot-payload\n"),
        call("sys_ref", { name: "input/payload" }),
        call("sys_exec", { at: { ref: "program/upper" }, stdin: { ref: "input/payload" } }),
      ],
      contextHas("program/upper"),
    ),
    turn([say("saw the transformed output")], contextHas("ONE-SHOT-PAYLOAD")),
  ])
  const rig = makeRig(llm, await makeComputer())
  await rig.machine.start(testSeed())

  await rig.machine.submit(MAIN, "run the upper program with one-shot input")
  await waitFor(async () => llm.remaining() === 0, 10_000)
  await rig.machine.idle()

  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  assert.equal(path[path.length - 1]!.text, "saw the transformed output")
})

test("spooled programs are hermetic: module kind comes from syntax, never from an ancestor package.json", async () => {
  // The class: the spool once sat under a tree whose package.json said
  // type:module, so a CommonJS tool main crashed with "require is not
  // defined in ES module scope" on every call.
  const root = await mkdtemp(join(tmpdir(), "berry-hermetic-"))
  await writeFile(join(root, "package.json"), '{"type":"module"}\n')
  const computer = new HostComputer({ workspace: root, spool: join(root, "spool"), stopGraceMs: 500 })
  const programs = [
    '#!/usr/bin/env node\nconst os = require("node:os")\nconsole.log("cjs-ok")\n',
    '#!/usr/bin/env node\nimport os from "node:os"\nconsole.log("esm-ok")\n',
  ]
  for (const [index, source] of programs.entries()) {
    const pid = encodeProcessId(headNameFrom("main"), blockIdFromText(`sha256:${String(index).repeat(64)}`))
    const controller = new AbortController()
    const proc = await computer.exec(pid, new TextEncoder().encode(source), [], controller.signal)
    await proc.closeStdin()
    let out = ""
    let exit: number | null | undefined
    for await (const event of proc.events(controller.signal)) {
      if (event.kind === "stdout") out += new TextDecoder().decode(event.bytes)
      if (event.kind === "exit") exit = event.code
    }
    assert.equal(exit, 0, `program ${index} must run under its own syntax, got output: ${out}`)
    assert.match(out, /ok/)
  }
})

test("a failing user tool settles with its recorded output as diagnostic parts the model can read", async () => {
  // The class: eleven identical tool_process_failed faults carried a bare
  // exit code while the exact stderr sat on the tape unseen — the model
  // confabulated "bash does not work in this role" and capitulated.
  const llm = new ScriptedLlm([
    turn([
      say("#!/bin/sh\ncat > /dev/null\necho the-actual-reason >&2\nexit 3\n"),
      call("sys_ref", { name: "code/broken" }),
      call("sys_bind", {
        key: "tools/broken",
        value: { description: "always fails", input: { type: "object" } },
        at: { ref: "code/broken" },
      }),
    ]),
    turn([call("broken", {})], contextHas("binding tools/broken set")),
    // The witness point: the stderr text stands in the model's context.
    turn([say("saw the reason")], contextHas("the-actual-reason")),
  ])
  const rig = makeRig(llm, await makeComputer())
  await rig.machine.start(testSeed())

  await rig.machine.submit(MAIN, "make and run the broken tool")
  await waitFor(async () => llm.remaining() === 0, 10_000)
  await rig.machine.idle()

  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  assert.equal(path[path.length - 1]!.text, "saw the reason")
  const failed = path.filter((e) => e.role === "tool_result").pop()!
  const payload = failed.payload as { [k: string]: JsonValue }
  assert.equal(payload["status"], "fault")
  assert.ok(Array.isArray(payload["parts"]) && (payload["parts"] as unknown[]).length >= 1, "diagnostic parts attached")
})

test("HostComputer resolves a caller-relative workspace before spawn", async () => {
  // The class: spawn resolves a relative program path against the child's
  // cwd, not ours — so a relative workspace once made the spooled program
  // path unreachable (ENOENT) the moment cwd applied.
  const absolute = await mkdtemp(join(tmpdir(), "berry-relws-"))
  const computer = new HostComputer({
    workspace: relative(process.cwd(), absolute),
    stopGraceMs: 500,
  })
  const pid = encodeProcessId(headNameFrom("main"), blockIdFromText(`sha256:${"0".repeat(64)}`))
  const controller = new AbortController()
  const proc = await computer.exec(pid, new TextEncoder().encode("#!/bin/sh\npwd\n"), [], controller.signal)
  await proc.closeStdin()
  let out = ""
  let exit: number | null | undefined
  for await (const event of proc.events(controller.signal)) {
    if (event.kind === "stdout") out += new TextDecoder().decode(event.bytes)
    if (event.kind === "exit") exit = event.code
  }
  assert.equal(exit, 0)
  assert.equal(out.trim(), absolute)
})

/** Media types of every blob reachable from the path's payloads, one
 * process-record hop included — the delivered-artifact truth, read from the
 * store, never from the model's own call input. */
const deliveredBlobTypes = async (rig: ReturnType<typeof makeRig>, tip: string): Promise<readonly string[]> => {
  const types: string[] = []
  const seen = new Set<string>()
  const scan = async (payload: unknown): Promise<void> => {
    for (const match of JSON.stringify(payload).matchAll(/sha256:[0-9a-f]{64}/g)) {
      const id = match[0]
      if (seen.has(id)) continue
      seen.add(id)
      const block = await rig.machine.block(blockIdFromText(id))
      if (block === undefined) continue
      if (block.type === "blob") {
        const media = (block.payload as { mediaType?: unknown })["mediaType"]
        if (typeof media === "string") types.push(media)
      } else if (block.type === "process") {
        await scan(block.payload)
      }
    }
  }
  for (const entry of await walkPath(rig.records, blockIdFromText(tip))) await scan(entry.payload)
  // The queue is part of the truth: an accepted delivery not yet landed
  // still carries its artifact (§4) — the same law the page read follows.
  for (const head of await rig.machine.heads()) {
    for (const id of head.inputQueue) {
      const queued = await rig.machine.block(id)
      if (queued !== undefined) await scan(queued.payload)
    }
  }
  return types
}

/** The delivered artifact's blob id, as the model sees it: the block part
 * of a process record standing in the window. */
const findHtmlBlob = (ctx: import("../../ports/llm.ts").LlmContext): string | undefined => {
  const match = /"part":\{"kind":"block","block":"(sha256:[0-9a-f]{64})"\}/.exec(JSON.stringify(ctx.messages))
  return match?.[1]
}

const findProcessId = (ctx: import("../../ports/llm.ts").LlmContext): string => {
  for (const message of ctx.messages) {
    if (message.role !== "tool_result") continue
    const rendered = JSON.stringify(message.rendered)
    const match = /process:v1:[A-Za-z0-9._/-]+:[0-9a-f]{64}/.exec(rendered)
    if (match !== null) return match[0]
  }
  throw new Error("no ProcessId visible in context")
}

/** The first delivered process record's own BlockId, as the model sees it:
 * a structured part whose view is a process payload. */
const findProcessBlock = (ctx: import("../../ports/llm.ts").LlmContext): string | undefined => {
  for (const message of ctx.messages) {
    if (message.role !== "user" && message.role !== "assistant") continue
    for (const part of message.parts) {
      if (part.kind !== "structured") continue
      const view = part.view as { [k: string]: unknown }
      if (view["type"] === "process") return part.block
    }
  }
  return undefined
}

test("sys_exec fields folded into `at` unfold: the args reach the launched program", async () => {
  // The live tape's first exec shape: { at: { block, args, stream } } drew
  // block_address_invalid with a Head-IPC mend, and the model unwound one
  // key per fault. The folded fields are the tool's own — they unfold.
  const llm = new ScriptedLlm([
    turn([
      say('#!/bin/sh\necho "arg:$1"\n'),
      call("sys_ref", { name: "program/args" }),
      call("sys_exec", { at: { ref: "program/args", args: ["boom"] } }),
    ]),
    turn([say("saw the argument")], contextHas("arg:boom")),
  ])
  const rig = makeRig(llm, await makeComputer())
  await rig.machine.start(testSeed())

  await rig.machine.submit(MAIN, "run the args program")
  await waitFor(async () => llm.remaining() === 0, 10_000)
  await rig.machine.idle()

  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  assert.equal(path[path.length - 1]!.text, "saw the argument")
  // The ack taught the canonical form.
  assert.ok(
    llm.seen.some((ctx) => JSON.stringify(ctx.messages).includes("tool fields stand beside the address")),
    "the reading must state the canonical form",
  )
})

test("sys_exec at a process block faults with the record's story, and sys_ref states what got named", async () => {
  // The live tape's cascade: the model execed the stdout record of the
  // write that created its file (fault said only observed: process), then
  // named that record code/serve.mjs — the ack blessed the dead wiring —
  // and execed the name into the same wall before detouring through bash.
  const llm = new ScriptedLlm([
    turn([
      say("#!/bin/sh\necho one\n"),
      call("sys_ref", { name: "program/one" }),
      call("sys_exec", { at: { ref: "program/one" } }),
    ]),
    turn(
      (ctx) => [call("sys_exec", { at: { block: findProcessBlock(ctx)! } })],
      (ctx) => findProcessBlock(ctx) !== undefined,
    ),
    turn(
      (ctx) => [call("sys_ref", { name: "code/wrong", at: { block: findProcessBlock(ctx)! } })],
      contextHas("never program bytes"),
    ),
    turn([say("the nature is stated")], contextHas("(process stdout block)")),
  ])
  const rig = makeRig(llm, await makeComputer())
  await rig.machine.start(testSeed())

  await rig.machine.submit(MAIN, "exec the record")
  await waitFor(async () => llm.remaining() === 0, 15_000)
  await rig.machine.idle()

  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  assert.equal(path[path.length - 1]!.text, "the nature is stated")
  const fault = path
    .filter((e) => e.role === "tool_result" && JSON.stringify(e.payload).includes("sys_exec_target_invalid"))
    .pop()!
  const faultText = JSON.stringify(fault.payload)
  assert.match(faultText, /process block \((stdout|exit) record of process:v1:/)
  assert.match(faultText, /never program bytes/)
  assert.match(faultText, /import/)
})

test("a whole-stream artifact wears the media type its launch declared", async () => {
  // The class: every process-produced blob landed as application/octet-stream
  // — a page could never render live, an image never previewed. The launch
  // boundary declares the type (sys_exec mediaType / tool descriptor); the
  // sink never sniffs.
  const llm = new ScriptedLlm([
    turn([
      say('#!/bin/sh\ncat "$1"\n'),
      call("sys_ref", { name: "program/cat" }),
      call("sys_exec", {
        at: { ref: "program/cat" },
        args: ["page.html"],
        stream: "whole",
        mediaType: "text/html",
      }),
    ]),
    turn([say("typed artifact landed")], (ctx) => JSON.stringify(ctx.messages).includes('"text/html"')),
  ])
  const workspace = await mkdtemp(join(tmpdir(), "berry-ws-"))
  await writeFile(join(workspace, "page.html"), "<!doctype html><title>t</title>ok\n")
  const rig = makeRig(llm, new HostComputer({ workspace, stopGraceMs: 500 }))
  await rig.machine.start(testSeed())

  await rig.machine.submit(MAIN, "land the page as a typed blob")
  await waitFor(async () => llm.remaining() === 0, 10_000)
  await rig.machine.idle()

  const tip = (await rig.machine.head(MAIN))!.tip
  const path = await walkPath(rig.records, tip)
  assert.equal(path[path.length - 1]!.text, "typed artifact landed")
  // The truth is the stored descriptor, never the model's own call input.
  assert.ok((await deliveredBlobTypes(rig, tip)).includes("text/html"), "the landed blob must wear text/html")
})

test("a whole-stream tool with mediaTypeFrom lands the type its caller declared", async () => {
  // The live-tape class: import_file could not say text/html, so the model
  // hand-built a cat wrapper — six calls for one typed blob. The descriptor
  // now defers the declaration to the named input field of each call.
  const llm = new ScriptedLlm([
    turn([
      say('#!/bin/sh\ncat > /dev/null\ncat page.html\n'),
      call("sys_ref", { name: "code/imp" }),
      call("sys_bind", {
        key: "tools/imp",
        value: {
          description: "import a file",
          input: { type: "object" },
          stream: "whole",
          mediaTypeFrom: "mediaType",
        },
        at: { ref: "code/imp" },
      }),
    ]),
    turn([call("imp", { file: "page.html", mediaType: "text/html" })], contextHas("binding tools/imp set")),
    turn([say("typed import landed")], contextHas("imp")),
  ])
  const workspace = await mkdtemp(join(tmpdir(), "berry-ws-"))
  await writeFile(join(workspace, "page.html"), "<!doctype html><title>t</title>ok\n")
  const rig = makeRig(llm, new HostComputer({ workspace, stopGraceMs: 500 }))
  await rig.machine.start(testSeed())

  await rig.machine.submit(MAIN, "import the page typed")
  await waitFor(async () => llm.remaining() === 0, 10_000)
  await rig.machine.idle()

  const tip = (await rig.machine.head(MAIN))!.tip
  const path = await walkPath(rig.records, tip)
  assert.equal(path[path.length - 1]!.text, "typed import landed")
  assert.ok((await deliveredBlobTypes(rig, tip)).includes("text/html"), "mediaTypeFrom must type the artifact")
})

test("sys_exec refuses content bytes as a program with the world in view", async () => {
  // The live-tape class: an HTML blob spawned as sh — the launch acked,
  // the shell spat "Syntax error", and the model diagnosed from the corpse.
  const llm = new ScriptedLlm([
    turn([
      say('#!/bin/sh\ncat "$1"\n'),
      call("sys_ref", { name: "program/cat" }),
      call("sys_exec", { at: { ref: "program/cat" }, args: ["page.html"], stream: "whole", mediaType: "text/html" }),
    ]),
    // The typed CONTENT blob is delivered; exec it as a program.
    turn(
      (ctx) => [call("sys_exec", { at: { block: findHtmlBlob(ctx)! } })],
      (ctx) => findHtmlBlob(ctx) !== undefined,
    ),
    turn([say("taught, not spawned")], contextHas("landed CONTENT, not a program")),
  ])
  const workspace = await mkdtemp(join(tmpdir(), "berry-ws-"))
  await writeFile(join(workspace, "page.html"), "<!doctype html><title>t</title>ok\n")
  const rig = makeRig(llm, new HostComputer({ workspace, stopGraceMs: 500 }))
  await rig.machine.start(testSeed())

  await rig.machine.submit(MAIN, "exec the page")
  await waitFor(async () => llm.remaining() === 0, 10_000)
  await rig.machine.idle()

  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  assert.equal(path[path.length - 1]!.text, "taught, not spawned")
  const fault = path.filter((e) => e.role === "tool_result" && JSON.stringify(e.payload).includes("sys_exec_target_invalid")).pop()!
  assert.match(JSON.stringify(fault.payload), /text\/html blob/)
})

test("a Computer-backed tool call outliving its budget detaches into a leashed daemon", async () => {
  // The live tape's terminal shape: `node serve.mjs &` inside a one-shot
  // bash tool held the pipes, the call hung with no budget, and only a
  // human SIGTERM ended it — the intended daemon died with the wait.
  const llm = new ScriptedLlm([
    turn([
      say("#!/bin/sh\ncat > /dev/null\necho tool-started\nexec sleep 30\n"),
      call("sys_ref", { name: "code/slow" }),
      call("sys_bind", {
        key: "tools/slow",
        value: { description: "start something slow", input: { type: "object" } },
        at: { ref: "code/slow" },
      }),
    ]),
    turn([call("slow", {})], contextHas("binding tools/slow set")),
    turn(
      (ctx) => [call("sys_stop", { process: findProcessId(ctx) })],
      contextHas("detached and stays leashed"),
    ),
    turn([say("leash closed")], contextHas("stopped")),
  ])
  const rig = makeRig(llm, await makeComputer(), undefined, undefined, { toolProcessBudgetMs: 300 })
  await rig.machine.start(testSeed())

  await rig.machine.submit(MAIN, "make and run the slow tool")
  await waitFor(async () => llm.remaining() === 0, 15_000)
  await rig.machine.idle()

  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  assert.equal(path[path.length - 1]!.text, "leash closed")
  const detachedResult = path
    .filter((e) => e.role === "tool_result" && JSON.stringify(e.payload).includes("detached"))
    .shift()!
  const payload = detachedResult.payload as { [k: string]: JsonValue }
  assert.equal(payload["status"], "ok")
  assert.equal(payload["detached"], true)
  assert.match(String(payload["process"]), /^process:v1:main:/)
})
