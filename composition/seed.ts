import { readFile, readdir } from "node:fs/promises"
import { join } from "node:path"
import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import { fault } from "../core/fault.ts"
import type { ToolName } from "../core/names.ts"
import { toolNameFrom } from "../core/names.ts"

/**
 * The seed image (§19.5): plain files, loaded in canonical path order.
 * Paths deterministically derive store keys and tool names — files repeat
 * neither. Traversal and validation belong to composition; admitted
 * records retain no paths; a different seed changes composition, never
 * the waist.
 *
 * ```text
 * seed/
 *   identity.md
 *   instructions/**\/*.md
 *   prompts/**\/*.md
 *   tools/<name>/schema.json
 *   tools/<name>/main
 * ```
 */

/** Standing prompts are ordinary free-key entries under this
 * namespace — boot reconciliation manages them like every other
 * seeded key. */
export const PROMPTS_NAMESPACE = "prompts/"

export type SeedImage = Readonly<{
  /** `identity.md` is the boot identity message (§19.1). */
  identity: string
  /** Instructions map to `prefix/<path>` — the seed-relative path is the
   * key suffix. */
  instructions: readonly Readonly<{ path: string; text: string }>[]
  /** Standing prompts map to `prompts/<path>` — ONE canonical block per
   * prompt in the boot image, addressed by the one value reader's
   * standing-key spelling from any door (a model's sys_run and the run
   * ingress alike): an instruction a model runs under is a BLOCK, the
   * same for every modality; no door carries prompt text of its own. */
  prompts: readonly Readonly<{ path: string; text: string }>[]
  /** `schema.json` is exactly the stored descriptor, read by the same one
   * reader as a live record; `main` becomes the stored
   * implementation. */
  tools: readonly Readonly<{ name: ToolName; descriptor: JsonValue; main: string }>[]
}>

const listMarkdown = async (dir: string, prefix: string): Promise<Readonly<{ path: string; text: string }>[]> => {
  const found: { path: string; text: string }[] = []
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    const path = `${prefix}/${entry.name}`
    if (entry.isDirectory()) {
      found.push(...(await listMarkdown(join(dir, entry.name), path)))
    } else if (entry.name.endsWith(".md")) {
      found.push({ path, text: await readFile(join(dir, entry.name), "utf8") })
    }
  }
  return found
}

export const loadSeedImage = async (dir: string): Promise<SeedImage> => {
  const identity = await readFile(join(dir, "identity.md"), "utf8").catch(() => {
    throw fault("seed_identity_missing", { expected: "seed/identity.md" })
  })
  const instructions = (await listMarkdown(join(dir, "instructions"), "instructions")).sort((a, b) =>
    a.path < b.path ? -1 : 1,
  )
  const prompts = (await listMarkdown(join(dir, "prompts"), "prompts")).sort((a, b) => (a.path < b.path ? -1 : 1))
  const tools: { name: ToolName; descriptor: JsonValue; main: string }[] = []
  const toolDirs = await readdir(join(dir, "tools"), { withFileTypes: true }).catch(() => [])
  for (const entry of toolDirs.filter((e) => e.isDirectory()).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const name = toolNameFrom(entry.name)
    const schemaText = await readFile(join(dir, "tools", entry.name, "schema.json"), "utf8").catch(() => {
      throw fault("seed_tool_invalid", { tool: entry.name, expected: "schema.json beside main" })
    })
    let descriptor: JsonValue
    try {
      descriptor = JSON.parse(schemaText) as JsonValue
    } catch (error) {
      throw fault("seed_tool_invalid", {
        tool: entry.name,
        expected: "schema.json holding one JSON object",
        observed: String(error).slice(0, 200),
      })
    }
    if (!isJsonObject(descriptor)) {
      throw fault("seed_tool_invalid", { tool: entry.name, expected: "schema.json holding one JSON object" })
    }
    const main = await readFile(join(dir, "tools", entry.name, "main"), "utf8").catch(() => {
      throw fault("seed_tool_invalid", { tool: entry.name, expected: "main beside schema.json" })
    })
    tools.push({ name, descriptor, main })
  }
  return { identity, instructions, prompts, tools }
}
