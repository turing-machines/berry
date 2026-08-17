import { test } from "node:test"
import assert from "node:assert/strict"
import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"

/**
 * §24: the taught line's vocabulary is EXECUTABLE — a renamed
 * mechanic's old spelling in any live teaching (a seed schema, a
 * runtime hint, a doc, a client README, a test's own positive
 * assertion) is drift made durable: a half-swapped region teaches the
 * model a lie, and this suite once PROTECTED one (`view: { road:
 * "attach" }` survived its own rename inside a live refusal text, and
 * a test asserted the stale wording as the law). The scan walks every
 * teaching surface; zero occurrences is part of done.
 */

const repo = new URL("../../", import.meta.url).pathname

/** The retired spellings — each entry names the rename that killed it. */
const RETIRED: readonly Readonly<{ pattern: RegExp; killedBy: string }>[] = [
  // §12.8: a view's ROAD became its TRANSPORT in every mechanic shape;
  // prose may keep the road as narrative, the shape may not.
  { pattern: /road:\s*\\?["']attach\\?["']/, killedBy: 'view: { transport: "attach", offer } — the road/transport rename (§12.8)' },
  { pattern: /view:\s*\{\s*road/, killedBy: "the road/transport rename (§12.8)" },
  // §12.12: the unconditional presentation claim died with the one
  // evidence snapshot — a fallback window once read as dock success.
  { pattern: /shown to the user beside this conversation/, killedBy: "the §12.12 evidence snapshot — MMI states only what a register proves" },
  // §12.11: the boolean focus control died with the interacted/present
  // split — presence could mint a claim through it.
  { pattern: /["']?focus["']?\s*:\s*\{\s*["']?held["']?/, killedBy: 'the §12.11 split — {"focus": {"interacted"|"present"}} on the wire' },
]

const TEACHING_ROOTS = ["seed", "docs", "machine", "mmi", "server", "core", "clients/attach-host", "clients/desktop/src", "clients/glass/src", "clients/packages", "tests/laws"] as const
const TEACHING_FILES = ["ARCHITECTURE.md", "AGENTS.md", "BLOCK.md"] as const
const EXTENSIONS = [".ts", ".tsx", ".md", ".json", ".mjs"] as const
const SELF = "display-vocabulary.test.ts"

const walk = async (dir: string): Promise<readonly string[]> => {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  const out: string[] = []
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await walk(path)))
    else if (EXTENSIONS.some((ext) => entry.name.endsWith(ext)) || entry.name === "main") out.push(path)
  }
  return out
}

test("§24 the display vocabulary is one: no retired spelling survives in any teaching surface — seed, docs, hints, clients, tests", async () => {
  const files: string[] = []
  for (const root of TEACHING_ROOTS) files.push(...(await walk(join(repo, root))))
  for (const file of TEACHING_FILES) files.push(join(repo, file))
  assert.ok(files.length > 50, "the scan must actually see the tree")
  const offenses: string[] = []
  for (const file of files) {
    if (file.endsWith(SELF)) continue
    const text = await readFile(file, "utf8").catch(() => "")
    for (const { pattern, killedBy } of RETIRED) {
      if (pattern.test(text)) offenses.push(`${file.slice(repo.length)} still spells ${String(pattern)} — retired by ${killedBy}`)
    }
  }
  assert.deepEqual(offenses, [], offenses.join("\n"))
})
