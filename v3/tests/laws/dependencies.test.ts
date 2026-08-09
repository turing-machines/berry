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
