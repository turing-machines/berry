import { test } from "node:test"
import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"
import { loadCatalogDir, mergeCards, readCard, readCatalog } from "../../adapters/model/catalog.ts"

/** §10.22 THE CATALOG SHEETS: capability facts are DATA — YAML sheets
 * compile into per-provider answerers; adding a model is a line, a
 * drop-in file overrides by name, and a malformed sheet degrades
 * charitably instead of downing the boot. */

test("§10.22 the charitable card reader: known fields of the right type are read, everything else is inert — a sheet cannot smuggle an undeclared shape", () => {
  const card = readCard({
    contextWindow: 1000,
    outputLimit: "not a number", // wrong type — dropped
    temperature: false,
    reasoning: { dial: { kind: "effort", levels: ["low", "high"] }, stallFloorMs: 5000, extra: "noise" },
    smuggled: { deep: true }, // unknown field — inert
  })
  assert.deepEqual(card, { contextWindow: 1000, temperature: false, reasoning: { dial: { kind: "effort", levels: ["low", "high"] }, stallFloorMs: 5000 } })
  assert.equal(readCard({ smuggled: true }), undefined, "no readable field means no card, never an empty one")
  assert.equal(readCard("gpt-5"), undefined)
})

test("§10.22 layering: an exact model entry beats the family match; families match first-listed first", () => {
  const catalog = readCatalog([
    [
      "provider: fake",
      "models:",
      "  fake-2: { contextWindow: 42 }",
      "families:",
      '  - match: "^fake-2"',
      "    card: { contextWindow: 1 }",
      '  - match: "^fake"',
      "    card: { contextWindow: 7 }",
    ].join("\n"),
  ])
  const sheet = catalog.get("fake")
  assert.ok(sheet !== undefined)
  assert.equal(sheet.card("fake-2")?.contextWindow, 42, "exact beats family")
  assert.equal(sheet.card("fake-9")?.contextWindow, 7, "first matching family answers")
  assert.equal(sheet.card("other"), undefined)
})

test("§10.22 a later sheet overrides by name and its families match FIRST — a drop-in patch file wins without editing what it patches", () => {
  const catalog = readCatalog([
    ["provider: fake", "curated: [fake-1]", "models:", "  fake-1: { contextWindow: 10 }", "families:", '  - match: "^fake"', "    card: { contextWindow: 1 }"].join("\n"),
    ["provider: fake", "curated: [fake-2]", "models:", "  fake-1: { contextWindow: 99 }", "families:", '  - match: "^fake-x"', "    card: { contextWindow: 2 }"].join("\n"),
  ])
  const sheet = catalog.get("fake")
  assert.ok(sheet !== undefined)
  assert.equal(sheet.card("fake-1")?.contextWindow, 99, "the later file replaced the exact entry")
  assert.equal(sheet.card("fake-x-7")?.contextWindow, 2, "the later file's family matches first")
  assert.deepEqual(sheet.curated, ["fake-1", "fake-2"], "curated lists concatenate, deduplicated")
})

test("§10.22 the live row outranks the sheet field by field; the sheet fills what the row omits", () => {
  const merged = mergeCards(
    { contextWindow: 100, reasoning: { stallFloorMs: 600_000 }, label: "sheet name" },
    { contextWindow: 200, reasoning: { dial: { kind: "toggle" } } },
  )
  assert.equal(merged?.contextWindow, 200, "live wins where both speak")
  assert.equal(merged?.label, "sheet name", "the sheet fills the silence")
  assert.equal(merged?.reasoning?.stallFloorMs, 600_000, "reasoning merges field by field — the sheet's floor survives the live dial")
  assert.equal(merged?.reasoning?.dial?.kind, "toggle")
  assert.equal(mergeCards(undefined, undefined), undefined)
})

test("§10.22 a sheet that does not parse degrades whole and silently to the rest — a typo never downs the boot", () => {
  const catalog = readCatalog(["provider: good\nmodels:\n  m: { contextWindow: 5 }", "provider: [broken\n  - yaml"])
  assert.equal(catalog.get("good")?.card("m")?.contextWindow, 5)
  assert.equal(catalog.size, 1)
})

test("§10.22 the SHIPPED sheets stand: openai families answer, gemini declares its live line, openrouter curates the picker", async () => {
  const catalog = await loadCatalogDir(fileURLToPath(new URL("../../catalog", import.meta.url)))
  const openai = catalog.get("openai")
  assert.ok(openai !== undefined)
  assert.equal(openai.card("gpt-5")?.temperature, false, "the reasoning family rejects temperature — stated as data")
  assert.equal(openai.card("o3-pro")?.reasoning?.mandatory, true)
  assert.ok(openai.curated.length >= 4)
  const gemini = catalog.get("gemini")
  assert.equal(gemini?.card("gemini-3.1-flash-live-preview")?.live, true, "the -live family streams — from the sheet, not from source")
  assert.equal(gemini?.card("gemini-3-flash"), undefined)
  const openrouter = catalog.get("openrouter")
  assert.ok((openrouter?.curated.length ?? 0) >= 8, "the picker has a cross-vendor spread to offer")
  // §10.22: the reasoning stall floor is the SHEET's data — a number
  // once hardcoded in the adapter, the exact "static half in source"
  // the card law outlaws.
  assert.ok((openrouter?.reasoningStallFloorMs ?? 0) >= 180_000, "the provider-wide stall floor rides the sheet, not the source")
  const missing = await loadCatalogDir(fileURLToPath(new URL("./no-such-catalog", import.meta.url)))
  assert.equal(missing.size, 0, "a missing directory is a lawful empty catalog")
})
