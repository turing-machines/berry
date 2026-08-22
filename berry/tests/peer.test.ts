import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AddressInfo } from "node:net"
import { MemoryBlobStore, MemoryTape } from "../adapters/memory-storage.ts"
import { Processor } from "../processor/processor.ts"
import { writeRegister } from "../processor/registers.ts"
import type { Dispatcher } from "../processor/policy.ts"
import type { BlockReader } from "../tape/closure.ts"
import type { Handler } from "../processor/handler.ts"
import { TRAP_TABLE } from "../processor/instructions.ts"
import { Port } from "../world/port.ts"
import { ScriptedModel, say, trap } from "../adapters/scripted-model.ts"
import { WatchableTape } from "../tape/watch.ts"
import { serve } from "../server/server.ts"
import type { Draft } from "../tape/block.ts"
import { draftOf, idOf } from "../tape/block.ts"
import { descriptorOf } from "../tape/blob-store.ts"
import { addressOf } from "../tape/hash.ts"
import { readTree, treeOf } from "../world/tree.ts"
import { decodeBundle } from "../tape/bundle.ts"
import { DELIVER_TOOL, peerDeliver, peerIdentity, peerReply, peerMessage, pullMail, readRoster, inReplyToOf, rosterOf, rosterTree, senderOf, writeRoster } from "../world/peer.ts"
import type { MailPage } from "../server/wire.ts"
import { signedDraft } from "../tape/sign.ts"
import { encodeBundle } from "../tape/bundle.ts"
import type { TracePage } from "../server/wire.ts"

/**
 * Peers (§8), the second half: the ROSTER as data beside the tape, the
 * WORD that names its sender, and DELIVER — the port's act on another
 * machine's tape, a world tool of its own.
 */

/** A machine with an endpoint, configuring the table its blob store helps build — two
 * of these make a federation on loopback; `placed` captures what the
 * endpoint put in the workspace, and as what. */
const machine = (
  reel: ConstructorParameters<typeof ScriptedModel>[0],
  tableOf: (own: Readonly<{ bytes: MemoryBlobStore }>) => Readonly<{ [tool: string]: Handler }>,
  peers: readonly string[],
  reply?: (own: Readonly<{ bytes: MemoryBlobStore; read: BlockReader }>) => Dispatcher,
) => {
  const tape = new WatchableTape(new MemoryTape())
  const bytes = new MemoryBlobStore()
  // the return program on the one seam: the spine runs when it has work; idle, the reply may commit
  const read: BlockReader = (hash) => processor.read(hash)
  const idle = reply?.({ bytes, read })
  const processor: Processor = new Processor(
    tape,
    new ScriptedModel(reel),
    tableOf({ bytes }),
    idle === undefined ? {} : { dispatch: (state) => (processor.runnable(state.chain) ? { run: { chain: state.chain, registers: state.registers } } : idle(state)) },
  )
  const port = new Port(processor)
  const placed: { name: string; bytes: Uint8Array }[] = []
  const roster = () => Object.fromEntries(peers.map((name) => [name, {}]))
  const server = serve({ processor, port, tape, bytes, model: "scripted", machineId: "line", roster, computer: { writeFile: (name, held) => placed.push({ name, bytes: held }) } })
  return new Promise<{ base: string; close: () => void; processor: Processor; port: Port; bytes: MemoryBlobStore; placed: typeof placed }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const at = server.address() as AddressInfo
      resolve({ base: `http://127.0.0.1:${at.port}`, close: () => server.close(), processor, port, bytes, placed })
    })
  })
}

const until = async <T>(read: () => Promise<T | undefined>): Promise<T> => {
  const deadline = Date.now() + 5000
  for (;;) {
    const held = await read()
    if (held !== undefined) return held
    if (Date.now() > deadline) throw new Error("test deadline: the condition never held")
    await new Promise((tick) => setTimeout(tick, 25))
  }
}

const pageOf = async (base: string): Promise<TracePage> => (await (await fetch(`${base}/trace`)).json()) as TracePage

test("the roster is data beside the tape — absent is empty, a written roster reads back, a mistyped name refuses loudly, and it commits as a tree named by the machines", () => {
  const dir = mkdtempSync(join(tmpdir(), "berry-roster-"))
  try {
    assert.deepEqual(readRoster(dir), {})
    const alice = peerIdentity(mkdtempSync(join(tmpdir(), "berry-alice-"))).name
    const bob = peerIdentity(mkdtempSync(join(tmpdir(), "berry-bob-"))).name
    // a name with a place, and one behind a wall — known, unreachable
    writeRoster(dir, { [alice]: { url: "http://alice.local:8787/", note: "the laptop" }, [bob]: {} })
    const roster = readRoster(dir)
    assert.deepEqual(roster, { [alice]: { url: "http://alice.local:8787", note: "the laptop" }, [bob]: {} })
    // the partition: children named by the machines, each leaf the entry
    const { root, drafts } = rosterTree(roster)
    const tape = new MemoryTape()
    const processor = new Processor(tape, new ScriptedModel([]))
    new Port(processor).commit(drafts)
    const tree = readTree(processor.read, root)
    assert.deepEqual(Object.keys(tree).sort(), [alice, bob].sort())
    assert.deepEqual(JSON.parse(tree[alice] as string), { url: "http://alice.local:8787", note: "the laptop" })
    // a malformed roster refuses at power-on — a mistyped name would stay silently deaf
    writeFileSync(join(dir, "peers.json"), JSON.stringify({ "ed25519:nope": {} }), "utf8")
    assert.throws(() => readRoster(dir), /not a machine's name/)
    writeFileSync(join(dir, "peers.json"), JSON.stringify({ [alice]: { url: "alice.local" } }), "utf8")
    assert.throws(() => readRoster(dir), /no usable url/)
    writeFileSync(join(dir, "peers.json"), "{", "utf8")
    assert.throws(() => readRoster(dir), /not JSON/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("the roster is read live — a machine introduced while the endpoint stands is admitted at once, the reader follows the file's mtime, and a torn file keeps the last good reading", async () => {
  const dir = mkdtempSync(join(tmpdir(), "berry-roster-"))
  const keyDir = mkdtempSync(join(tmpdir(), "berry-key-"))
  let closeServer: (() => void) | undefined
  try {
    const identity = peerIdentity(keyDir)
    // the reader: empty, then the file appears, then it changes, then it tears
    const roster = rosterOf(dir)
    assert.deepEqual(roster(), {})
    await new Promise((tick) => setTimeout(tick, 20)) // mtime resolution
    writeRoster(dir, { [identity.name]: { url: "http://one.local" } })
    assert.deepEqual(roster(), { [identity.name]: { url: "http://one.local" } })
    await new Promise((tick) => setTimeout(tick, 20))
    writeRoster(dir, { [identity.name]: { url: "http://two.local" } })
    assert.equal(roster()[identity.name]?.url, "http://two.local")
    await new Promise((tick) => setTimeout(tick, 20))
    writeFileSync(join(dir, "peers.json"), "{ torn", "utf8")
    assert.equal(roster()[identity.name]?.url, "http://two.local") // the last good reading stands
    // the endpoint: a name added after the endpoint opened is admitted without a restart
    const known: { [name: string]: {} } = {}
    const far = await machine([say("heard")], () => TRAP_TABLE, [], undefined)
    closeServer = far.close
    const target = serve({
      processor: far.processor,
      port: far.port,
      tape: new WatchableTape(new MemoryTape()),
      bytes: new MemoryBlobStore(),
      model: "scripted",
      machineId: "line",
      roster: () => known,
    })
    void target
    const message = peerMessage(identity.name, [{ kind: "text", text: "hello" }])
    const bundle = await encodeBundle([message, signedDraft(identity.sign(idOf(message)), "process")])
    // the far fixture's own endpoint reads an EMPTY roster (peers: []) — use a fresh endpoint over the same machine with the live map
    const live = await new Promise<string>((resolve) => {
      target.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(target.address() as AddressInfo).port}`))
    })
    try {
      const refused = await fetch(`${live}/closure`, { method: "POST", body: bundle })
      assert.equal(refused.status, 403)
      known[identity.name] = {} // the operator introduces the machine — no restart
      const admitted = await fetch(`${live}/closure`, { method: "POST", body: bundle })
      assert.equal(admitted.status, 201)
    } finally {
      target.close()
    }
  } finally {
    closeServer?.()
    rmSync(dir, { recursive: true, force: true })
    rmSync(keyDir, { recursive: true, force: true })
  }
})

test("a peer's message names its sender — the leading json part writes the name, and a message without one has no sender", () => {
  const name = peerIdentity(mkdtempSync(join(tmpdir(), "berry-sender-"))).name
  const message = peerMessage(name, [{ kind: "text", text: "hello" }])
  assert.equal(message.provenance, "process")
  assert.deepEqual(message.body.kind === "input" ? message.body.content : [], [{ kind: "json", value: { peer: name } }, { kind: "text", text: "hello" }])
  assert.equal(senderOf(message.body), name)
  assert.equal(senderOf(draftOf({ kind: "input", content: [{ kind: "text", text: "nameless" }] }, "process").body), undefined)
  assert.equal(senderOf(draftOf({ kind: "input", content: [{ kind: "json", value: { peer: "not-a-name" } }] }, "process").body), undefined)
  assert.equal(senderOf(draftOf({ kind: "data", content: [{ kind: "json", value: { peer: name } }] }, "process").body), undefined)
})

test("deliver to a machine — the message commits on the far tape wearing the sender's name, led by the far tip, and the far machine answers; the ack is the result", async () => {
  const nearDir = mkdtempSync(join(tmpdir(), "berry-near-"))
  const farDir = mkdtempSync(join(tmpdir(), "berry-far-"))
  let closeNear: (() => void) | undefined
  let closeFar: (() => void) | undefined
  try {
    const near = peerIdentity(nearDir)
    const farIdentity = peerIdentity(farDir)
    // the far machine knows the near one (its endpoint admits the name) and
    // has already spoken once, so the message must lead with ITS tip
    const far = await machine([say("first word"), say("heard you")], () => TRAP_TABLE, [near.name])
    closeFar = far.close
    far.port.deliver("warm up")
    const farPage = await until(async () => {
      const held = await pageOf(far.base)
      return held.trace.some((block) => block.body.kind === "output") ? held : undefined
    })
    // the near machine's roster knows the far one's place; its model
    // delivers an input by name and idles
    assert.equal(DELIVER_TOOL.name, "deliver")
    const nearMachine = await machine(
      [trap("deliver", { to: farIdentity.name, input: "hello over the wire" }), say("posted, idling")],
      ({ bytes }) => ({ ...TRAP_TABLE, [DELIVER_TOOL.name]: peerDeliver({ identity: near, roster: () => ({ [farIdentity.name]: { url: far.base } }), bytes }) }),
      [],
    )
    closeNear = nearMachine.close
    nearMachine.port.deliver("tell the other machine hello")
    const nearPage = await until(async () => {
      const held = await pageOf(nearMachine.base)
      return held.trace.filter((block) => block.body.kind === "output").length === 2 ? held : undefined
    })
    // the ack: the result writes the far address of the message
    const ack = nearPage.trace.find((block) => block.body.kind === "result")
    assert.ok(ack !== undefined && ack.body.kind === "result")
    const written = ack.body.content[0]
    assert.ok(written?.kind === "json")
    const value = written.value as { posted: string; input: string }
    assert.equal(value.posted, farIdentity.name)
    // the far tape: the message committed wearing the sender's name, process
    // provenance, led by the far tip the sender saw — and the far
    // machine answered it
    const answered = await until(async () => {
      const held = await pageOf(far.base)
      return held.trace.filter((block) => block.body.kind === "output").length === 2 ? held : undefined
    })
    const message = answered.trace.find((block) => block.body.kind === "input" && block.id === value.input)
    assert.ok(message !== undefined && message.body.kind === "input")
    assert.equal(message.provenance, "process")
    assert.deepEqual(message.body.content, [{ kind: "json", value: { peer: near.name } }, { kind: "text", text: "hello over the wire" }])
    assert.equal(message.parents[0], farPage.tip) // the predecessor: the far tip as the sender saw it
    assert.match(JSON.stringify(answered.trace[answered.trace.length - 1]), /heard you/)
  } finally {
    closeNear?.()
    closeFar?.()
    rmSync(nearDir, { recursive: true, force: true })
    rmSync(farDir, { recursive: true, force: true })
  }
})

test("deliver states — a target that is no machine's name, missing words, an unknown name, a name without a place, an endpoint that refuses", async () => {
  const nearDir = mkdtempSync(join(tmpdir(), "berry-near-"))
  const strangerDir = mkdtempSync(join(tmpdir(), "berry-stranger-"))
  let closeFar: (() => void) | undefined
  let closeOwn: (() => void) | undefined
  try {
    const near = peerIdentity(nearDir)
    const stranger = peerIdentity(strangerDir).name
    const walled = peerIdentity(mkdtempSync(join(tmpdir(), "berry-walled-"))).name
    // a far endpoint that does NOT know the near machine
    const far = await machine([], () => TRAP_TABLE, [])
    closeFar = far.close
    const deaf = peerIdentity(mkdtempSync(join(tmpdir(), "berry-deaf-"))).name
    const deliver = peerDeliver({ identity: near, roster: () => ({ [walled]: {}, [deaf]: { url: far.base } }), bytes: new MemoryBlobStore(), budgetMs: 2000 })
    // a tape to resolve blocks against: one input stands on it (a trace record)
    const own = await machine([], () => TRAP_TABLE, [])
    closeOwn = own.close
    own.port.deliver("a word on the trace")
    const traced = own.processor.state().chain.inputQueue[0] as string
    const ctx = (args: unknown) => ({ read: own.processor.read, registers: own.processor.state().registers, args: args as never, call: "sha256:" + "0".repeat(64) }) as never
    const codeOf = (outcome: Awaited<ReturnType<Handler>>): string => {
      const part = outcome.content[0]
      return part?.kind === "json" ? String((part.value as { fault?: string }).fault) : "no-fault"
    }
    assert.equal(codeOf(await deliver(ctx({ to: "caller", input: "hi" }))), "deliver_target_missing") // a process is send's, not deliver's
    assert.equal(codeOf(await deliver(ctx({ input: "hi" }))), "deliver_target_missing")
    assert.equal(codeOf(await deliver(ctx({ to: deaf }))), "deliver_input_missing")
    assert.equal(codeOf(await deliver(ctx({ to: stranger, input: "hi" }))), "peer_unknown")
    assert.equal(codeOf(await deliver(ctx({ to: walled, input: "hi" }))), "peer_unreachable")
    assert.equal(codeOf(await deliver(ctx({ to: deaf, input: "hi" }))), "peer_refused") // the far endpoint knows no such machine
    // what travels is stored material, resolved by the one addressing law
    assert.equal(codeOf(await deliver(ctx({ to: deaf, input: "hi", blocks: "trip" }))), "deliver_blocks_invalid")
    assert.equal(codeOf(await deliver(ctx({ to: deaf, input: "hi", blocks: ["nowhere"] }))), "deliver_block_unknown")
    assert.equal(codeOf(await deliver(ctx({ to: deaf, input: "hi", blocks: [traced] }))), "deliver_block_invalid") // a trace record never travels
  } finally {
    closeOwn?.()
    closeFar?.()
    rmSync(nearDir, { recursive: true, force: true })
    rmSync(strangerDir, { recursive: true, force: true })
  }
})

test("deliver carries a closure — a folder and a file travel with the message: payloads cross the blob store first, the same addresses stand on the far tape, the message names them, and the far workspace holds them by name", async () => {
  const nearDir = mkdtempSync(join(tmpdir(), "berry-near-"))
  const farDir = mkdtempSync(join(tmpdir(), "berry-far-"))
  let closeNear: (() => void) | undefined
  let closeFar: (() => void) | undefined
  try {
    const near = peerIdentity(nearDir)
    const farIdentity = peerIdentity(farDir)
    const far = await machine([say("got the plan")], () => TRAP_TABLE, [near.name])
    closeFar = far.close
    // the near machine holds a plan (a tree with a subfolder) and a shot
    // (a payload on its blob store), each bound to a name
    const payload = new Uint8Array([7, 7, 7])
    const { root, drafts } = treeOf({ "note.md": "trip plan v1", "budget.csv": "item,cost\nferry,40" })
    // a clip the partition names at workspace/uploads/clip.mp4 — the model
    // will write it by its bare ADDRESS (the way load answers), and the
    // name must still travel; an address is a function of content, so
    // the descriptor is written before any blob store holds the bytes
    const clipBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0])
    const clip = draftOf({ kind: "bytes", blob: addressOf(clipBytes), mediaType: "video/mp4", size: clipBytes.length }, "world")
    const treeRecord = (entries: Readonly<{ [name: string]: string }>) =>
      draftOf(
        { kind: "data", content: [{ kind: "json", value: { tree: entries } }, ...Object.values(entries).map((block) => ({ kind: "block" as const, block: block as never }))] },
        "world",
      )
    // …and a frame a program wrote beside its cwd, named BARE the way a
    // program's files are named: it falls to the workspace, as it does for load
    const frameBytes = new Uint8Array([0xff, 0xd8, 0x00, 0x01])
    const frame = draftOf({ kind: "bytes", blob: addressOf(frameBytes), mediaType: "image/jpeg", size: frameBytes.length }, "world")
    const uploads = treeRecord({ "clip.mp4": idOf(clip) as string })
    const workspace = treeRecord({ uploads: idOf(uploads) as string, "frame.jpg": idOf(frame) as string })
    const disk = treeRecord({ workspace: idOf(workspace) as string })
    const nearMachine = await machine(
      [trap("deliver", { to: farIdentity.name, input: "the plan and a shot", blocks: ["trip", "shot.png", idOf(clip) as string, "frame.jpg"] }), say("carried")],
      ({ bytes }) => ({ ...TRAP_TABLE, deliver: peerDeliver({ identity: near, roster: () => ({ [farIdentity.name]: { url: far.base } }), bytes, cwd: "disk/workspace" }) }),
      [],
    )
    closeNear = nearMachine.close
    const shot = descriptorOf(nearMachine.bytes, payload, "image/png", "world")
    nearMachine.bytes.write(clipBytes)
    nearMachine.bytes.write(frameBytes)
    nearMachine.port.commit([...drafts, shot, clip, frame, uploads, workspace, disk])
    for (const write of [
      { name: "trip", block: root },
      { name: "shot.png", block: idOf(shot) },
      { name: "disk", block: idOf(disk) },
    ]) writeRegister(nearMachine.processor.state().registers, write)
    nearMachine.port.deliver("carry the plan over")
    const nearPage = await until(async () => {
      const held = await pageOf(nearMachine.base)
      return held.trace.filter((block) => block.body.kind === "output").length === 2 ? held : undefined
    })
    const ack = nearPage.trace.find((block) => block.body.kind === "result")
    assert.ok(ack !== undefined && ack.body.kind === "result" && ack.body.content[0]?.kind === "json")
    const value = ack.body.content[0].value as { posted: string; input: string; carried: number; payloads: number }
    assert.equal(value.carried, drafts.length + 3) // the tree's reach and the three descriptors
    assert.equal(value.payloads, 3)
    // the far tape: the same addresses — the tree reads back whole by its
    // root, the payload stands on the far blob store, the message names the blocks
    const farPage = await until(async () => {
      const held = await pageOf(far.base)
      return held.trace.some((block) => block.body.kind === "output") ? held : undefined
    })
    const closure = await decodeBundle(new Uint8Array(await (await fetch(`${far.base}/closure?root=${encodeURIComponent(root as string)}`)).arrayBuffer()))
    const byId = new Map(closure.records.map((draft) => [idOf(draft) as string, { id: idOf(draft), ...draft }]))
    assert.deepEqual(readTree((hash) => byId.get(hash as string) as never, root), { "note.md": "trip plan v1", "budget.csv": "item,cost\nferry,40" })
    assert.ok(far.bytes.has(addressOf(payload)))
    const message = farPage.trace.find((block) => block.id === value.input)
    assert.ok(message !== undefined && message.body.kind === "input")
    assert.deepEqual(message.body.content, [
      { kind: "json", value: { peer: near.name } },
      { kind: "text", text: "the plan and a shot" },
      { kind: "json", value: { attachments: { [root as string]: "trip", [idOf(shot) as string]: "shot.png", [idOf(clip) as string]: "clip.mp4", [idOf(frame) as string]: "frame.jpg" } } },
      { kind: "block", block: root as string },
      { kind: "block", block: idOf(shot) as string },
      { kind: "block", block: idOf(clip) as string },
      { kind: "block", block: idOf(frame) as string },
    ])
    // the attachment law on the far side: the folder and the files stand in
    // uploads/ under their names before the machine woke — the clip under
    // the name the sender's partition gave it, though it was written by address
    const placedNames = far.placed.map((held) => held.name).sort()
    assert.deepEqual(placedNames, ["uploads/clip.mp4", "uploads/frame.jpg", "uploads/shot.png", "uploads/trip/budget.csv", "uploads/trip/note.md"])
    assert.deepEqual([...(far.placed.find((held) => held.name === "uploads/clip.mp4")?.bytes ?? [])], [...clipBytes])
    assert.deepEqual([...(far.placed.find((held) => held.name === "uploads/shot.png")?.bytes ?? [])], [7, 7, 7])
    assert.equal(new TextDecoder().decode(far.placed.find((held) => held.name === "uploads/trip/note.md")?.bytes), "trip plan v1")
  } finally {
    closeNear?.()
    closeFar?.()
    rmSync(nearDir, { recursive: true, force: true })
    rmSync(farDir, { recursive: true, force: true })
  }
})

test("the return program for a machine's message — a turn a peer woke that idles without delivering is returned to it: the halt's words arrive leading with { peer, inReplyTo }, the addresses it wrote ride as named blocks, a return wakes no return, and the act stands on the chain", async () => {
  const nearDir = mkdtempSync(join(tmpdir(), "berry-near-"))
  const farDir = mkdtempSync(join(tmpdir(), "berry-far-"))
  let closeNear: (() => void) | undefined
  let closeFar: (() => void) | undefined
  try {
    const near = peerIdentity(nearDir)
    const farIdentity = peerIdentity(farDir)
    // the far machine: a model that answers a machine's question with a
    // HALT to its own operator — notation the address of a frame it made
    // — and never delivers; its partition names the frame
    const frameBytes = new Uint8Array([0xff, 0xd8, 0x00, 0x02])
    const frame = draftOf({ kind: "bytes", blob: addressOf(frameBytes), mediaType: "image/jpeg", size: frameBytes.length }, "world")
    const evidence = draftOf({ kind: "data", content: [{ kind: "text", text: "six rows of seven" }] }, "world")
    const evidenceShort = (idOf(evidence) as string).slice(7, 19)
    const treeRecord = (entries: Readonly<{ [name: string]: string }>) =>
      draftOf(
        { kind: "data", content: [{ kind: "json", value: { tree: entries } }, ...Object.values(entries).map((block) => ({ kind: "block" as const, block: block as never }))] },
        "world",
      )
    const workspace = treeRecord({ "frame_01.jpg": idOf(frame) as string })
    const disk = treeRecord({ workspace: idOf(workspace) as string })
    // the far roster learns the near endpoint's place once it stands (the
    // two machines know each other; the rigs come up one after the other)
    const farRoster: { [name: string]: { url?: string } } = {}
    // the model writes the frame by the hash a program printed — its
    // PAYLOAD key, not the descriptor's address — as a live model did
    const far = await machine(
      [say(`42 [${evidenceShort}] — and here is the frame: ${addressOf(frameBytes)}`)],
      () => TRAP_TABLE,
      [near.name],
      ({ bytes, read }) => peerReply({ identity: farIdentity, roster: () => farRoster, bytes }, read),
    )
    closeFar = far.close
    far.bytes.write(frameBytes)
    far.port.commit([evidence, frame, workspace, disk])
    writeRegister(far.processor.state().registers, { name: "disk", block: idOf(disk) })
    // the near machine asks by deliver and idles; when the return arrives
    // it relays to its operator — and THAT halt must not return again
    const nearMachine = await machine(
      [trap("deliver", { to: farIdentity.name, input: "what is 6*7?" }), say("asked, waiting"), say("the machine replied: 42")],
      ({ bytes }) => ({ ...TRAP_TABLE, deliver: peerDeliver({ identity: near, roster: () => ({ [farIdentity.name]: { url: far.base } }), bytes }) }),
      [farIdentity.name],
      ({ bytes, read }) => peerReply({ identity: near, roster: () => ({ [farIdentity.name]: { url: far.base } }), bytes }, read),
    )
    closeNear = nearMachine.close
    farRoster[near.name] = { url: nearMachine.base }
    nearMachine.port.deliver("ask the other machine")
    // the far machine's halt returns: the near tape gets the answer as a
    // peer word that names the message it answers
    const nearPage = await until(async () => {
      const held = await pageOf(nearMachine.base)
      return held.trace.filter((block) => block.body.kind === "output" && block.body.completion.stop === "halt").length === 2 ? held : undefined
    })
    const asked = nearPage.trace.find((block) => block.body.kind === "result")
    assert.ok(asked !== undefined && asked.body.kind === "result" && asked.body.content[0]?.kind === "json")
    const askedId = (asked.body.content[0].value as { input: string }).input
    const answer = nearPage.trace.find((block) => block.body.kind === "input" && block.provenance === "process")
    assert.ok(answer !== undefined && answer.body.kind === "input")
    assert.equal(senderOf(answer.body as never), farIdentity.name)
    assert.equal(inReplyToOf(answer.body as never), askedId) // the return names the message it answers
    assert.match(JSON.stringify(answer.body.content), /42 \[[0-9a-f]{12}\] — and here is the frame/)
    // the address the halt written rides as a block, named by the far partition
    assert.ok(answer.body.content.some((part) => part.kind === "block" && part.block === (idOf(frame) as string)))
    // The abbreviated address crossed as its canonical typed edge; the target
    // closure committed under the same address on the receiving machine.
    assert.ok(answer.body.content.some((part) => part.kind === "block" && part.block === (idOf(evidence) as string)))
    assert.ok(nearMachine.processor.read(idOf(evidence)) !== undefined)
    assert.deepEqual(nearMachine.placed.map((held) => held.name), ["uploads/frame_01.jpg"])
    assert.ok(nearMachine.bytes.has(addressOf(frameBytes)))
    // the act stands on the far chain: the machine's own output, naming
    // what returned where — and the far machine idles
    const farPage = await until(async () => {
      const held = await pageOf(far.base)
      return held.trace.some((block) => block.body.kind === "output" && block.body.completion.stop === "policy") ? held : undefined
    })
    const act = farPage.trace[farPage.trace.length - 1]
    assert.ok(act !== undefined && act.body.kind === "output" && act.body.completion.stop === "policy" && act.provenance === "world")
    const replied = (act.body.completion.content[0] as unknown as { value: { replied: { to: string; over: string; input: string }[] } }).value.replied
    assert.equal(replied.length, 1)
    assert.equal(replied[0]?.to, near.name)
    assert.equal(replied[0]?.over, askedId)
    assert.equal(replied[0]?.input, answer.id)
    assert.equal(farPage.busy, false)
    // a RETURN WAKES NO RETURN: the near machine's relay halt stays home —
    // the far tape gets no second word, and nothing new commits anywhere
    await new Promise((tick) => setTimeout(tick, 300))
    const farAgain = await pageOf(far.base)
    assert.equal(farAgain.trace.filter((block) => block.body.kind === "input").length, 1)
    assert.equal((await pageOf(nearMachine.base)).trace.filter((block) => block.body.kind === "output" && block.body.completion.stop === "policy").length, 0)
  } finally {
    closeNear?.()
    closeFar?.()
    rmSync(nearDir, { recursive: true, force: true })
    rmSync(farDir, { recursive: true, force: true })
  }
})

test("the return program stays out of a turn that delivered — the pending work is paid by the model's own tool call, and a turn nobody's word woke idles freely", async () => {
  const nearDir = mkdtempSync(join(tmpdir(), "berry-near-"))
  const farDir = mkdtempSync(join(tmpdir(), "berry-far-"))
  let closeNear: (() => void) | undefined
  let closeFar: (() => void) | undefined
  try {
    const near = peerIdentity(nearDir)
    const farIdentity = peerIdentity(farDir)
    const farRoster: { [name: string]: { url?: string } } = {}
    // the far model answers by deliver itself, then halts
    const far = await machine(
      [trap("deliver", { to: near.name, input: "42" }), say("answered by deliver"), say("a word to my own operator")],
      ({ bytes }) => ({ ...TRAP_TABLE, deliver: peerDeliver({ identity: farIdentity, roster: () => farRoster, bytes }) }),
      [near.name],
      ({ bytes, read }) => peerReply({ identity: farIdentity, roster: () => farRoster, bytes }, read),
    )
    closeFar = far.close
    const nearMachine = await machine(
      [trap("deliver", { to: farIdentity.name, input: "what is 6*7?" }), say("asked"), say("got 42")],
      ({ bytes }) => ({ ...TRAP_TABLE, deliver: peerDeliver({ identity: near, roster: () => ({ [farIdentity.name]: { url: far.base } }), bytes }) }),
      [farIdentity.name],
    )
    closeNear = nearMachine.close
    farRoster[near.name] = { url: nearMachine.base }
    nearMachine.port.deliver("ask")
    const nearPage = await until(async () => {
      const held = await pageOf(nearMachine.base)
      return held.trace.filter((block) => block.body.kind === "output" && block.body.completion.stop === "halt").length === 2 ? held : undefined
    })
    const answer = nearPage.trace.find((block) => block.body.kind === "input" && block.provenance === "process")
    assert.ok(answer !== undefined && answer.body.kind === "input")
    assert.equal(inReplyToOf(answer.body as never), undefined) // a deliver, not a return
    // the far machine delivered, so its halt has nothing runnable: no policy
    // output ever commits, and a later operator's word idles freely too
    far.port.deliver("how did it go?")
    await until(async () => {
      const held = await pageOf(far.base)
      return held.trace.filter((block) => block.body.kind === "output" && block.body.completion.stop === "halt").length === 2 ? held : undefined
    })
    await new Promise((tick) => setTimeout(tick, 300))
    const farPage = await pageOf(far.base)
    assert.equal(farPage.trace.filter((block) => block.body.kind === "output" && block.body.completion.stop === "policy").length, 0)
    assert.equal((await pageOf(nearMachine.base)).trace.filter((block) => block.body.kind === "input" && block.provenance === "process").length, 1)
  } finally {
    closeNear?.()
    closeFar?.()
    rmSync(nearDir, { recursive: true, force: true })
    rmSync(farDir, { recursive: true, force: true })
  }
})

test("the symmetric link — a machine behind a wall reads a relay: the message waits as mail a known key left, the walled machine pulls it through the socket it opened and answers through the same relay, and the relay's machine never wakes", async () => {
  const dirs = ["a", "b", "c"].map((name) => mkdtempSync(join(tmpdir(), `berry-${name}-`)))
  const closers: (() => void)[] = []
  try {
    const [A, B, C] = dirs.map((dir) => peerIdentity(dir)) as [ReturnType<typeof peerIdentity>, ReturnType<typeof peerIdentity>, ReturnType<typeof peerIdentity>]
    // B, the relay: reachable, knows both, holds mail for both, never woken
    const relay = await machine([], () => TRAP_TABLE, [A.name, C.name])
    closers.push(relay.close)
    // A, behind a wall: no place of its own; C is reached via B; it answers a
    // question with a halt — the return program carries the answer back
    // through the relay
    const rosterA = { [B.name]: { url: relay.base }, [C.name]: { via: B.name } }
    const walled = await machine(
      [say("42")],
      () => TRAP_TABLE,
      [C.name],
      ({ bytes, read }) => peerReply({ identity: A, roster: () => rosterA, bytes }, read),
    )
    closers.push(walled.close)
    // C, also behind a wall: asks A via B, reads B for the answer
    const rosterC = { [B.name]: { url: relay.base }, [A.name]: { via: B.name } }
    const asker = await machine(
      [trap("deliver", { to: A.name, input: "what is 6*7?" }), say("asked through the relay"), say("the walled machine said 42")],
      ({ bytes }) => ({ ...TRAP_TABLE, deliver: peerDeliver({ identity: C, roster: () => rosterC, bytes }) }),
      [A.name],
    )
    closers.push(asker.close)
    // each walled machine opens its own socket to the relay and pulls
    closers.push(pullMail({ identity: A, roster: () => rosterA, endpoint: walled.base, intervalMs: 200 }))
    closers.push(pullMail({ identity: C, roster: () => rosterC, endpoint: asker.base, intervalMs: 200 }))
    asker.port.deliver("ask the walled machine")
    // the answer arrives at C as a return word that names the question
    const askerPage = await until(async () => {
      const held = await pageOf(asker.base)
      return held.trace.filter((block) => block.body.kind === "output" && block.body.completion.stop === "halt").length === 2 ? held : undefined
    })
    const asked = askerPage.trace.find((block) => block.body.kind === "result")
    assert.ok(asked !== undefined && asked.body.kind === "result" && asked.body.content[0]?.kind === "json")
    const askedId = (asked.body.content[0].value as { input: string }).input
    const answer = askerPage.trace.find((block) => block.body.kind === "input" && block.provenance === "process")
    assert.ok(answer !== undefined && answer.body.kind === "input")
    assert.equal(senderOf(answer.body as never), A.name)
    assert.equal(inReplyToOf(answer.body as never), askedId)
    assert.match(JSON.stringify(answer.body.content), /42/)
    // A: the question committed as C's message (pulled from the relay), answered, returned
    const walledPage = await pageOf(walled.base)
    const question = walledPage.trace.find((block) => block.body.kind === "input")
    assert.ok(question !== undefined && question.body.kind === "input")
    assert.equal(senderOf(question.body as never), C.name)
    assert.equal(question.id, askedId) // the very word C composed — the same address, through the relay
    assert.ok(walledPage.trace.some((block) => block.body.kind === "output" && block.body.completion.stop === "policy"))
    // B: two messages held, one for each — and the relay's machine never
    // woke: no trace at all, the messages are quiet data on its tape
    const relayPage = await pageOf(relay.base)
    assert.equal(relayPage.trace.length, 0)
    const forA = (await (await fetch(`${relay.base}/mail?to=${encodeURIComponent(A.name)}`)).json()) as MailPage
    const forC = (await (await fetch(`${relay.base}/mail?to=${encodeURIComponent(C.name)}`)).json()) as MailPage
    assert.equal(forA.mail.length, 1)
    assert.equal(forA.mail[0]?.from, C.name)
    assert.equal(forC.mail.length, 1)
    assert.equal(forC.mail[0]?.from, A.name)
    assert.ok((forA.mail[0]?.size ?? 0) > 0)
    // `after` names the last message read: nothing newer for A
    const later = (await (await fetch(`${relay.base}/mail?to=${encodeURIComponent(A.name)}&after=${forA.mail[0]?.id}`)).json()) as MailPage
    assert.equal(later.mail.length, 0)
  } finally {
    for (const close of closers.reverse()) close()
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  }
})

test("the relay refuses what it must — mail for a machine it does not know, an unsigned message, a message from an unknown key; and a known key's message is held once, idempotently", async () => {
  const dirs = ["a", "c", "x"].map((name) => mkdtempSync(join(tmpdir(), `berry-${name}-`)))
  let closeRelay: (() => void) | undefined
  try {
    const [A, C, X] = dirs.map((dir) => peerIdentity(dir)) as [ReturnType<typeof peerIdentity>, ReturnType<typeof peerIdentity>, ReturnType<typeof peerIdentity>]
    const relay = await machine([], () => TRAP_TABLE, [A.name, C.name])
    closeRelay = relay.close
    const message = peerMessage(C.name, [{ kind: "text", text: "for A" }])
    const bytes = await encodeBundle([message, signedDraft(C.sign(idOf(message)), "process")])
    const post = (to: string, body: Uint8Array) => fetch(`${relay.base}/mail?to=${encodeURIComponent(to)}`, { method: "POST", body })
    const codeOf = async (res: Response) => ((await res.json()) as { fault?: { code: string } }).fault?.code
    assert.equal(await codeOf(await post(X.name, bytes)), "mail_refused") // mail only for machines it knows
    assert.equal(await codeOf(await post(A.name, await encodeBundle([message]))), "mail_unsigned")
    const strangerWord = peerMessage(X.name, [{ kind: "text", text: "for A" }])
    assert.equal(await codeOf(await post(A.name, await encodeBundle([strangerWord, signedDraft(X.sign(idOf(strangerWord)), "process")]))), "peer_unknown")
    assert.equal(await codeOf(await post(A.name, new TextEncoder().encode("not a bundle"))), "bundle_undecodable")
    // nothing held
    assert.equal(((await (await fetch(`${relay.base}/mail?to=${encodeURIComponent(A.name)}`)).json()) as MailPage).mail.length, 0)
    // a known key's message is held — and held ONCE: the same bytes are the same message
    const first = await post(A.name, bytes)
    assert.equal(first.status, 201)
    const again = await post(A.name, bytes)
    assert.equal(again.status, 201)
    const held = ((await (await fetch(`${relay.base}/mail?to=${encodeURIComponent(A.name)}`)).json()) as MailPage).mail
    assert.equal(held.length, 1)
    assert.equal(held[0]?.from, C.name)
    // the message reads back as the very bytes
    const bundle = new Uint8Array(await (await fetch(`${relay.base}/blob?descriptor=${encodeURIComponent(held[0]?.bundle ?? "")}`)).arrayBuffer())
    assert.deepEqual([...bundle], [...bytes])
  } finally {
    closeRelay?.()
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  }
})

test("through a relay a message leads with the sender's own prior message — the same words at two moments stay two events, and the second cannot commit before the first", async () => {
  const dirs = ["a", "b", "c"].map((name) => mkdtempSync(join(tmpdir(), `berry-${name}-`)))
  const closers: (() => void)[] = []
  try {
    const [A, B, C] = dirs.map((dir) => peerIdentity(dir)) as [ReturnType<typeof peerIdentity>, ReturnType<typeof peerIdentity>, ReturnType<typeof peerIdentity>]
    const relay = await machine([], () => TRAP_TABLE, [A.name, C.name])
    closers.push(relay.close)
    const rosterC = { [B.name]: { url: relay.base }, [A.name]: { via: B.name } }
    const asker = await machine(
      [trap("deliver", { to: A.name, input: "ping" }), say("once"), trap("deliver", { to: A.name, input: "ping" }), say("twice")],
      ({ bytes }) => ({ ...TRAP_TABLE, deliver: peerDeliver({ identity: C, roster: () => rosterC, bytes }) }),
      [],
    )
    closers.push(asker.close)
    asker.port.deliver("ping the walled machine")
    await until(async () => {
      const held = await pageOf(asker.base)
      return held.trace.filter((block) => block.body.kind === "output" && block.body.completion.stop === "halt").length === 1 ? held : undefined
    })
    asker.port.deliver("and again")
    await until(async () => {
      const held = await pageOf(asker.base)
      return held.trace.filter((block) => block.body.kind === "output" && block.body.completion.stop === "halt").length === 2 ? held : undefined
    })
    const held = ((await (await fetch(`${relay.base}/mail?to=${encodeURIComponent(A.name)}`)).json()) as MailPage).mail
    assert.equal(held.length, 2) // two messages — two events, not one collapsed record
    const messages = await Promise.all(held.map(async (message) => decodeBundle(new Uint8Array(await (await fetch(`${relay.base}/blob?descriptor=${encodeURIComponent(message.bundle)}`)).arrayBuffer()))))
    const wordOf = (records: readonly Draft[]) => records.find((draft) => draft.body.kind === "input") as Draft
    const first = wordOf(messages[0]?.records ?? [])
    const second = wordOf(messages[1]?.records ?? [])
    assert.notEqual(idOf(first), idOf(second))
    assert.deepEqual(first.parents, []) // the first message leads with nothing — no tip seen through a relay
    assert.equal(second.parents[0], idOf(first)) // the second leads with the first: order rides in the record
  } finally {
    for (const close of closers.reverse()) close()
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  }
})
