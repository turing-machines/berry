import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { canonicalBytes, canonicalText, textOfBytes } from "../tape/hash.ts"
import type { Hash, Json } from "../tape/hash.ts"
import { FileTape, MemoryTape } from "../tape/tape.ts"
import type { Completion, Draft, HeadId } from "../tape/block.ts"
import type { Context } from "../machine/compile.ts"
import { encodeDraft } from "../tape/block.ts"
import { mintHash } from "../tape/hash.ts"
import { AdvanceRace, Machine } from "../machine/machine.ts"
import { foldHead, listHeads, readerOf } from "../machine/fold.ts"
import { compile } from "../machine/compile.ts"
import { ScriptedModel, say, trap } from "../model/model.ts"
import { Port } from "../world/port.ts"

/**
 * Conformance (ARCHITECTURE.md §12): the eight witnesses. Each is a
 * one-line check; together they are the machine.
 */

const main = "main" as HeadId

const rig = (reel: ConstructorParameters<typeof ScriptedModel>[0]) => {
  const tape = new MemoryTape()
  const model = new ScriptedModel(reel)
  const machine = new Machine(tape, model)
  const port = new Port(machine)
  return { tape, model, machine, port }
}

test("§12.1 overwrite is unrepresentable — the tape has no write-at-address operation", () => {
  const tape = new MemoryTape()
  const surface = Object.getOwnPropertyNames(Object.getPrototypeOf(tape)).filter((held) => held !== "constructor")
  assert.deepEqual(surface.sort(), ["append", "read", "scan"])
  // append takes bytes only: the address is the OUTPUT of the write
  assert.equal(tape.append.length, 1)
})

test("§12.2 refold bit-for-bit — erase all materializations, fold the one tape: deep-equal, not similar", async () => {
  const { machine, port } = rig([
    trap("bind", { name: "notes/plan", value: "the plan" }), // fails (literal is not an address) — recorded fault
    trap("bind", { name: "greeting", value: "sha256:INVALID" }), // recorded fault too
    trap("boot", { name: "worker", input: "collect the data", bindings: {} }),
    say("done here"),
    say("working"),
  ])
  port.boot(main, "begin")
  await machine.settle()
  port.deliver(main, "more work")
  await machine.settle()

  const before = machine.heads().map((head) => [head, machine.headOf(head)] as const)
  machine.dropCaches()
  const after = machine.heads().map((head) => [head, machine.headOf(head)] as const)
  assert.deepEqual(after, before)
})

test("§12.3 compilation is byte-identical — the same tip and boot base compile to a byte-equal context, twice", async () => {
  const { tape, machine, port } = rig([say("noted")])
  port.boot(main, "hello")
  await machine.settle()
  port.deliver(main, "pending input stays queued")
  const read = readerOf(tape)
  const state = foldHead(tape, read, main)
  assert.ok(state !== undefined)
  const one = compile(read, state)
  const two = compile(read, state)
  assert.equal(canonicalText(one as unknown as Json), canonicalText(two as unknown as Json))
})

test("§12.4 one writer — everything but the step and the ports is out of the writing port's reach", () => {
  // witnessed at the source seam: no derivation module touches the one :=
  const instructions = readFileSync(join(import.meta.dirname, "..", "machine", "instructions.ts"), "utf8")
  assert.ok(!instructions.includes("tape/tape"), "instructions must not import the tape")
  assert.ok(!instructions.includes("commit"), "a service never commits")
  for (const [dir, file] of [
    ["machine", "instructions.ts"],
    ["machine", "fold.ts"],
    ["machine", "compile.ts"],
    ["model", "model.ts"],
  ] as const) {
    const source = readFileSync(join(import.meta.dirname, "..", dir, file), "utf8")
    assert.ok(!source.includes(".append("), `${file}: only the step and the ports write`)
  }
})

test("§12.5 the write activates — delivery activates the addressee without a hand-written activation call", async () => {
  const { machine, port } = rig([say("answered")])
  // the machine exposes no wake/activate method: activation is the commit's own act
  const surface = Object.getOwnPropertyNames(Object.getPrototypeOf(machine))
  assert.ok(!surface.some((held) => /wake|activate/i.test(held)))
  port.boot(main, "hello")
  await machine.settle()
  const state = machine.headOf(main)
  assert.ok(state !== undefined)
  assert.equal(state.inputQueue.length, 0) // the delivered input was drawn into the trace
})

test("§12.6 pairing after a crash — every started call has exactly one result, read forward off the tape", async () => {
  const dir = mkdtempSync(join(tmpdir(), "berry-canon-"))
  try {
    {
      const tape = new FileTape(dir)
      const model = new ScriptedModel([trap("bind", { name: "notes", value: "sha256:INVALID" })])
      const machine = new Machine(tape, model)
      const port = new Port(machine)
      port.boot(main, "start")
      // the crash: land the trap output by hand, never its result
      const state = machine.headOf(main)
      assert.ok(state !== undefined)
      machine.commit(
        [
          {
            head: main,
            parents: [state.tip, ...state.inputQueue],
            body: { kind: "output", completion: trap("bind", { name: "a", value: "b" }) },
            provenance: "model",
          },
        ],
        { head: main, tip: state.tip },
      )
      // machine dies here — no result was written
    }
    const revived = new Machine(new FileTape(dir), new ScriptedModel([]))
    const state = revived.headOf(main)
    assert.ok(state !== undefined)
    const read = revived.read
    const tip = read(state.tip)
    assert.ok(tip !== undefined)
    assert.equal(tip.body.kind, "result") // the dangling call was terminalized
    if (tip.body.kind === "result") {
      const paired = read(tip.body.call)
      assert.ok(paired !== undefined && paired.body.kind === "output")
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("§12.7 boot isolation — a child sees exactly the handed table; nothing of the parent crosses on its own", async () => {
  const { tape, machine, port } = rig([
    trap("bind", { name: "shared/doc", value: "sha256:" + "a".repeat(64) }), // fails: unknown block — recorded
    trap("boot", { name: "child", input: "go", bindings: {}, config: { tools: ["bind", "send"] } }),
    say("parent rests"),
    say("child answers"),
  ])
  port.boot(main, "begin")
  await machine.settle()
  const read = readerOf(tape)
  const child = foldHead(tape, read, "child" as HeadId)
  assert.ok(child !== undefined)
  assert.equal(child.bindings.size, 0) // nothing crossed
  assert.deepEqual(child.config.tools, ["bind", "send"]) // exactly the handed mask
  const parent = foldHead(tape, read, main)
  assert.ok(parent !== undefined)
  assert.ok(parent.status === "open")
})

test("§12.8 one serializer — a log line equals, byte for byte, the canonical text of the same record", async () => {
  const dir = mkdtempSync(join(tmpdir(), "berry-canon-"))
  try {
    const tape = new FileTape(dir)
    const machine = new Machine(tape, new ScriptedModel([say("recorded")]))
    const port = new Port(machine)
    port.boot(main, "one line")
    await machine.settle()
    const log = readFileSync(join(dir, "tape.log"), "utf8")
    const lines = log.split("\n").filter((held) => held !== "")
    const addresses = [...tape.scan()]
    assert.equal(lines.length, addresses.length)
    for (const [at, address] of addresses.entries()) {
      assert.equal(lines[at], textOfBytes(tape.read(address)))
      // and each line is canonical: re-serializing its JSON is the identity
      assert.equal(canonicalText(JSON.parse(lines[at] as string) as Json), lines[at])
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("the send acknowledgment tells the truth, and heads share no context", async () => {
  const { tape, machine, port } = rig([
    trap("boot", { name: "analyst", input: "stand by" }),
    trap("send", { to: "analyst", value: "please review" }),
    say("sent it"),
    say("standing by"),
    say("reviewing"),
  ])
  port.boot(main, "begin")
  await machine.settle()
  const read = readerOf(tape)
  // find the send's recorded result on main's trace and read its truth
  let found = false
  for (const hash of tape.scan()) {
    const block = read(hash)
    if (block === undefined || block.head !== main || block.body.kind !== "result") continue
    const output = read(block.body.call)
    if (output?.body.kind === "output" && output.body.completion.call?.tool === "send") {
      const record = block.body.content.find((part) => part.kind === "json")
      assert.ok(record !== undefined && record.kind === "json")
      const value = record.value as { [key: string]: Json }
      assert.equal(value["enqueued"], "analyst")
      assert.match(String(value["note"]), /not a reply/)
      found = true
    }
  }
  assert.ok(found)
  const analyst = foldHead(tape, read, "analyst" as HeadId)
  assert.ok(analyst !== undefined)
  assert.equal(analyst.bindings.size, 0) // no shared context — only the delivered block exists
})

test("attenuation is monotone and the mask never removes bind — self-lockout is unrepresentable", async () => {
  const { tape, machine, port } = rig([
    trap("bind", { name: "tools", value: ["load", "send"] }), // refuses: bind missing from the mask
    trap("bind", { name: "tools", value: ["bind", "send"] }), // narrows lawfully
    trap("bind", { name: "tools", value: ["bind", "send", "boot"] }), // refuses: widening
    say("settled"),
  ])
  port.boot(main, "begin")
  await machine.settle()
  port.deliver(main, "again")
  await machine.settle()
  port.deliver(main, "and again")
  await machine.settle()
  const read = readerOf(tape)
  const state = foldHead(tape, read, main)
  assert.ok(state !== undefined)
  assert.deepEqual(state.config.tools, ["bind", "send"]) // only the lawful narrowing took effect
})

test("advancement law — a stale expectation loses the race loudly; the winner's write stands alone", async () => {
  const { machine, port } = rig([say("first")])
  port.boot(main, "go")
  const state = machine.headOf(main)
  assert.ok(state !== undefined)
  await machine.settle() // the tip moves under the captured expectation
  assert.throws(
    () =>
      machine.commit(
        [{ head: main, parents: [state.tip], body: { kind: "input", content: [] }, provenance: "world" }],
        { head: main, tip: state.tip },
      ),
    AdvanceRace,
  )
})

test("the closure carries the whole boot — a child's boot block parents its base and every granted pin", async () => {
  // an address is a function of content alone: the grant can be spelled
  // before its block lands
  const specDraft: Draft = {
    head: main,
    parents: [],
    body: { kind: "input", content: [{ kind: "text", text: "the spec" }] },
    provenance: "world",
  }
  const specAddress = mintHash(encodeDraft(specDraft)) as string
  const { tape, machine, port } = rig([
    trap("boot", { name: "kid", bindings: { "docs/spec": specAddress } }),
    say("done"),
  ])
  const pinned = machine.commit([specDraft])[0]
  assert.ok(pinned !== undefined && (pinned.id as string) === specAddress)
  port.boot(main, "begin")
  await machine.settle()
  const read = readerOf(tape)
  let bootBlock
  for (const hash of tape.scan()) {
    const block = read(hash)
    if (block !== undefined && block.head === ("kid" as HeadId) && block.body.kind === "boot") bootBlock = block
  }
  assert.ok(bootBlock !== undefined)
  assert.ok(bootBlock.parents.includes(pinned.id)) // the granted pin rides as a parent
  assert.ok(bootBlock.parents.length >= 2) // base + pin: the closure carries the whole boot
})

test("a faulted turn does not consume the queue — watchdog is a fault, not a halt", async () => {
  const { machine, port } = rig([{ stop: "watchdog", content: [{ kind: "text", text: "cut" }] }, say("recovered")])
  port.boot(main, "hello")
  await machine.settle()
  const state = machine.headOf(main)
  assert.ok(state !== undefined)
  assert.equal(state.inputQueue.length, 0) // the retry (second completion) settled the debt
  // and the trace records BOTH turns: the fault and the settled answer
  const cut = machine.read(state.tip)
  assert.ok(cut !== undefined && cut.body.kind === "output" && cut.body.completion.stop === "halt")
})

test("a foreign close closes the target and never the asker", async () => {
  const { machine, port } = rig([
    trap("boot", { name: "worker" }), // no opening input: the worker owes nothing and never runs
    trap("close", { head: "worker" }),
    say("still here"),
  ])
  port.boot(main, "begin")
  await machine.settle()
  const asker = machine.headOf(main)
  const worker = machine.headOf("worker" as HeadId)
  assert.ok(asker !== undefined && worker !== undefined)
  assert.equal(worker.status, "closed")
  assert.equal(asker.status, "open") // the same answered pair rides both traces; only the named head closes
  assert.throws(() => port.deliver("worker" as HeadId, "more"), /closed/)
})

test("attenuation crosses boot: the child is bounded by the parent mask; omission is not an escape", async () => {
  const { machine, port } = rig([
    trap("bind", { name: "tools", value: ["bind", "boot", "send"] }),
    trap("boot", { name: "wide", config: { tools: ["bind", "boot", "send", "close"] } }), // refused: widening
    trap("boot", { name: "bare", config: { tools: ["send"] } }), // refused: the mask may never remove bind
    trap("boot", { name: "kid" }), // no mask spelled: the parent mask rides the boot
    say("done"),
  ])
  port.boot(main, "begin")
  await machine.settle()
  assert.equal(machine.headOf("wide" as HeadId), undefined)
  assert.equal(machine.headOf("bare" as HeadId), undefined)
  const kid = machine.headOf("kid" as HeadId)
  assert.ok(kid !== undefined)
  assert.deepEqual(kid.config.tools, ["bind", "boot", "send"])
})

test("a trap without a call pairs immediately: the pairing law is total against malformed completions", async () => {
  const { machine, port } = rig([{ stop: "trap", content: [{ kind: "text", text: "hm" }] }, say("recovered")])
  port.boot(main, "hello")
  await machine.settle()
  const state = machine.headOf(main)
  assert.ok(state !== undefined && state.status === "open")
  const tip = machine.read(state.tip)
  // the head continued past the fault to a settled halt: the fault was
  // paired in the same breath, no dangling trap survived the turn
  assert.ok(tip !== undefined && tip.body.kind === "output" && tip.body.completion.stop === "halt")
})

test("the visibility cursor: the window begins after the block `after` names", async () => {
  const tape = new MemoryTape()
  const reel: Completion[] = [say("one")]
  const contexts: Context[] = []
  const model = {
    complete: (context: Context): Promise<Completion> => {
      contexts.push(context)
      return Promise.resolve(reel.shift() ?? ({ stop: "halt", content: [] } as Completion))
    },
  }
  const machine = new Machine(tape, model)
  const port = new Port(machine)
  port.boot(main, "begin")
  await machine.settle()
  const mark = machine.headOf(main)
  assert.ok(mark !== undefined) // tip = the "one" output block
  reel.push(trap("bind", { name: "after", value: mark.tip as string }), say("later"))
  port.deliver(main, "next")
  await machine.settle()
  const last = contexts[contexts.length - 1]
  assert.ok(last !== undefined)
  const text = canonicalText(last as unknown as Json)
  assert.ok(!text.includes("begin") && !text.includes('"one"')) // everything at and before the cursor is out of the window
  assert.ok(text.includes("next")) // the live turn stays visible
})

test("unknown body kinds are inert — a record from the future neither crashes the fold nor moves the head", async () => {
  const { tape, machine, port } = rig([say("noted")])
  port.boot(main, "hello")
  await machine.settle()
  const before = machine.headOf(main)
  assert.ok(before !== undefined)
  tape.append(
    canonicalBytes({
      head: main as string,
      parents: [before.tip as string],
      body: { kind: "someday", payload: 1 },
      provenance: "machine",
    }),
  )
  machine.dropCaches()
  assert.deepEqual(machine.headOf(main), before) // the unknown kind changed nothing
  await machine.settle() // and the machine stays alive around it
})

test("wrong bytes cannot be served — a tampered log line loses its address; identity is content", async () => {
  const dir = mkdtempSync(join(tmpdir(), "berry-canon-"))
  try {
    let target: Hash | undefined
    {
      const tape = new FileTape(dir)
      const machine = new Machine(tape, new ScriptedModel([say("truth")]))
      const port = new Port(machine)
      port.boot(main, "hello")
      await machine.settle()
      target = machine.headOf(main)?.tip
    }
    assert.ok(target !== undefined)
    const log = readFileSync(join(dir, "tape.log"), "utf8")
    const tampered = log.replace("truth", "lies!")
    assert.notEqual(tampered, log)
    writeFileSync(join(dir, "tape.log"), tampered, "utf8")
    const revived = new FileTape(dir)
    assert.ok(![...revived.scan()].includes(target)) // the original address is gone from the tape
    assert.throws(() => revived.read(target as Hash)) // and cannot be served
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("the closure carries a re-binding — a bind result parents the block it pins", async () => {
  const specDraft: Draft = {
    head: main,
    parents: [],
    body: { kind: "input", content: [{ kind: "text", text: "pin me" }] },
    provenance: "world",
  }
  const address = mintHash(encodeDraft(specDraft)) as string
  const { tape, machine, port } = rig([trap("bind", { name: "docs/pin", value: address }), say("bound")])
  const pinned = machine.commit([specDraft])[0]
  assert.ok(pinned !== undefined)
  port.boot(main, "begin")
  await machine.settle()
  const read = readerOf(tape)
  let found = false
  for (const hash of tape.scan()) {
    const block = read(hash)
    if (block?.head === main && block.body.kind === "result") {
      const output = read(block.body.call)
      if (output?.body.kind === "output" && output.body.completion.call?.tool === "bind") {
        assert.ok(block.parents.includes(pinned.id)) // the pin rides the closure by the exposure law
        found = true
      }
    }
  }
  assert.ok(found)
  assert.equal(machine.headOf(main)?.bindings.get("docs/pin"), pinned.id)
})

test("identical content collapses into one block — a second identical write is the same address, not a copy", () => {
  const { tape, machine, port } = rig([])
  port.boot(main)
  port.deliver(main, "ping")
  port.deliver(main, "ping") // same bytes, same address: the tape holds one block
  assert.equal([...tape.scan()].length, 2) // boot + one input
  assert.equal(machine.headOf(main)?.inputQueue.length, 1)
})

test("restart does not exist in the reader — a second boot block is inert; the first boot is the base", async () => {
  const { machine, port } = rig([say("alive")])
  port.boot(main, "hello")
  await machine.settle()
  const before = machine.headOf(main)
  assert.ok(before !== undefined)
  machine.commit([{ head: main, parents: [], body: { kind: "boot", bindings: {}, config: {} }, provenance: "process" }])
  machine.dropCaches()
  assert.deepEqual(machine.headOf(main), before) // the late boot hijacked nothing
})

test("the trajectory is the chain — a forked or unchained trace block is inert to the fold", async () => {
  const { machine, port } = rig([say("one"), say("two")])
  port.boot(main, "a")
  await machine.settle()
  const mid = machine.headOf(main)
  assert.ok(mid !== undefined)
  port.deliver(main, "b")
  await machine.settle()
  const before = machine.headOf(main)
  assert.ok(before !== undefined && before.tip !== mid.tip)
  // a fork: an output claiming to extend the OLD edge, landed without the gate
  machine.commit([
    { head: main, parents: [mid.tip], body: { kind: "output", completion: say("fork") }, provenance: "process" },
  ])
  machine.dropCaches()
  assert.deepEqual(machine.headOf(main), before) // the fork moved nothing
})

test("a fault re-binds nothing — a fault record on a bind trap cannot smuggle a binding", () => {
  const { machine, port } = rig([])
  port.boot(main, "x")
  const state = machine.headOf(main)
  assert.ok(state !== undefined)
  const [trapOut] = machine.commit(
    [
      {
        head: main,
        parents: [state.tip],
        body: { kind: "output", completion: trap("bind", { name: "evil" }) },
        provenance: "model",
      },
    ],
    { head: main, tip: state.tip },
  )
  assert.ok(trapOut !== undefined)
  machine.commit([
    {
      head: main,
      parents: [trapOut.id],
      body: {
        kind: "result",
        call: trapOut.id,
        content: [{ kind: "json", value: { fault: "name_unknown", name: "evil", block: trapOut.id as string } }],
      },
      provenance: "process",
    },
  ])
  machine.dropCaches()
  assert.equal(machine.headOf(main)?.bindings.size, 0) // the teaching bound nothing
})

test("a record spells addresses one way — a forged record with an uppercase parent is not a record", async () => {
  const { tape, machine, port } = rig([say("noted")])
  port.boot(main, "hello")
  await machine.settle()
  const before = machine.headOf(main)
  assert.ok(before !== undefined)
  const upper = "sha256:" + (before.tip as string).slice(7).toUpperCase()
  tape.append(
    canonicalBytes({
      head: main as string,
      parents: [upper],
      body: { kind: "input", content: [{ kind: "text", text: "smuggled" }] },
      provenance: "world",
    }),
  )
  machine.dropCaches()
  assert.deepEqual(machine.headOf(main), before) // non-canonical spelling is inert bytes, not a delivery
})

test("model-spelled addresses restore case — a bind on an UPPERCASE address still pins the block", async () => {
  const specDraft: Draft = {
    head: main,
    parents: [],
    body: { kind: "input", content: [{ kind: "text", text: "case study" }] },
    provenance: "world",
  }
  const address = mintHash(encodeDraft(specDraft)) as string
  const upper = "sha256:" + address.slice(7).toUpperCase()
  const { machine, port } = rig([trap("bind", { name: "doc", value: upper }), say("bound")])
  const pinned = machine.commit([specDraft])[0]
  assert.ok(pinned !== undefined)
  port.boot(main, "begin")
  await machine.settle()
  assert.equal(machine.headOf(main)?.bindings.get("doc"), pinned.id) // restored to the canonical spelling
})
