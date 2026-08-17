import { test } from "node:test"
import assert from "node:assert/strict"
import { createPrivateKey } from "node:crypto"
import { mkdtemp, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { Block, MESSAGE_TYPE } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { encodeBundle } from "../../core/bundle.ts"
import { headNameFrom } from "../../core/names.ts"
import { decodeMessage } from "../../core/message.ts"
import type { SignatureValue } from "../../core/sign.ts"
import { attestationSigner, decodeSignatureValue, verifySignature } from "../../core/sign.ts"
import type { Model, ModelConfig, ModelEvent } from "../../ports/model.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { Head } from "../../machine/head.ts"
import { Machine } from "../../machine/machine.ts"
import { SystoolTable } from "../../machine/systool-table.ts"
import { SYSTOOL_HANDLERS } from "../../machine/systools.ts"
import { startFederationDoor, SIGNATURE_HEADER } from "../../server/federation.ts"
import type { Peer } from "../../server/federation.ts"
import { identitySigners, loadOrMintIdentity, parsePeers } from "../../composition/identity.ts"
import { IDENTITY_SIGNER } from "../../ports/signer.ts"

/**
 * The outward door (§10): ONE listener open to the network carrying the
 * signed closure landing and nothing else. Verified at the threshold,
 * landed through the one §5.6 ingress, the origin fact riding IN the
 * arrival evidence — re-verifiable from the stored value alone, forever.
 * Every refusal is a model-facing teaching (§14.10): a foreign MODEL
 * reads these bodies through its courier's pipes.
 */

const config: ModelConfig = { model: { provider: "fake", model: "fake-1" } }
const main = headNameFrom("main")

/** The sender's fixed seed keypair — the same vector as sign.test.ts. */
const keyFromSeed = (bytes: readonly number[]) =>
  createPrivateKey({
    key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(bytes)]),
    format: "der",
    type: "pkcs8",
  })
const SENDER = attestationSigner(keyFromSeed(Array.from({ length: 32 }, (_, i) => i)))
const STRANGER = attestationSigner(keyFromSeed(Array.from({ length: 32 }, (_, i) => 32 + i)))

class OnceModel implements Model {
  generate(): AsyncIterable<ModelEvent> {
    return (async function* () {
      yield { kind: "text", delta: "read the delivery" } as ModelEvent
      yield { kind: "end", carry: null, usage: null } as ModelEvent
    })()
  }
}

const provenance = { kind: "machine", data: null }
const msg = (payload: JsonValue, parents: readonly BlockId[] = []): Block =>
  Block.create({ type: MESSAGE_TYPE, payload, provenance, parents })

/** A letter: a SMALL closure built as content (§5.6) — a root over one
 * parent, never a trajectory tip. Content addressing makes an equal
 * letter the SAME letter, so each test writes its own words. */
const letter = (words: string) => {
  const body = msg({ role: "assistant", parts: [{ kind: "text", text: `the enclosed instrument: ${words}` }] })
  const root = msg({ role: "assistant", parts: [{ kind: "text", text: words }] }, [body.id])
  return { body, root }
}

const bundleOf = (blocks: readonly Block[], roots: readonly BlockId[]): Promise<Uint8Array> => {
  const byId = new Map(blocks.map((block) => [block.id as string, block]))
  return encodeBundle((id) => byId.get(id as string), () => Promise.resolve(undefined), roots)
}

/** The receiver: a machine WITHOUT signers — receiving needs no key at
 * all (§15: verification is the public half). */
const receiver = async (peers: readonly Peer[], head?: string) => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = msg({ role: "system", parts: [{ kind: "text", text: "identity" }] })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const machine = new Machine({ now: () => Date.now(), records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const door = await startFederationDoor({
    machine,
    port: 0,
    host: "127.0.0.1",
    peers,
    ...(head === undefined ? {} : { head: headNameFrom(head) }),
  })
  return { records, machine, door, url: `http://127.0.0.1:${door.port}/closure` }
}

const deliver = (url: string, bytes: Uint8Array, signature?: SignatureValue | string): Promise<Response> =>
  fetch(url, {
    method: "POST",
    body: bytes,
    headers: signature === undefined ? {} : { [SIGNATURE_HEADER]: typeof signature === "string" ? signature : JSON.stringify(signature) },
  })

test("§5.6/§10 the round-trip: a signed closure lands as arrival evidence wearing the origin fact — re-verifiable forever, on a keyless receiver", async () => {
  const { body, root } = letter("a letter from afar")
  const bytes = await bundleOf([body, root], [root.id])
  const sealed = SENDER.sign(root.id)
  const r = await receiver([{ key: SENDER.key, label: "ally" }])
  try {
    const answer = await deliver(r.url, bytes, sealed)
    assert.equal(answer.status, 200)
    const receipt = (await answer.json()) as JsonValue
    assert.ok(isJsonObject(receipt))
    assert.equal(receipt["head"], "main")
    assert.deepEqual(receipt["roots"], [root.id])
    // the receipt IS the evidence block's id — a durable claim the
    // sender's courier prints and the sending model reads
    const landed = receipt["landed"]
    assert.ok(typeof landed === "string")
    await r.machine.quiesce()
    const at = await r.records.snapshot()
    // the closure landed whole and stays inert content (§5.6)
    assert.ok(at.block(root.id) !== undefined && at.block(body.id) !== undefined)
    assert.equal(at.headsInNameOrder().length, 1) // no Head from an import, ever
    const evidence = at.block(blockIdOf(landed))
    assert.ok(evidence !== undefined)
    // §3.4: the provenance names the door the delivery came through
    assert.deepEqual(evidence.provenance, { kind: "adapter", data: { via: "federation" } })
    assert.ok(evidence.parents.includes(root.id)) // the roots ride as parents (§7.1)
    const message = decodeMessage(evidence.payload)
    assert.ok(message.role === "user" && message.parts[0]?.kind === "json" && isJsonObject(message.parts[0].value))
    const origin = message.parts[0].value["origin"]
    assert.ok(isJsonObject(origin))
    assert.equal(origin["peer"], "ally") // the composition's own label — naming, never authority
    // PRESENCE IS THE VERDICT, and the verdict re-verifies from the
    // stored value alone through the one §15 pure reader
    const stored = decodeSignatureValue(origin["signature"] as JsonValue)
    assert.deepEqual(stored, sealed)
    assert.equal(verifySignature(stored), true)
  } finally {
    await r.door.close()
  }
})

const blockIdOf = (text: string): BlockId => text as BlockId

test("§10/§14.10 the refusal ladder: each threshold names its exact fault and mend, and nothing lands", async () => {
  const { body, root } = letter("a letter for the ladder")
  const bytes = await bundleOf([body, root], [root.id])
  const r = await receiver([{ key: SENDER.key, label: "ally" }])
  try {
    const failure = async (answer: Response, status: number, code: string) => {
      assert.equal(answer.status, status)
      const parsed = (await answer.json()) as JsonValue
      assert.ok(isJsonObject(parsed) && isJsonObject(parsed["fault"]))
      assert.equal(parsed["fault"]["code"], code)
      return parsed["fault"]
    }
    // no seal at all
    await failure(await deliver(r.url, bytes), 401, "delivery_unsigned")
    // a header that is not JSON, then JSON the vocabulary cannot hold
    await failure(await deliver(r.url, bytes, "not json"), 400, "signature_invalid")
    await failure(await deliver(r.url, bytes, JSON.stringify({ over: root.id })), 400, "signature_invalid")
    // a stranger's valid seal — authority is the composition's peers
    const strangers = await failure(await deliver(r.url, bytes, STRANGER.sign(root.id)), 403, "peer_unknown")
    assert.ok(JSON.stringify(strangers).includes("operator")) // the mend teaches the admission road
    // an admitted key whose seal does not verify
    const sealed = SENDER.sign(root.id)
    const torn = { ...sealed, sig: (sealed.sig.startsWith("a") ? "b" : "a") + sealed.sig.slice(1) }
    await failure(await deliver(r.url, bytes, torn), 401, "delivery_unverified")
    // one letter, one seal: the signed id must BE the bundle's one root
    await failure(await deliver(r.url, bytes, SENDER.sign(body.id)), 400, "delivery_root_mismatch")
    const two = letter("a second letter")
    const twoRoots = await bundleOf([body, root, two.body, two.root], [root.id, two.root.id])
    await failure(await deliver(r.url, twoRoots, SENDER.sign(root.id)), 400, "delivery_root_mismatch")
    // a torn bundle is undecodable, never a smaller one (§5.6) — and the
    // decoder's own pointed fault rides out, never a blanket recode
    const flipped = bytes.slice()
    flipped[12] = flipped[12] === 0x61 ? 0x62 : 0x61
    await failure(await deliver(r.url, flipped, SENDER.sign(root.id)), 400, "block_id_invalid")
    // this door carries ONE route and nothing else
    await failure(await fetch(r.url), 404, "route_unknown")
    await failure(await fetch(`http://127.0.0.1:${r.door.port}/send`, { method: "POST", body: "{}" }), 404, "route_unknown")
    // nothing landed through any refusal
    const at = await r.records.snapshot()
    assert.equal(at.block(root.id), undefined)
    assert.equal(at.block(body.id), undefined)
  } finally {
    await r.door.close()
  }
})

test("§5.6/§7.8 replay is a second letter, not new content: a second evidence lands, zero content blocks re-enter", async () => {
  const { body, root } = letter("a letter delivered twice")
  const bytes = await bundleOf([body, root], [root.id])
  const sealed = SENDER.sign(root.id)
  const r = await receiver([{ key: SENDER.key }])
  try {
    const first = (await (await deliver(r.url, bytes, sealed)).json()) as { landed: string }
    await r.machine.quiesce()
    const before = new Set((await r.records.snapshot()).blockIds())
    const again = await deliver(r.url, bytes, sealed)
    assert.equal(again.status, 200)
    const second = (await again.json()) as { landed: string }
    assert.notEqual(second.landed, first.landed) // its own evidence — the record keeps both claims
    await r.machine.quiesce()
    const at = await r.records.snapshot()
    const evidence = at.block(blockIdOf(second.landed))
    assert.ok(evidence !== undefined)
    const message = decodeMessage(evidence.payload)
    assert.ok(message.role === "user" && message.parts[0]?.kind === "json" && isJsonObject(message.parts[0].value))
    const closure = message.parts[0].value["closure"]
    assert.ok(isJsonObject(closure))
    assert.equal(closure["present"], closure["blocks"]) // the machine's own statement: nothing was new
    // a peer admitted bare wears its key prefix as the label
    const origin = message.parts[0].value["origin"]
    assert.ok(isJsonObject(origin) && origin["peer"] === undefined)
    // the delta holds NO bundle block — only the evidence and the pass's own output
    const fresh = [...at.blockIds()].filter((id) => !before.has(id))
    assert.ok(fresh.every((id) => id !== root.id && id !== body.id))
    assert.ok(fresh.includes(blockIdOf(second.landed)))
  } finally {
    await r.door.close()
  }
})

test("§19 the hermit is lawful: an empty peer set refuses every knock, even a verifiable one", async () => {
  const { body, root } = letter("a letter to a hermit")
  const bytes = await bundleOf([body, root], [root.id])
  const r = await receiver([])
  try {
    const answer = await deliver(r.url, bytes, SENDER.sign(root.id))
    assert.equal(answer.status, 403)
    const parsed = (await answer.json()) as JsonValue
    assert.ok(isJsonObject(parsed) && isJsonObject(parsed["fault"]) && parsed["fault"]["code"] === "peer_unknown")
  } finally {
    await r.door.close()
  }
})

test("§5.6/§10 a missing reception head answers 409 with both facts separated: the closure landed, only the delivery failed", async () => {
  const { body, root } = letter("a letter to a missing inbox")
  const bytes = await bundleOf([body, root], [root.id])
  const r = await receiver([{ key: SENDER.key, label: "ally" }], "inbox")
  try {
    const answer = await deliver(r.url, bytes, SENDER.sign(root.id))
    assert.equal(answer.status, 409)
    const parsed = (await answer.json()) as JsonValue
    assert.ok(isJsonObject(parsed) && isJsonObject(parsed["fault"]))
    assert.deepEqual(parsed["roots"], [root.id]) // the landing stood
    assert.ok((await r.records.snapshot()).block(root.id) !== undefined)
  } finally {
    await r.door.close()
  }
})

// ── the composition edges: the identity key and the peer knob ────────

test("§19.3 the identity key mints once beside the store and stays stable across reopen — a composition secret, used, never seen", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-identity-"))
  const path = join(dir, ".berry", "identity.key")
  const minted = await loadOrMintIdentity(path)
  const reopened = await loadOrMintIdentity(path)
  const one = identitySigners(minted)[IDENTITY_SIGNER]
  const two = identitySigners(reopened)[IDENTITY_SIGNER]
  assert.ok(one !== undefined && two !== undefined)
  assert.equal(one.key, two.key) // the machine's name among peers survives reopen
  assert.equal((await stat(path)).mode & 0o777, 0o600) // the key file is the operator's alone
  // two concurrent boots settle on ONE key — the first write wins
  const raced = await Promise.all([loadOrMintIdentity(path), loadOrMintIdentity(path)])
  for (const key of raced) {
    const signer = identitySigners(key)[IDENTITY_SIGNER]
    assert.ok(signer !== undefined)
    assert.equal(signer.key, one.key)
  }
})

test("§19.3 parsePeers: label:key entries, a bare key wearing its own prefix, case folded to the canonical hex", () => {
  const key = SENDER.key
  const upper = key.toUpperCase()
  assert.deepEqual(parsePeers(undefined), [])
  assert.deepEqual(parsePeers("  "), [])
  assert.deepEqual(parsePeers(`ally:${key}`), [{ key, label: "ally" }])
  assert.deepEqual(parsePeers(key), [{ key, label: key.slice(0, 12) }])
  assert.deepEqual(parsePeers(` ally:${key} , ${STRANGER.key} `), [
    { key, label: "ally" },
    { key: STRANGER.key, label: STRANGER.key.slice(0, 12) },
  ])
  assert.deepEqual(parsePeers(`ally:${upper}`), [{ key, label: "ally" }]) // the stated identity is one canonical spelling
  assert.deepEqual(parsePeers(`machines:home:${key}`), [{ key, label: "machines:home" }]) // only the LAST colon cuts
})

test("§19.3 malformed peers refuse boot loudly — a silently dropped peer is a door that lies", () => {
  for (const broken of ["ally:nothex", "ally:abcd", `:${SENDER.key}`, "just words"]) {
    assert.throws(() => parsePeers(broken), /peers_invalid/)
  }
})
