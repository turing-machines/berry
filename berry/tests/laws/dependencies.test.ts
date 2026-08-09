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
