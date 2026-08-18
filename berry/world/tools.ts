import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import type { ToolWire } from "../adapters/chat-wire.ts"

/**
 * User tool definitions live on the seed disk (§11: the machine's
 * namespace is reserved; everything else is tools/*): one json file per
 * tool under seed/tools/, landing with the seed closure so the model can
 * read its own instruments off the tape. The definition is data; the
 * capability is a service the composition seats by name.
 */
export type { ToolWire } from "../adapters/chat-wire.ts"

const WIRE_SAFE = /^[a-zA-Z0-9_-]{1,64}$/

export const readToolWires = (dir: string): readonly ToolWire[] => {
  if (!existsSync(dir)) return []
  const out: ToolWire[] = []
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith(".json")) continue
    const path = join(dir, file)
    const held = JSON.parse(readFileSync(path, "utf8")) as { name?: unknown; description?: unknown; parameters?: unknown }
    if (typeof held.name !== "string" || !WIRE_SAFE.test(held.name)) {
      throw new Error(`tools: ${path} — name must match ${WIRE_SAFE} (the wire's spelling of a tool name)`)
    }
    if (typeof held.description !== "string" || held.description === "") {
      throw new Error(`tools: ${path} — description teaches the model when to reach for the tool; it cannot be empty`)
    }
    out.push({ name: held.name, description: held.description, parameters: held.parameters ?? { type: "object" } })
  }
  return out
}
