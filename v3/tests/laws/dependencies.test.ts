import { test } from "node:test"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { readFile, readdir, stat } from "node:fs/promises"
import { join, relative, resolve } from "node:path"

/**
 * The dependency law lives in scripts/arch-check.mjs (the CI gate): the
 * layer wall, import cycles and layer purity. This test holds the gate
 * inside the suite so `npm test` alone cannot pass with a broken wall.
 */
const ROOT = resolve(import.meta.dirname, "..", "..")

const listFiles = async (dir: string): Promise<readonly string[]> => {
  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch {
    return []
  }
  const files: string[] = []
  for (const entry of entries.sort()) {
    const path = join(dir, entry)
    if ((await stat(path)).isDirectory()) files.push(...(await listFiles(path)))
    else if (path.endsWith(".ts")) files.push(path)
  }
  return files
}

test("the architecture gate holds: wall, cycles, purity", async () => {
  const run = promisify(execFile)
  const result = await run("node", [join(ROOT, "scripts", "arch-check.mjs")]).catch(
    (error: Error & { stdout?: string; stderr?: string }) => error,
  )
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`
  assert.ok(!(result instanceof Error), `arch gate failed:\n${output}`)
  assert.match(output, /arch ok/)
})

test("no Russian text leaks into project sources", async () => {
  const cyrillic = new RegExp("[\\u0400-\\u04FF]")
  const offenders: string[] = []
  for (const layer of ["core", "ports", "aci", "machine", "adapters", "server", "composition", "tests", "seed"]) {
    for (const file of await listFiles(join(ROOT, layer))) {
      const source = await readFile(file, "utf8")
      if (cyrillic.test(source)) offenders.push(relative(ROOT, file))
    }
  }
  assert.deepEqual(offenders, [])
})

test("the app's projection layers point one way, and the pure ones stay pure", async () => {
  // The machine's wall never scanned app/ — the whole gen-UI projection
  // grew unguarded, and its module graph is load-bearing: the pure readers
  // are witnessed from this suite precisely because they import no React
  // and no transport. One law, stated as data: every module names what it
  // may reach, PURE modules may not touch the world, and a new import
  // either fits the map or fails here, in review, instead of dissolving
  // the layering one convenience at a time.
  const may: { [module: string]: readonly string[] } = {
    // the pure ladder: primitives up to projections
    "json.ts": [],
    "spec-binding.ts": ["json.ts"],
    "spec.ts": ["json.ts", "spec-binding.ts"],
    "message-view.ts": ["json.ts", "spec.ts", "ACI"],
    "page-event.ts": ["json.ts"],
    "screen-frame.ts": [],
    "say-chips.ts": [],
    "page-scan.ts": ["json.ts", "api.ts"],
    "feed.ts": ["json.ts", "api.ts", "spec.ts", "spec-binding.ts", "message-view.ts", "page-scan.ts", "ACI"],
    "undrawn.ts": ["json.ts", "api.ts", "spec-binding.ts", "page-scan.ts", "feed.ts"],
    // the seam and the glass: the only modules that may touch the world
    "api.ts": ["json.ts", "WORLD"],
    "use-berry.ts": ["json.ts", "api.ts", "feed.ts", "undrawn.ts", "reporting.ts", "spec-view.tsx", "settings.ts", "WORLD"],
    // The reporter speaks the screen vocabulary: it reads a faulting
    // tree's manifest to hand the rebuild fences in its mend.
    "reporting.ts": ["json.ts", "api.ts", "undrawn.ts", "ACI"],
    "server-url.ts": [],
    // The glass's persisted settings: imports nothing, but reaches the
    // browser's storage — worldly by contract, not by import.
    "settings.ts": ["WORLD"],
    "use-pane.ts": ["api.ts", "feed.ts", "WORLD"],
    "rows.tsx": ["api.ts", "feed.ts", "attachments.tsx", "spec-view.tsx", "spec.ts", "message-view.ts", "say-chips.ts", "server-url.ts", "use-berry.ts", "WORLD"],
    "composer.tsx": ["use-berry.ts", "WORLD"],
    "spec-view.tsx": ["json.ts", "spec.ts", "spec-binding.ts", "WORLD"],
    "attachments.tsx": ["feed.ts", "dom", "screen-frame.ts", "page-event.ts", "WORLD"],
    "screen-pane.tsx": ["feed.ts", "attachments.tsx", "dom", "WORLD"],
    "split.tsx": ["settings.ts", "WORLD"],
    "dom.web.tsx": ["page-event.ts", "WORLD"],
    "dom.native.tsx": ["page-event.ts", "screen-frame.ts", "WORLD"],
  }
  const offenders: string[] = []
  for (const file of await listFiles(join(ROOT, "app", "src"))) {
    const name = relative(join(ROOT, "app", "src"), file)
    const allowed = may[name]
    if (allowed === undefined) {
      offenders.push(`${name}: not in the dependency map — name what it may reach`)
      continue
    }
    const source = await readFile(file, "utf8")
    for (const match of source.matchAll(/from\s+"([^"]+)"/g)) {
      const target = match[1]!
      if (target.startsWith("../../aci/")) {
        if (!allowed.includes("ACI")) offenders.push(`${name} -> ${target}`)
        continue
      }
      if (!target.startsWith(".")) {
        // React, react-native, expo: the world. Only glass modules touch it.
        if (!allowed.includes("WORLD")) offenders.push(`${name} -> ${target}`)
        continue
      }
      const bare = target.replace(/^\.\//, "")
      const resolved = ["", ".ts", ".tsx"].map((ext) => bare + ext)
      if (bare === "dom" && allowed.includes("dom")) continue
      if (!resolved.some((one) => allowed.includes(one))) offenders.push(`${name} -> ${target}`)
    }
  }
  assert.deepEqual(offenders, [])
})
