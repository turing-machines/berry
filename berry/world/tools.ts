import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import type { Json } from "../tape/hash.ts"
import type { ToolDefinition } from "../processor/handler.ts"

/**
 * The partition's tool declarations (§11: the machine's namespace is
 * reserved; everything else is tools/*): one json file per tool under
 * disk/tools/, for USER tools whose implementation also lives on the
 * disk — definition and program travel as one closure. RESIDENT
 * tools never read their wire from here: control rides the code,
 * beside its handler — the workspace is content, writable by any run program,
 * and a definition that gates configuring must stay out of its reach.
 */
const WIRE_SAFE = /^[a-zA-Z0-9_-]{1,64}$/

export const readToolDefinitions = (dir: string): readonly ToolDefinition[] => {
  if (!existsSync(dir)) return []
  const out: ToolDefinition[] = []
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith(".json")) continue
    const path = join(dir, file)
    const held = JSON.parse(readFileSync(path, "utf8")) as { name?: unknown; description?: unknown; parameters?: unknown }
    if (typeof held.name !== "string" || !WIRE_SAFE.test(held.name)) {
      throw new Error(`tools: ${path} — name must match ${WIRE_SAFE} (the wire's notation of a tool name)`)
    }
    if (typeof held.description !== "string" || held.description === "") {
      throw new Error(`tools: ${path} — description tells the model when to reach for the tool; it cannot be empty`)
    }
    out.push({ name: held.name, description: held.description, parameters: (held.parameters ?? { type: "object" }) as Json })
  }
  return out
}
