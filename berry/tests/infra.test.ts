import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { makeLog, readLogSpec } from "../infra/log.ts"
import { checkArchitecture } from "../scripts/arch-check.ts"
import { FileBlobStore } from "../adapters/file-storage.ts"
import { MemoryBlobStore } from "../adapters/memory-storage.ts"
import type { Hash } from "../tape/hash.ts"
import { addressOf } from "../tape/hash.ts"

/**
 * The tools: the operational log and the blob store — and the core
 * wall that keeps both out of the machine's reach.
 */

test("the log reads its notation — default level, channel narrowing, off silences, a typo silences nothing", () => {
  assert.deepEqual(readLogSpec(undefined), { base: "warn", channels: {} })
  assert.deepEqual(readLogSpec("info"), { base: "info", channels: {} })
  assert.deepEqual(readLogSpec("info,wire=trace"), { base: "info", channels: { wire: "trace" } })
  assert.deepEqual(readLogSpec("loud,wire=silent"), { base: "warn", channels: {} }) // typos read as the default
  const lines: string[] = []
  const spec = readLogSpec("info,wire=trace")
  const target = makeLog("endpoint", spec, (line) => lines.push(line))
  const wire = makeLog("wire", spec, (line) => lines.push(line))
  target.trace("hidden")
  target.info("shown", { head: "main" })
  wire.trace("narrowed in")
  assert.equal(lines.length, 2)
  assert.match(String(lines[0]), /info endpoint shown \{"head":"main"\}/)
  assert.match(String(lines[1]), /trace wire narrowed in/)
  const off = makeLog("endpoint", readLogSpec("off"), (line) => lines.push(line))
  off.fault("even faults")
  assert.equal(lines.length, 2)
})

test("the blob store speaks the address discipline — collapse, verification, refusal of the unknown", () => {
  const blobs = new MemoryBlobStore()
  const payload = new TextEncoder().encode("large payload")
  const first = blobs.write(payload)
  const second = blobs.write(payload)
  assert.equal(first, second) // identical payloads collapse
  assert.deepEqual(blobs.read(first), payload)
  assert.ok(blobs.has(first))
  assert.throws(() => blobs.read(addressOf(new Uint8Array([1])) as Hash), /unknown payload/)
})

test("the streaming intake assigns the same address as write; the outlet serves ranges; a torn stream leaves nothing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "berry-stream-"))
  try {
    const blobs = new FileBlobStore(dir)
    const encode = new TextEncoder()
    const chunks = [encode.encode("alpha-"), encode.encode("beta-"), encode.encode("gamma")]
    const whole = encode.encode("alpha-beta-gamma")
    const streamed = await blobs.writeStream((async function* () { yield* chunks })())
    assert.equal(streamed, blobs.write(whole)) // ONE address law: addressStream = addressOf
    assert.deepEqual(blobs.read(streamed), whole)
    const collect = async (held: AsyncIterable<Uint8Array>): Promise<Uint8Array> => {
      const out: number[] = []
      for await (const chunk of held) out.push(...chunk)
      return new Uint8Array(out)
    }
    assert.deepEqual(await collect(blobs.readRange(streamed, 6, 11)), encode.encode("beta-")) // half-open [start, end)
    assert.deepEqual(await collect(blobs.readRange(streamed)), whole) // a full range equals the read
    // a torn stream leaves no half-payload behind
    await assert.rejects(
      blobs.writeStream((async function* (): AsyncGenerator<Uint8Array> { yield chunks[0] as Uint8Array; throw new Error("torn wire") })()),
      /torn wire/,
    )
    assert.deepEqual(readdirSync(dir).filter((held) => held.startsWith(".staging")), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("the durable blob store survives reopen and refuses tampered bytes", () => {
  const dir = mkdtempSync(join(tmpdir(), "berry-bytes-"))
  try {
    const blobs = new FileBlobStore(dir)
    const payload = new TextEncoder().encode("durable bytes")
    const address = blobs.write(payload)
    blobs.write(payload) // written twice is the same file
    const respawned = new FileBlobStore(dir)
    assert.deepEqual(respawned.read(address), payload)
    // tamper: wrong bytes cannot be served
    writeFileSync(join(dir, (address as string).slice("sha256:".length)), "tampered")
    assert.throws(() => respawned.read(address), /no longer hash/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("the layer rules are the architecture — the checker the builds run holds here too, one statement", () => {
  assert.deepEqual(checkArchitecture(), []) // direction, no value cycles, sealed wire, the client wall
})
