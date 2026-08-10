import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

/**
 * Layering law (§17.2, §20): Core validates records and graph links and
 * imports no filesystem, shell, OS-process or network APIs — its only
 * platform need is hashing. Dependencies are explicit; no service locators.
 */
const CORE_DIR = new URL("../../core/", import.meta.url).pathname
const MMI_DIR = new URL("../../mmi/", import.meta.url).pathname
const PORTS_DIR = new URL("../../ports/", import.meta.url).pathname
const ALLOWED_PLATFORM = new Set(["node:crypto"])

const importSpecifiers = (source: string): readonly string[] =>
  [...source.matchAll(/^import\s[^"']*["']([^"']+)["']/gm)].map((m) => m[1] ?? "")

test("§20 core imports only core modules and hashing", () => {
  for (const file of readdirSync(CORE_DIR).filter((f) => f.endsWith(".ts"))) {
    for (const specifier of importSpecifiers(readFileSync(join(CORE_DIR, file), "utf8"))) {
      const lawful = specifier.startsWith("./") || ALLOWED_PLATFORM.has(specifier)
      assert.ok(lawful, `${file} imports ${specifier}`)
    }
  }
})

test("§17.3 mmi never resolves into machine — MMI receives contract values and imports no dispatcher", () => {
  for (const file of readdirSync(MMI_DIR).filter((f) => f.endsWith(".ts"))) {
    for (const specifier of importSpecifiers(readFileSync(join(MMI_DIR, file), "utf8"))) {
      assert.ok(!specifier.includes("/machine/"), `${file} imports ${specifier}`)
    }
  }
})

test("§20 ports never resolve into machine or adapters — a port states a boundary, never a wiring", () => {
  for (const file of readdirSync(PORTS_DIR).filter((f) => f.endsWith(".ts"))) {
    for (const specifier of importSpecifiers(readFileSync(join(PORTS_DIR, file), "utf8"))) {
      assert.ok(!specifier.includes("/machine/") && !specifier.includes("/adapters/"), `${file} imports ${specifier}`)
    }
  }
})

test("§11.14 the HTTP surface is transport only — no store write crosses it", () => {
  const source = readFileSync(new URL("../../server/http.ts", import.meta.url).pathname, "utf8")
  assert.ok(!source.includes(".commit("), "no RecordStore commit at the door — machine/ingress.ts owns the landing")
  assert.ok(!source.includes("blobs.put("), "no blob write at the door")
  assert.ok(!source.includes("Block.create("), "no block minted at the door")
})

test("§17.2 the app↔server wire contract is self-contained — zero imports, so the app bundle stays core-free", () => {
  const source = readFileSync(new URL("../../server/wire.ts", import.meta.url).pathname, "utf8")
  assert.equal(importSpecifiers(source).length, 0)
})

test("§17.2 wire's mirrored vocabulary matches its minting homes — zero-import means drift is caught here", async () => {
  const wire = await import("../../server/wire.ts")
  const block = await import("../../core/block.ts")
  const table = await import("../../machine/systool-table.ts")
  assert.equal(wire.BLOCK_MESSAGE, block.MESSAGE_TYPE)
  assert.equal(wire.BLOCK_BLOB, block.BLOB_TYPE)
  assert.equal(wire.BLOCK_PROCESS, block.PROCESS_TYPE)
  assert.equal(wire.SYSTOOL_RUN, table.SYS_RUN)
})
