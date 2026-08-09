import { readFile, readdir, stat } from "node:fs/promises"
import { join, relative, sep } from "node:path"
import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import { fault } from "../core/fault.ts"
import { bindingKeyFrom, headNameFrom, toolNameFrom } from "../core/names.ts"
import type { SeedContent, SeedInstruction, SeedTool } from "../machine/boot.ts"

/**
 * The filesystem seed image (§10):
 *
 *   seed/identity.md
 *   seed/instructions/**\/*.md   -> prefix/<relative path>
 *   seed/skills/<name>/SKILL.md  -> prefix/skills/<name>
 *   seed/tools/<name>/schema.json + main -> tools/<name>
 *
 * Paths deterministically derive binding and tool names, so descriptor files
 * never repeat them. Directory traversal, decoding and validation belong to
 * composition; once admitted, filesystem paths disappear and only canonical
 * blocks and bindings remain.
 */
const listFiles = async (dir: string): Promise<readonly string[]> => {
  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch {
    return []
  }
  const files: string[] = []
  // Canonical path order (§15 law 15).
  for (const entry of entries.sort()) {
    const path = join(dir, entry)
    const info = await stat(path)
    if (info.isDirectory()) files.push(...(await listFiles(path)))
    else files.push(path)
  }
  return files
}

const decodeSchema = (
  raw: string,
  path: string,
): Readonly<{
  description: string
  input: JsonValue
  stream?: "lines" | "whole"
  mediaType?: string
  mediaTypeFrom?: string
}> => {
  let parsed: JsonValue
  try {
    parsed = JSON.parse(raw) as JsonValue
  } catch {
    throw fault("seed_schema_invalid", { path, expected: "JSON" })
  }
  if (!isJsonObject(parsed)) {
    throw fault("seed_schema_invalid", { path, expected: "{ description, input, stream? }" })
  }
  const keys = Object.keys(parsed).sort()
  const stream = parsed["stream"]
  const mediaType = parsed["mediaType"]
  const mediaTypeFrom = parsed["mediaTypeFrom"]
  const optional = new Set(["stream", "mediaType", "mediaTypeFrom"])
  const extras = keys.filter((k) => k !== "description" && k !== "input" && !optional.has(k))
  if (
    extras.length > 0 ||
    typeof parsed["description"] !== "string" ||
    !isJsonObject(parsed["input"]) ||
    (stream !== undefined && stream !== "lines" && stream !== "whole") ||
    (mediaType !== undefined && typeof mediaType !== "string") ||
    (mediaTypeFrom !== undefined && typeof mediaTypeFrom !== "string")
  ) {
    // Each schema.json carries the declaration only: description, input,
    // optional stdout framing and the artifact-type declaration (§10, §7).
    throw fault("seed_schema_invalid", {
      path,
      expected:
        '{ description: string, input: object, stream?: "lines" | "whole", mediaType?: string, mediaTypeFrom?: string }',
      observed: keys,
    })
  }
  return {
    description: parsed["description"],
    input: parsed["input"] as JsonValue,
    ...(stream === "whole" || stream === "lines" ? { stream } : {}),
    ...(typeof mediaType === "string" ? { mediaType } : {}),
    ...(typeof mediaTypeFrom === "string" ? { mediaTypeFrom } : {}),
  }
}

export const seedFromDirectory = async (dir: string, head = "main"): Promise<SeedContent> => {
  let identity: string
  try {
    identity = await readFile(join(dir, "identity.md"), "utf8")
  } catch {
    // Machine has no default identity text (§10); the seed must supply it.
    throw fault("seed_identity_missing", { path: join(dir, "identity.md") })
  }

  const instructions: SeedInstruction[] = []
  for (const path of await listFiles(join(dir, "instructions"))) {
    const rel = relative(dir, path).split(sep).join("/")
    instructions.push({ key: bindingKeyFrom(`prefix/${rel}`), text: await readFile(path, "utf8") })
  }
  for (const path of await listFiles(join(dir, "skills"))) {
    if (!path.endsWith(`${sep}SKILL.md`)) continue
    const name = relative(join(dir, "skills"), path).split(sep)[0]!
    instructions.push({ key: bindingKeyFrom(`prefix/skills/${name}`), text: await readFile(path, "utf8") })
  }

  const tools: SeedTool[] = []
  let toolDirs: string[]
  try {
    toolDirs = (await readdir(join(dir, "tools"))).sort()
  } catch {
    toolDirs = []
  }
  for (const name of toolDirs) {
    const toolDir = join(dir, "tools", name)
    const schema = decodeSchema(await readFile(join(toolDir, "schema.json"), "utf8"), join(toolDir, "schema.json"))
    const implementation = await readFile(join(toolDir, "main"), "utf8")
    tools.push({
      // The directory name is the ToolName (§10); nothing repeats it inside.
      name: toolNameFrom(name),
      description: schema.description,
      input: schema.input,
      ...(schema.stream !== undefined ? { stream: schema.stream } : {}),
      ...(schema.mediaType !== undefined ? { mediaType: schema.mediaType } : {}),
      ...(schema.mediaTypeFrom !== undefined ? { mediaTypeFrom: schema.mediaTypeFrom } : {}),
      implementation,
    })
  }

  return { identity, head: headNameFrom(head), instructions, tools }
}
