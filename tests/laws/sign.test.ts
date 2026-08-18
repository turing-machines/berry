import { test } from "node:test"
import assert from "node:assert/strict"
import { createPrivateKey } from "node:crypto"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { Block, MESSAGE_TYPE } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { blockIdFromText } from "../../core/codec.ts"
import { exposedBlockIds } from "../../core/graph.ts"
import { headNameFrom } from "../../core/names.ts"
import { decodeMessage } from "../../core/message.ts"
import { attestationSigner, decodeSignatureValue, verifySignature } from "../../core/sign.ts"
import type { ModelConfig, Model, ModelEvent } from "../../ports/model.ts"
import { IDENTITY_SIGNER } from "../../ports/signer.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { Head } from "../../machine/head.ts"
import { Step } from "../../machine/step.ts"
import { SIGN_CAPABILITY, SystoolTable } from "../../machine/systool-table.ts"
import { SYSTOOL_HANDLERS } from "../../machine/systools.ts"
import { signSystools } from "../../machine/sign-systools.ts"

/**
 * §15 sys_sign — the granted contract: golden vectors pin the exact
 * bytes (ed25519 is deterministic, so a drifted domain tag or codec is
 * a changed signature), the one pure reader answers wherever the value
 * stands, settlement verifies before commit, and the signed block
 * attaches as a parent of the result by graph law (§4.7).
 */

const provenance = { kind: "machine", data: null }
const msg = (payload: JsonValue, parents: readonly BlockId[] = []): Block =>
  Block.create({ type: MESSAGE_TYPE, payload, provenance, parents })

/** A fixed seed keypair — vectors below are pinned against it. */
const SEED = Buffer.concat([
  Buffer.from("302e020100300506032b657004220420", "hex"),
  Buffer.from(Array.from({ length: 32 }, (_, i) => i)),
])
const PRIVATE = createPrivateKey({ key: SEED, format: "der", type: "pkcs8" })
const PUBLIC_HEX = "03a107bff3ce10be1d70dd18e74bc09967e4d6309ba50d5f1ddc8664125531b8"

const OVER = blockIdFromText(`sha256:${"0123456789abcdef".repeat(4)}`)
const SIG_HEX =
  "93810870e6a93546649a7c8b0f3a615f42ac90cf08f53cfb2ca3db29efda99435970b68f446ef3b318f7ec25b08a4284291dea205b3b7463bf5c981c9c9b9a02"

test("§15 sys_sign golden vectors: the attestation signer signs the domain-tagged BlockId, deterministically", () => {
  const signer = attestationSigner(PRIVATE)
  assert.equal(signer.key, PUBLIC_HEX) // the public part IS the machine's stated identity
  const value = signer.sign(OVER)
  assert.deepEqual(value, { over: OVER, alg: "ed25519", key: PUBLIC_HEX, sig: SIG_HEX })
  assert.equal(verifySignature(value), true)
})

test("§15 the one pure reader is total: tampered sig, over, or key answers false — never a throw", () => {
  const signer = attestationSigner(PRIVATE)
  const value = signer.sign(OVER)
  assert.equal(verifySignature({ ...value, sig: value.sig.replace(/^./, value.sig.startsWith("a") ? "b" : "a") }), false)
  assert.equal(verifySignature({ ...value, over: blockIdFromText(`sha256:${"ff".repeat(32)}`) }), false)
  assert.equal(verifySignature({ ...value, key: PUBLIC_HEX.split("").reverse().join("") }), false)
  assert.equal(verifySignature({ ...value, key: "zz" as unknown as string }), false) // hostile material answers false
})

test("§15/§4.7 the strict reader refuses what the vocabulary cannot hold, and exposure pins `over`", () => {
  const signer = attestationSigner(PRIVATE)
  const value = signer.sign(OVER)
  // the strict reader round-trips the canonical value
  assert.deepEqual(decodeSignatureValue(value as unknown as JsonValue), value)
  for (const broken of [
    null,
    "signed",
    { over: OVER, alg: "rsa", key: value.key, sig: value.sig },
    { over: "not-a-digest", alg: "ed25519", key: value.key, sig: value.sig },
    { over: OVER, alg: "ed25519", key: "short", sig: value.sig },
    { over: OVER, alg: "ed25519", key: value.key, sig: value.sig, extra: 1 },
    { over: OVER, alg: "ed25519", key: value.key },
  ] as JsonValue[]) {
    assert.throws(() => decodeSignatureValue(broken), /signature_invalid|block_id_invalid/)
  }
  // §4.7: the signature's `over` is an exposed BlockId — a parent of the
  // result by graph law, so what was signed is pinned forever.
  const callId = blockIdFromText(`sha256:${"ab".repeat(32)}`)
  const exposed = exposedBlockIds(MESSAGE_TYPE, {
    role: "tool_result",
    call: callId,
    status: "ok",
    signature: { over: OVER, alg: "ed25519", key: value.key, sig: value.sig },
  })
  assert.deepEqual(exposed, [callId, OVER])
})

// ── the granted systool, driven through the Step ─────────────────────

const config: ModelConfig = { model: { provider: "fake", model: "fake-1" } }
const main = headNameFrom("main")

class FakeModel implements Model {
  private readonly passes: ModelEvent[][]
  constructor(passes: ModelEvent[][]) {
    this.passes = passes
  }
  generate(): AsyncIterable<ModelEvent> {
    const events = this.passes.shift() ?? []
    return (async function* () {
      yield* events
    })()
  }
}

const call = (tool: string, input: JsonValue): ModelEvent => ({ kind: "call", index: 0, tool, inputDelta: JSON.stringify(input), tokens: 0 })
const end: ModelEvent = { kind: "end", carry: null, usage: null }

const rig = async (passes: ModelEvent[][], granted = true) => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = msg({ role: "user", parts: [{ kind: "text", text: "identity" }] })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const signers = { [IDENTITY_SIGNER]: attestationSigner(PRIVATE) }
  const step = new Step({
    records,
    blobs,
    model: new FakeModel(passes),
    config,
    table: SystoolTable.build(granted ? new Set([SIGN_CAPABILITY]) : new Set()),
    handlers: { ...SYSTOOL_HANDLERS, ...signSystools(signers) },
    signers: Object.keys(signers),
  })
  const enqueueUser = async (t: string) => {
    const block = msg({ role: "user", parts: [{ kind: "text", text: t }] })
    const s = (await records.snapshot()).head(main)
    assert.ok(s !== undefined)
    await records.commit({ blocks: [block], headChanges: [new Head(s).enqueue([block.id])] })
  }
  const lastResult = async () => {
    const at = await records.snapshot()
    const s = at.head(main)
    assert.ok(s !== undefined)
    const block = at.block(s.tip)
    assert.ok(block !== undefined)
    return { block, message: decodeMessage(block.payload) }
  }
  return { records, blobs, step, enqueueUser, lastResult, root }
}

test("§15 sys_sign settles the verified canonical value, and the signed block is the result's parent", async () => {
  const r = await rig([[call("sys_sign", { value: "attest me" }), end]])
  await r.enqueueUser("sign it")
  const outcome = await r.step.run(main)
  assert.equal(outcome.kind, "settled")
  const { block, message } = await r.lastResult()
  assert.ok(message.role === "tool_result" && message.status === "ok")
  assert.deepEqual(Object.keys(message.extension), ["signature"]) // §14.9: the exact field
  const value = decodeSignatureValue(message.extension["signature"] as JsonValue)
  assert.equal(value.key, PUBLIC_HEX)
  assert.equal(verifySignature(value), true) // §15.S4: verified before commit — re-verifiable forever
  // §8.2: the literal minted its own content block, and that block IS what was signed
  const signed = (await r.records.snapshot()).block(value.over)
  assert.ok(signed !== undefined)
  const signedMessage = decodeMessage(signed.payload)
  assert.ok(signedMessage.role === "assistant" && signedMessage.parts[0]?.kind === "text" && signedMessage.parts[0].text === "attest me")
  // §4.7/§15.3: what was signed is pinned as a parent of the result
  assert.ok(block.parents.includes(value.over))
})

test("§15 sys_sign links: a digest value signs the named block, zero copying", async () => {
  // content addressing makes the rig's root id knowable before the rig
  const rootId = msg({ role: "user", parts: [{ kind: "text", text: "identity" }] }).id
  const r = await rig([[call("sys_sign", { value: rootId as string }), end]])
  assert.equal(r.root.id, rootId)
  await r.enqueueUser("sign the root")
  const outcome = await r.step.run(main)
  assert.equal(outcome.kind, "settled")
  const { message } = await r.lastResult()
  assert.ok(message.role === "tool_result" && message.status === "ok")
  const value = decodeSignatureValue(message.extension["signature"] as JsonValue)
  assert.equal(value.over, rootId) // the pin IS what the parameter named
})

test("§15 an unknown signer refuses at admission — the call settles its exact fault, teaching the granted names", async () => {
  const r = await rig([[call("sys_sign", { value: "attest", signer: "ghost" }), end]])
  await r.enqueueUser("sign it")
  const outcome = await r.step.run(main)
  assert.equal(outcome.kind, "settled")
  const { message } = await r.lastResult()
  assert.ok(message.role === "tool_result" && message.status === "fault")
  assert.equal(message.fault.code, "signer_unknown")
  assert.ok(isJsonObject(message.fault.detail) && JSON.stringify(message.fault.detail["granted"]).includes(IDENTITY_SIGNER))
})

test("§14.3/§19.6 the grant is the capability's: an ungranted sys_sign settles tool_ungranted", async () => {
  const r = await rig([[call("sys_sign", { value: "attest" }), end]], false)
  await r.enqueueUser("sign it")
  const outcome = await r.step.run(main)
  assert.equal(outcome.kind, "settled")
  const { message } = await r.lastResult()
  assert.ok(message.role === "tool_result" && message.status === "fault")
  assert.equal(message.fault.code, "tool_ungranted")
})

test("§17.3 a granted sign contract without its handler refuses Step construction", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  assert.throws(
    () =>
      new Step({
        records,
        blobs,
        model: new FakeModel([]),
        config,
        table: SystoolTable.build(new Set([SIGN_CAPABILITY])),
        handlers: SYSTOOL_HANDLERS, // sys_sign missing
      }),
    /systool_handler_missing/,
  )
})

test("§15.S4 a defective signer settles the call as its fault — an unverifiable signature never commits", async () => {
  const good = attestationSigner(PRIVATE)
  const forged = { key: good.key, sign: (over: BlockId) => ({ ...good.sign(over), sig: "00".repeat(64) }) }
  const handler = signSystools({ [IDENTITY_SIGNER]: forged })["sys_sign"]
  assert.ok(handler !== undefined)
  const callBlock = msg({ role: "tool_call", tool: "sys_sign", input: { value: OVER }, targets: { block: OVER } })
  await assert.rejects(
    handler({
      call: callBlock,
      message: decodeMessage(callBlock.payload) as never,
      ownHead: main,
      snapshot: () => new MemoryRecords(new MemoryBlobs()).snapshot(),
      block: () => undefined,
      signal: new AbortController().signal,
      map: () => new Map(),
      hasActiveProcess: () => false,
      owed: new Set<string>(),
    }),
    /signature_unverifiable/,
  )
})
