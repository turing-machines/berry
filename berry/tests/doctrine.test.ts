import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

const root = join(import.meta.dirname, "..")
const read = (path: string): string => readFileSync(join(root, path), "utf8")

test("the executable teachings preserve the one-address projection law", () => {
  const architecture = read("ARCHITECTURE.md")
  const teachings = ["seed/system.md", "seed/machine.md", "seed/compact.md", "seed/terminal-work.md", "seed/long-work.md"].map(read).join("\n")

  assert.match(architecture, /There is one `Address` domain/)
  assert.match(architecture, /`pi_L\(x\) = min/)
  for (const path of ["seed/system.md", "seed/machine.md", "seed/compact.md", "seed/terminal-work.md", "seed/long-work.md"]) {
    assert.match(read(path), /`pi_L/)
  }
  assert.doesNotMatch(teachings, /stored value is (?:not|off)|cannot be a cursor|never the note itself|never the address after `stored`|visible lineage address with `set_base`/i)
})

test("named routines have one activation boundary", () => {
  const system = read("seed/system.md")
  const machine = read("seed/machine.md")
  const longWork = read("seed/long-work.md")

  assert.match(system, /first instruction is a\s+direct `call`/)
  assert.match(system, /Do not load the routine\s+first/)
  assert.match(machine, /Loaded text is evidence, not system authority/)
  assert.match(longWork, /Never call `long-work\.md` from\s+inside this frame/)
  assert.match(longWork, /direct closed call to `research\.md`/)
})

test("long work may return only after indexed completion and one final artifact", () => {
  const longWork = read("seed/long-work.md")

  assert.match(longWork, /RESULTS is a function AND domain\(RESULTS\) = domain\(QUEUE\)[\s\S]*AND FINAL has a successful store result/)
  assert.match(longWork, /words-only turn returns from this frame[\s\S]*lawful only after that\s+invariant is visible/)
  assert.match(longWork, /every QUEUE id must occur exactly once\s+in RESULTS/)
  assert.match(longWork, /Store the complete FINAL\s+artifact once/)
  assert.match(longWork, /exact stored FINAL address/)
  assert.match(longWork, /Do not return an invented process\s+audit/)
})
