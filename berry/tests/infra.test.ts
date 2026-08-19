import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { makeLog, readLogSpec } from "../infra/log.ts"
import { checkArchitecture } from "../scripts/arch-check.ts"
import { FileBytes } from "../adapters/file-storage.ts"
import { MemoryBytes } from "../adapters/memory-storage.ts"
import type { Hash } from "../tape/hash.ts"
import { mintHash } from "../tape/hash.ts"

/**
 * The instruments: the operational diary and the byte plane — and the core
 * wall that keeps both out of the machine's reach.
 */

test("the diary reads its spelling — default level, channel narrowing, off silences, a typo silences nothing", () => {
  assert.deepEqual(readLogSpec(undefined), { base: "warn", channels: {} })
  assert.deepEqual(readLogSpec("info"), { base: "info", channels: {} })
  assert.deepEqual(readLogSpec("info,wire=trace"), { base: "info", channels: { wire: "trace" } })
  assert.deepEqual(readLogSpec("loud,wire=silent"), { base: "warn", channels: {} }) // typos read as the default
  const lines: string[] = []
  const spec = readLogSpec("info,wire=trace")
  const door = makeLog("door", spec, (line) => lines.push(line))
  const wire = makeLog("wire", spec, (line) => lines.push(line))
  door.trace("hidden")
  door.info("shown", { head: "main" })
  wire.trace("narrowed in")
  assert.equal(lines.length, 2)
  assert.match(String(lines[0]), /info door shown \{"head":"main"\}/)
  assert.match(String(lines[1]), /trace wire narrowed in/)
  const off = makeLog("door", readLogSpec("off"), (line) => lines.push(line))
  off.fault("even faults")
  assert.equal(lines.length, 2)
})

test("the byte plane speaks the address discipline — collapse, verification, refusal of the unknown", () => {
  const plane = new MemoryBytes()
  const payload = new TextEncoder().encode("large payload")
  const first = plane.write(payload)
  const second = plane.write(payload)
  assert.equal(first, second) // identical payloads collapse
  assert.deepEqual(plane.read(first), payload)
  assert.ok(plane.has(first))
  assert.throws(() => plane.read(mintHash(new Uint8Array([1])) as Hash), /unknown payload/)
})

test("the pouring intake mints the same address as write; the outlet serves ranges; a torn pour leaves nothing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "berry-pour-"))
  try {
    const plane = new FileBytes(dir)
    const encode = new TextEncoder()
    const chunks = [encode.encode("alpha-"), encode.encode("beta-"), encode.encode("gamma")]
    const whole = encode.encode("alpha-beta-gamma")
    const poured = await plane.pour((async function* () { yield* chunks })())
    assert.equal(poured, plane.write(whole)) // ONE address law: mintStream = mintHash
    assert.deepEqual(plane.read(poured), whole)
    const collect = async (held: AsyncIterable<Uint8Array>): Promise<Uint8Array> => {
      const out: number[] = []
      for await (const chunk of held) out.push(...chunk)
      return new Uint8Array(out)
    }
    assert.deepEqual(await collect(plane.serve(poured, 6, 11)), encode.encode("beta-")) // half-open [start, end)
    assert.deepEqual(await collect(plane.serve(poured)), whole) // a full serve equals the read
    // a torn pour leaves no half-payload behind
    await assert.rejects(
      plane.pour((async function* (): AsyncGenerator<Uint8Array> { yield chunks[0] as Uint8Array; throw new Error("torn wire") })()),
      /torn wire/,
    )
    assert.deepEqual(readdirSync(dir).filter((held) => held.startsWith(".landing")), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("the durable byte plane survives reopen and refuses tampered bytes", () => {
  const dir = mkdtempSync(join(tmpdir(), "berry-bytes-"))
  try {
    const plane = new FileBytes(dir)
    const payload = new TextEncoder().encode("durable bytes")
    const address = plane.write(payload)
    plane.write(payload) // landing twice is the same file
    const revived = new FileBytes(dir)
    assert.deepEqual(revived.read(address), payload)
    // tamper: wrong bytes cannot be served
    writeFileSync(join(dir, (address as string).slice("sha256:".length)), "tampered")
    assert.throws(() => revived.read(address), /no longer hash/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("the walls are the architecture — the checker the builds run holds here too, one spelling", () => {
  assert.deepEqual(checkArchitecture(), []) // direction, no value cycles, sealed wire, the client wall
})
