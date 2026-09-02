import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { Address } from "../memory/address.ts"
import { BlockDraft, type Content } from "../memory/block.ts"
import { Bundle } from "../memory/bundle.ts"
import type { Memory } from "../memory/memory.ts"
import { isKeyName, preimageOf, readSignature, signatureOf, signedDraft, verifySignature } from "../world/sign.ts"
import { Deliver, PeerDoor, Peers, peerIdentity, peerMessage, readRoster, rosterOf, senderOf, writeRoster } from "../world/peer.ts"

const scratch = (): string => mkdtempSync(join(tmpdir(), "berry-peer-"))

/** One receiving line: a data origin and every door word appended as an
 * ordinary input — the least machine the door's contract needs. */
const line = (memory: Memory) => {
  let head = memory.append(BlockDraft.data([{ kind: "text", text: "origin" }], "world"))
  return {
    head: () => head,
    word: (content: Content) => {
      head = memory.append(BlockDraft.input(content, head, "world"))
    },
  }
}

const wired = (door: PeerDoor): typeof globalThis.fetch => {
  return (_url, init) => {
    const admission = door.admit(new Uint8Array(init?.body as Uint8Array))
    return Promise.resolve(new Response(JSON.stringify(admission), { status: "refused" in admission ? 403 : 201 }))
  }
}

test("identity mints once and signs verifiable attestations", () => {
  const dir = scratch()
  const identity = peerIdentity(dir)
  assert.ok(isKeyName(identity.name))
  assert.equal(peerIdentity(dir).name, identity.name)

  const memory = volatileMemory()
  const over = memory.append(BlockDraft.data([{ kind: "text", text: "attested" }], "world"))
  const signature = identity.sign(over)
  assert.equal(signature.key, identity.name)
  assert.ok(verifySignature(signature))
  assert.ok(!verifySignature({ ...signature, sig: `${signature.sig.slice(0, -1)}${signature.sig.endsWith("0") ? "1" : "0"}` }))
  assert.ok(!verifySignature({ ...signature, key: peerIdentity(scratch()).name }))
  assert.ok(new TextDecoder().decode(preimageOf(over)).startsWith("berry:sign:1\n"))

  // the strict reader: exactly three canonical fields, or nothing
  assert.deepEqual(readSignature({ over: over.value, key: signature.key, sig: signature.sig })?.sig, signature.sig)
  assert.equal(readSignature({ over: over.value, key: signature.key }), undefined)
  assert.equal(readSignature({ over: "sha256:zz", key: signature.key, sig: signature.sig }), undefined)
  assert.equal(readSignature({ over: over.value, key: "ed25519:short", sig: signature.sig }), undefined)

  // the record carries the value and the one reader finds it wherever it stands
  const record = memory.get(memory.append(signedDraft(signature)))
  assert.ok(record !== undefined)
  const held = signatureOf(record)
  assert.ok(held !== undefined && held.over.equals(over) && held.key === identity.name)
})

test("the roster reads live, refuses malformed spellings, and never widens on a torn file", () => {
  const dir = scratch()
  assert.deepEqual(readRoster(dir), {})
  const name = peerIdentity(scratch()).name
  writeRoster(dir, { [name]: { url: "http://127.0.0.1:9999/", note: "test" } })
  const roster = rosterOf(dir)
  assert.equal(roster()[name]?.url, "http://127.0.0.1:9999")

  const other = peerIdentity(scratch()).name
  writeRoster(dir, { [other]: {} })
  utimesSync(join(dir, "peers.json"), new Date(), new Date(Date.now() + 5_000))
  assert.deepEqual(Object.keys(roster()), [other])

  writeFileSync(join(dir, "peers.json"), "{ torn", "utf8")
  utimesSync(join(dir, "peers.json"), new Date(), new Date(Date.now() + 10_000))
  assert.deepEqual(Object.keys(roster()), [other], "a torn file keeps the last good reading")

  writeFileSync(join(dir, "peers.json"), JSON.stringify({ "not-a-key": {} }), "utf8")
  assert.throws(() => readRoster(dir), /not a machine's name/)
})

test("deliver crosses two machines: the word lands once, replays are the same fact, attachments travel whole", async () => {
  const sender = volatileMemory()
  const receiver = volatileMemory()
  const senderIdentity = peerIdentity(scratch())
  const receiverLine = line(receiver)
  const door = new PeerDoor({
    memory: receiver,
    roster: () => ({ [senderIdentity.name]: {} }),
    head: receiverLine.head,
    word: receiverLine.word,
  })
  const attachment = sender.append(BlockDraft.data([{ kind: "text", text: "a carried fact" }], "world"))
  const deliver = new Deliver({
    identity: senderIdentity,
    roster: () => ({ "ed25519:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa": { url: "http://far" } }),
    memory: sender,
    fetcher: wired(door),
  })

  const answered = await deliver.invoke({
    to: "ed25519:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    input: "hello from A",
    blocks: [attachment.value],
  })
  const receipt = answered.find((part) => part.kind === "json")
  assert.ok(receipt?.kind === "json" && (receipt.value as { ok: boolean }).ok === true)
  const spoken = answered.find((part) => part.kind === "block")
  assert.ok(spoken?.kind === "block", "the result carries the message as a typed value")

  // the word stands on the receiving line as one ordinary input
  const input = receiver.get(receiverLine.head())
  assert.ok(input !== undefined && input.body.kind === "input")
  assert.equal(senderOf(input), senderIdentity.name)
  const text = input.body.content.find((part) => part.kind === "text")
  assert.ok(text?.kind === "text" && text.text === "hello from A")
  // the attachment crossed whole and is a typed edge of the word
  assert.ok(input.body.content.some((part) => part.kind === "block" && part.block.equals(attachment)))
  assert.ok(receiver.get(attachment) !== undefined, "the carried closure stands in the receiving memory")
  // the message address is the same fact on both machines
  assert.ok(spoken.kind === "block" && receiver.get(spoken.block) !== undefined && sender.get(spoken.block) !== undefined)

  // replay: the same signed bundle finds its standing word and commits nothing
  const before = receiverLine.head()
  const again = await deliver.invoke({
    to: "ed25519:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    input: "hello from A",
    blocks: [attachment.value],
  })
  const repeated = again.find((part) => part.kind === "json")
  assert.ok(repeated?.kind === "json" && (repeated.value as { already?: boolean }).already === true)
  assert.ok(receiverLine.head().equals(before), "a replayed delivery commits no second input")
})

test("the door refuses what the law names: unknown keys, forged senders, smuggled traces, torn bytes", () => {
  const sender = volatileMemory()
  const receiver = volatileMemory()
  const alice = peerIdentity(scratch())
  const mallory = peerIdentity(scratch())
  const receiverLine = line(receiver)
  const door = new PeerDoor({
    memory: receiver,
    roster: () => ({ [alice.name]: {}, [mallory.name]: {} }),
    head: receiverLine.head,
    word: receiverLine.word,
  })
  const wordOf = (speaker: string, signer: typeof alice, content: Content = [{ kind: "text", text: "hi" }]): Uint8Array => {
    const message = sender.append(peerMessage(speaker, content))
    const signature = sender.append(signedDraft(signer.sign(message)))
    return Bundle.export(sender, [signature]).encode()
  }

  // an unknown key is refused before anything commits
  const stranger = peerIdentity(scratch())
  const strangerDoor = new PeerDoor({ memory: receiver, roster: () => ({}), head: receiverLine.head, word: receiverLine.word })
  const unknown = strangerDoor.admit(wordOf(stranger.name, stranger))
  assert.ok("refused" in unknown && unknown.refused === "peer_unknown")

  // a known signer cannot wear another machine's name
  const forged = door.admit(wordOf(alice.name, mallory))
  assert.ok("refused" in forged && forged.refused === "peer_sender_mismatch")

  // a trace record never crosses: the closure reaching an output refuses
  const origin = sender.append(BlockDraft.data([], "world"))
  const output = sender.append(BlockDraft.output({ status: "completed", items: [{ kind: "text", text: "thought" }] }, origin, "model"))
  const smuggled = door.admit(wordOf(alice.name, alice, [{ kind: "text", text: "look" }, { kind: "block", block: output }]))
  assert.ok("refused" in smuggled && smuggled.refused === "peer_content_invalid")

  // torn bytes answer a refusal, never a throw
  const bytes = wordOf(alice.name, alice)
  const torn = bytes.slice()
  torn[Math.floor(torn.length / 2)] = (torn[Math.floor(torn.length / 2)] as number) ^ 0xff
  const refused = door.admit(torn)
  assert.ok("refused" in refused)

  // and the lawful word still lands after every refusal
  const lawful = door.admit(bytes)
  assert.ok("ok" in lawful && lawful.ok)
  const landed = receiver.get(receiverLine.head())
  assert.ok(landed !== undefined && landed.body.kind === "input" && senderOf(landed) === alice.name)
})

test("deliver refuses carrying a trace and names the road for unknown peers", async () => {
  const sender = volatileMemory()
  const identity = peerIdentity(scratch())
  const origin = sender.append(BlockDraft.data([], "world"))
  const output = sender.append(BlockDraft.output({ status: "completed", items: [{ kind: "text", text: "thought" }] }, origin, "model"))
  const far = "ed25519:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  const deliver = new Deliver({ identity, roster: () => ({ [far]: { url: "http://far" } }), memory: sender, fetcher: () => Promise.reject(new Error("never reached")) })

  const carried = await deliver.invoke({ to: far, input: "take this", blocks: [output.value] })
  const trace = carried.find((part) => part.kind === "json")
  assert.ok(trace?.kind === "json" && ((trace.value as { error: { code: string } }).error.code === "deliver_block_invalid"))

  const unknown = await deliver.invoke({ to: "ed25519:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc", input: "hi" })
  const named = unknown.find((part) => part.kind === "json")
  assert.ok(named?.kind === "json" && ((named.value as { error: { code: string } }).error.code === "peer_unknown"))

  const walled = await deliver.invoke({ to: far, input: "hi" })
  assert.ok(walled.some((part) => part.kind === "json"), "a reachable name still answers")
})

test("peers lists the live roster and the machine's own name", async () => {
  const identity = peerIdentity(scratch())
  const known = peerIdentity(scratch()).name
  const peers = new Peers({ identity, roster: () => ({ [known]: { url: "http://x", note: "a friend" } }) })
  const listed = await peers.invoke({})
  const record = listed.find((part) => part.kind === "json")
  assert.ok(record?.kind === "json")
  const value = record.value as { ok: boolean; self: string; peers: Record<string, { note?: string }> }
  assert.equal(value.ok, true)
  assert.equal(value.self, identity.name)
  assert.equal(value.peers[known]?.note, "a friend")
})

test("a signed root attests its whole closure across a forward", () => {
  // Sangiorgi's road in one witness: machine A signs, machine B imports,
  // machine C verifies the SAME value B forwarded — no re-signing.
  const a = volatileMemory()
  const identity = peerIdentity(scratch())
  const message = a.append(peerMessage(identity.name, [{ kind: "text", text: "carried twice" }]))
  const signature = a.append(signedDraft(identity.sign(message)))
  const first = Bundle.export(a, [signature]).encode()

  const b = volatileMemory()
  Bundle.decode(first).import(b)
  const forwarded = Bundle.export(b, [signature]).encode()

  const c = volatileMemory()
  const roots = Bundle.decode(forwarded).import(c)
  const record = c.get(roots[0] as Address)
  assert.ok(record !== undefined)
  const held = signatureOf(record)
  assert.ok(held !== undefined && verifySignature(held) && held.key === identity.name && held.over.equals(message))
})
