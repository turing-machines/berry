import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import ts from "typescript"

/**
 * The architecture checker — the dependency rules as one executable fact.
 * Builds and tests call the same Architecture checker; both
 * consult this one table, so the layer rules and their enforcement cannot drift.
 *
 * Three laws:
 * 1. DIRECTION — each layer names exactly what it may reach; the table is
 *    the whole grant. The core (memory, processor) is pure: its one host
 *    import is node:crypto, and no layer above it is reachable even as a
 *    type — except the sanctioned organ seam (machine ⇄ model, type-only).
 * 2. NO VALUE CYCLE — a value cycle evaluates a partially initialized
 *    module; type-only edges are erased at runtime and stay lawful.
 * 3. SEALED ENDPOINTS — server/wire.ts imports nothing, so a client bundle
 *    stays repo-free; the app reaches the repo only through that wire.
 *
 * Imports are read with the TypeScript parser, never a regex — a
 * multi-line import clause is one statement to the compiler and must be
 * one statement to the wall.
 */

const ROOT = join(import.meta.dirname, "..")

type Layer = Readonly<{
  /** Layers this one may VALUE-import — the whole grant. */
  may: readonly string[]
  /** Layers additionally reachable as TYPE-only imports. */
  types?: readonly string[]
  /** Allowed node:* imports; "any" for layers that own transport. */
  platform: readonly string[] | "any"
  /** Vendor packages: false, true (open), or an exact grant list. */
  npm: boolean | readonly string[]
}>

const LAYERS: Readonly<{ [name: string]: Layer }> = {
  memory: { may: ["memory"], platform: ["node:crypto"], npm: false },
  processor: { may: ["memory", "processor"], types: ["model"], platform: [], npm: false },
  machine: { may: ["memory", "processor", "machine"], types: ["model", "world"], platform: [], npm: false },
  // yaml: the catalog IS a yaml document; a proven parser is bought, never hand-rolled
  model: { may: ["memory", "model"], types: ["processor"], platform: ["node:fs"], npm: ["yaml"] },
  infra: { may: ["infra"], platform: ["node:fs"], npm: false },
  // types world: the tool seam — a port defined in world (computer) is
  // driven by an adapter; type-only, the mirror of world's ToolDefinition read
  adapters: { may: ["memory", "processor", "model", "infra", "adapters"], types: ["world"], platform: "any", npm: true },
  // crypto: the peer endpoint's keys — a machine's identity lives beside memory, never in it
  world: { may: ["memory", "processor", "machine", "world"], types: ["model", "adapters"], platform: ["node:crypto", "node:fs", "node:path"], npm: false },
  // ws: the endpoint IS transport; RFC 6455 is a protocol automaton, bought
  server: { may: ["memory", "processor", "model", "machine", "infra", "adapters", "world", "server"], platform: "any", npm: ["ws"] },
  // A derived index is a client of the sealed wire and nothing behind it.
  indexer: { may: ["indexer", "server"], platform: ["node:crypto", "node:fs", "node:http", "node:os", "node:path"], npm: false },
  /** The repo-root shippables (live.ts, closure.ts): assembly over everything. */
  composition: {
    may: ["memory", "processor", "model", "machine", "infra", "adapters", "world", "server", "indexer", "composition"],
    platform: "any",
    npm: false,
  },
}

const SKIP_DIRS = new Set(["node_modules", "clients", "scripts", "tests", "catalog", "spec"])

const walk = (dir: string, out: string[]): void => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) {
      if (!SKIP_DIRS.has(name) && !name.startsWith(".")) walk(path, out)
    } else if (name.endsWith(".ts")) {
      out.push(path)
    }
  }
}

type Edge = Readonly<{ from: string; to: string; spec: string; typeOnly: boolean }>

const layerOf = (file: string): string => {
  const rel = relative(ROOT, file)
  if (rel === "machine.ts") return "machine"
  const at = rel.indexOf("/")
  return at < 0 ? "composition" : (rel.slice(0, at) as string)
}

const readEdges = (file: string): readonly Edge[] => {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true)
  const edges: Edge[] = []
  const visit = (node: ts.Node): void => {
    let spec: string | undefined
    let typeOnly = false
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      spec = node.moduleSpecifier.text
      typeOnly = node.importClause?.isTypeOnly === true
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined && ts.isStringLiteral(node.moduleSpecifier)) {
      spec = node.moduleSpecifier.text
      typeOnly = node.isTypeOnly
    }
    if (spec !== undefined) {
      const to = spec.startsWith(".") ? join(file, "..", spec) : spec
      edges.push({ from: file, to, spec, typeOnly })
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return edges
}

export class Architecture {
  static check(): readonly string[] {
  const files: string[] = []
  walk(ROOT, files)
  const violations: string[] = []
  const valueEdges = new Map<string, string[]>()

  for (const file of files) {
    const rel = relative(ROOT, file)
    const layer = layerOf(file)
    const law = LAYERS[layer]
    if (law === undefined) {
      violations.push(`${rel}: no layer named ${layer} in the table — every file lives under a granted layer`)
      continue
    }
    for (const edge of readEdges(file)) {
      if (edge.spec.startsWith("node:")) {
        if (law.platform !== "any" && !law.platform.includes(edge.spec)) {
          violations.push(`${rel}: ${layer} may not touch ${edge.spec} — its platform grant is [${law.platform.join(", ")}]`)
        }
        continue
      }
      if (!edge.spec.startsWith(".")) {
        const allowed = law.npm === true || (Array.isArray(law.npm) && law.npm.some((name) => edge.spec === name || edge.spec.startsWith(`${name}/`)))
        if (!allowed) violations.push(`${rel}: ${layer} may not import the vendor package ${edge.spec}`)
        continue
      }
      const target = layerOf(edge.to)
      if (layer === "indexer" && target === "server" && relative(ROOT, edge.to) !== "server/wire.ts") {
        violations.push(`${rel}: indexer may reach only the sealed server/wire.ts contract, not ${edge.spec}`)
        continue
      }
      const granted = law.may.includes(target) || (edge.typeOnly && (law.types?.includes(target) ?? false))
      if (!granted) {
        violations.push(
          `${rel}: ${layer} may not ${edge.typeOnly ? "type-" : ""}import from ${target} (${edge.spec}) — the grant is [${law.may.join(", ")}${law.types === undefined ? "" : `; types: ${law.types.join(", ")}`}]`,
        )
      }
      if (!edge.typeOnly) {
        const held = valueEdges.get(file) ?? []
        held.push(edge.to.endsWith(".ts") ? edge.to : `${edge.to}.ts`)
        valueEdges.set(file, held)
      }
    }
  }

  // NO VALUE CYCLE: a cycle evaluates a partially initialized module
  const state = new Map<string, "walking" | "done">()
  const trail: string[] = []
  const descend = (file: string): void => {
    const held = state.get(file)
    if (held === "done") return
    if (held === "walking") {
      const at = trail.indexOf(file)
      violations.push(`value cycle: ${[...trail.slice(at), file].map((held) => relative(ROOT, held)).join(" -> ")}`)
      return
    }
    state.set(file, "walking")
    trail.push(file)
    for (const next of valueEdges.get(file) ?? []) descend(next)
    trail.pop()
    state.set(file, "done")
  }
  for (const file of files) descend(file)

  // SEALED ENDPOINT: the wire imports nothing — a client bundle stays repo-free
  const wire = join(ROOT, "server", "wire.ts")
  if (readEdges(wire).length > 0) {
    violations.push("server/wire.ts: the wire is the sealed endpoint — it imports NOTHING, values or types")
  }

  // THE CLIENT RULE: the app reaches the repo only through the wire
  const appDir = join(ROOT, "clients", "app")
  const appFiles: string[] = []
  for (const name of readdirSync(join(appDir, "src"))) {
    if (name.endsWith(".ts") || name.endsWith(".tsx")) appFiles.push(join(appDir, "src", name))
  }
  appFiles.push(join(appDir, "App.tsx"))
  for (const file of appFiles) {
    const text = readFileSync(file, "utf8")
    for (const match of text.matchAll(/from\s+"([^"]*\.\.\/\.\.\/\.\.[^"]*)"/g)) {
      if (!String(match[1]).endsWith("server/wire.ts")) {
        violations.push(`${relative(ROOT, file)}: the app reaches the repo only through server/wire.ts, not ${match[1]}`)
      }
    }
  }

    return violations
  }
}

if (process.argv[1] !== undefined && import.meta.url.endsWith(process.argv[1].split("/").pop() as string)) {
  const violations = Architecture.check()
  for (const held of violations) console.error(`arch: ${held}`)
  if (violations.length > 0) {
    console.error(`arch: ${violations.length} violation(s) — the layer rules are the architecture; fix the code or amend the table consciously`)
    process.exit(1)
  }
  console.log("arch: every layer rule holds")
}
