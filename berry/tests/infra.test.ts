import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { makeLog, readLogSpec } from "../infra/log.ts"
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

test("the core wall — tape/ and machine/ reach neither the instruments nor the periphery", () => {
  const root = join(import.meta.dirname, "..")
  for (const dir of ["tape", "machine"]) {
    for (const file of readdirSync(join(root, dir))) {
      if (!file.endsWith(".ts")) continue
      const source = readFileSync(join(root, dir, file), "utf8")
      for (const outside of ["infra/", "server/", "world/", "adapters/", "clients/"]) {
        assert.ok(!source.includes(`../${outside}`), `${dir}/${file} reaches ${outside} — the core imports nothing above itself`)
      }
      if (dir === "tape") {
        assert.ok(!source.includes("../machine"), `tape/${file}: the ISA sits below the machine`)
      }
    }
  }
})
