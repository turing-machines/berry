import { readFile } from "node:fs/promises"
import { join } from "node:path"
import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import { fault } from "../core/fault.ts"
import type { StoreKey, ToolName } from "../core/names.ts"
import { storeKeyFrom, toolNameFrom } from "../core/names.ts"

/**
 * The seed image (§19.5): one declarative reset vector over inert files.
 * `image.json` alone says which content becomes standing state and which
 * user tools are installed. File paths have no runtime meaning and the
 * Machine never sees them.
 *
 * ```text
 * seed/
 *   image.json
 *   content/<path>.{md,json}
 *   tools/<name>/schema.json
 *   tools/<name>/main
 * ```
 */

export type SeedImage = Readonly<{
  /** The image's reset vector: one of `entries`, used as genesis. */
  root: StoreKey
  /** Arbitrary Store bindings. A markdown source is text; a JSON source
   * is the parsed JSON value. Neither its path nor extension survives. */
  entries: readonly Readonly<{ key: StoreKey; value: JsonValue }>[]
  /** Selected user tools. Unlisted routines may exist in the image but
   * do not become standing machine state. */
  tools: readonly Readonly<{ name: ToolName; descriptor: JsonValue; main: string }>[]
}>

const imageFault = (detail: JsonValue): never => {
  throw fault("seed_image_invalid", detail)
}

const parseJson = (text: string, source: string): JsonValue => {
  try {
    return JSON.parse(text) as JsonValue
  } catch (error) {
    return imageFault({ source, expected: "valid JSON", observed: String(error).slice(0, 200) })
  }
}

const contentSource = (source: string): readonly string[] => {
  const parts = source.split("/")
  if (
    parts.length < 2 ||
    parts[0] !== "content" ||
    parts.some((part) => part === "" || part === "." || part === "..") ||
    (!source.endsWith(".md") && !source.endsWith(".json"))
  ) {
    return imageFault({ source, expected: "a relative content/**/*.md or content/**/*.json path" })
  }
  return parts
}

const readContent = async (dir: string, source: string): Promise<JsonValue> => {
  const parts = contentSource(source)
  const text = await readFile(join(dir, ...parts), "utf8").catch(() =>
    imageFault({ source, expected: "a readable image content file" }),
  )
  return source.endsWith(".json") ? parseJson(text, source) : text
}

const readTool = async (dir: string, name: ToolName): Promise<SeedImage["tools"][number]> => {
  const spelled = name as string
  const schemaText = await readFile(join(dir, "tools", spelled, "schema.json"), "utf8").catch(() => {
    throw fault("seed_tool_invalid", { tool: spelled, expected: "schema.json beside main" })
  })
  let descriptor: JsonValue
  try {
    descriptor = JSON.parse(schemaText) as JsonValue
  } catch (error) {
    throw fault("seed_tool_invalid", {
      tool: spelled,
      expected: "schema.json holding one JSON object",
      observed: String(error).slice(0, 200),
    })
  }
  if (!isJsonObject(descriptor)) {
    throw fault("seed_tool_invalid", { tool: spelled, expected: "schema.json holding one JSON object" })
  }
  const main = await readFile(join(dir, "tools", spelled, "main"), "utf8").catch(() => {
    throw fault("seed_tool_invalid", { tool: spelled, expected: "main beside schema.json" })
  })
  return { name, descriptor, main }
}

export const loadSeedImage = async (dir: string): Promise<SeedImage> => {
  const manifestText = await readFile(join(dir, "image.json"), "utf8").catch(() =>
    imageFault({ expected: "seed/image.json" }),
  )
  const manifest = parseJson(manifestText, "image.json")
  if (!isJsonObject(manifest)) return imageFault({ expected: "image.json holding one JSON object" })
  const fields = Object.keys(manifest).sort()
  if (fields.length !== 3 || fields[0] !== "entries" || fields[1] !== "root" || fields[2] !== "tools") {
    return imageFault({ expected: "exactly { root, entries, tools }", observed: fields })
  }
  const rawRoot = manifest["root"]
  const rawEntries = manifest["entries"]
  const rawTools = manifest["tools"]
  if (typeof rawRoot !== "string" || !isJsonObject(rawEntries) || !Array.isArray(rawTools)) {
    return imageFault({ expected: "root: key, entries: { key: source }, tools: string[]" })
  }

  const entries: { key: StoreKey; value: JsonValue }[] = []
  for (const [rawKey, rawSource] of Object.entries(rawEntries).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (typeof rawSource !== "string") return imageFault({ key: rawKey, expected: "a content source path" })
    entries.push({ key: storeKeyFrom(rawKey), value: await readContent(dir, rawSource) })
  }
  const root = storeKeyFrom(rawRoot)
  if (!entries.some((entry) => entry.key === root)) {
    return imageFault({ root, expected: "root to name one image entry" })
  }

  const namedTools: ToolName[] = []
  const seen = new Set<string>()
  for (const raw of rawTools) {
    if (typeof raw !== "string") return imageFault({ expected: "tools: string[]", observed: raw as JsonValue })
    const name = toolNameFrom(raw)
    if (seen.has(name)) return imageFault({ tool: name, expected: "each selected tool once" })
    seen.add(name)
    namedTools.push(name)
  }
  namedTools.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const tools = await Promise.all(namedTools.map((name) => readTool(dir, name)))
  return { root, entries, tools }
}
