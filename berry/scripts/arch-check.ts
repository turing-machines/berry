import { readdirSync, readFileSync } from "node:fs"
import { dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import ts from "typescript"

/**
 * The architecture checker — the dependency walls as one executable
 * fact (§17.2, §17.3, §20). CI runs the CLI; the witness suite runs
 * `checkArchitecture()`; both consult this one table, so the walls and
 * their enforcement cannot drift.
 *
 * Three laws:
 *
 * 1. DIRECTION — each layer names exactly what it may reach, and the
 *    table is the whole grant: core is pure (its one host import is
 *    node:crypto, for the deterministic primitives §2.3 names — sha256
 *    identity and the Ed25519 seal; secrets are minted in composition),
 *    ports state boundaries above core, MMI composes over core
 *    and ports without ever resolving into the dispatcher, machine
 *    orchestrates below the adapters, adapters speak platform and
 *    vendor wire without touching machine, the server is transport over
 *    machine, composition is the one assembly root, and the app reaches
 *    the repo only through the zero-import wire contract.
 *
 * 2. NO VALUE CYCLE — a value cycle evaluates a partially initialized
 *    module and works only until someone touches a binding at module
 *    top level (machine → step → user-tools → machine held exactly so
 *    before it died). Type-only edges are erased at runtime and stay
 *    lawful — the step ⇄ user-tools type edge is the precedent.
 *
 * 3. SEALED DOORS — `server/wire.ts` imports nothing, so the app bundle
 *    stays core-free (§17.2); `server/http.ts` is transport only and
 *    commits nothing (§11.14) — machine/ingress.ts owns every landing.
 *
 * Imports are read with the TypeScript parser, never a regex — a
 * multi-line import clause is one statement to the compiler and must be
 * one statement to the wall.
 */

const ROOT = fileURLToPath(new URL("..", import.meta.url))

type Layer = Readonly<{
  /** The layers this one may import — the whole grant (§17.2). */
  may: readonly string[]
  /** Allowed `node:*` imports: an exact list, or "any" for layers that
   * own transport and platform (§2.3/§20: core's sole host need is the
   * deterministic crypto — identity hashing and the §15 seal). */
  platform: readonly string[] | "any"
  /** May this layer import vendor packages? Quirks stop at adapters
   * (§17.1); the app owns its own surface stack. */
  npm: boolean
}>

const LAYERS: Readonly<{ [name: string]: Layer }> = {
  core: { may: ["core"], platform: ["node:crypto"], npm: false },
  ports: { may: ["core", "ports"], platform: [], npm: false },
  mmi: { may: ["core", "ports", "mmi"], platform: [], npm: false },
  machine: { may: ["core", "ports", "mmi", "machine"], platform: [], npm: false },
  adapters: { may: ["core", "ports", "adapters"], platform: "any", npm: true },
  server: { may: ["core", "ports", "machine", "server"], platform: "any", npm: false },
  // §21 Recall: the projection is a CLIENT of the machine's doors — it
  // reads their documented JSON envelopes and NOTHING from inside the
  // walls, so it works over any records adapter or a remote machine
  // unchanged; the wall makes that decoupling executable.
  indexer: { may: ["indexer"], platform: "any", npm: false },
  composition: { may: ["core", "ports", "mmi", "machine", "adapters", "server", "indexer", "composition"], platform: "any", npm: false },
  app: { may: ["app"], platform: [], npm: true },
}

/** §17.2: the one crack in the app wall — the self-contained wire
 * contract, itself held to zero imports below. */
const APP_WIRE_EXCEPTION = "server/wire.ts"
const WIRE = "server/wire.ts"
const DOORS = ["server/http.ts", "server/federation.ts"] as const

/** §11.14: a door is transport — no store commit, no blob write, no
 * block minted; machine/ingress.ts owns the landing. Both listeners —
 * the loopback surface and the outward federation door — stand under
 * the same seal. */
const DOOR_FORBIDDEN: readonly Readonly<{ text: string; law: string }>[] = [
  { text: ".commit(", law: "no RecordStore commit at the door" },
  { text: "blobs.put(", law: "no blob write at the door" },
  { text: "Block.create(", law: "no block minted at the door" },
]

export type Violation = Readonly<{
  rule: "layer" | "platform" | "npm" | "cycle" | "dangling" | "wire" | "door"
  file: string
  detail: string
}>

type Edge = Readonly<{ to: string; specifier: string; typeOnly: boolean }>
type Module = Readonly<{ edges: readonly Edge[]; externals: readonly Readonly<{ specifier: string }>[] }>

const SKIP_DIRS = new Set(["node_modules", ".git", ".berry", ".expo", "dist", "build"])

const listSources = (dir: string, out: string[] = []): readonly string[] => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith(".")) listSources(join(dir, entry.name), out)
    } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
      out.push(join(dir, entry.name))
    }
  }
  return out
}

const posix = (path: string): string => path.split("\\").join("/")

/** Relative specifiers resolve against the importer; the app omits
 * extensions, the machine states them — both are one file on disk. */
const resolveRelative = (from: string, specifier: string, known: ReadonlySet<string>): string | undefined => {
  const base = posix(join(dirname(from), specifier))
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) {
    if (known.has(candidate)) return candidate
  }
  return undefined
}

/** One statement to the compiler is one statement to the wall: import
 * declarations, side-effect imports and re-exports, each with the
 * compiler's own type-only verdict. */
const readImports = (path: string, source: string): readonly Readonly<{ specifier: string; typeOnly: boolean }>[] => {
  const kind = path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, false, kind)
  const found: Readonly<{ specifier: string; typeOnly: boolean }>[] = []
  for (const statement of file.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      found.push({ specifier: statement.moduleSpecifier.text, typeOnly: statement.importClause?.isTypeOnly === true })
    } else if (ts.isExportDeclaration(statement) && statement.moduleSpecifier !== undefined && ts.isStringLiteral(statement.moduleSpecifier)) {
      found.push({ specifier: statement.moduleSpecifier.text, typeOnly: statement.isTypeOnly })
    }
  }
  return found
}

/** Tarjan over the value-edge subgraph: each strongly connected
 * component larger than one module is one cycle violation. */
const valueCycles = (modules: ReadonlyMap<string, Module>): readonly (readonly string[])[] => {
  const next = new Map<string, readonly string[]>()
  for (const [file, module] of modules) {
    next.set(file, module.edges.filter((edge) => !edge.typeOnly).map((edge) => edge.to))
  }
  const index = new Map<string, number>()
  const low = new Map<string, number>()
  const onStack = new Set<string>()
  const stack: string[] = []
  const found: (readonly string[])[] = []
  let counter = 0
  const strong = (node: string): void => {
    index.set(node, counter)
    low.set(node, counter)
    counter += 1
    stack.push(node)
    onStack.add(node)
    for (const target of next.get(node) ?? []) {
      if (!next.has(target)) continue
      if (!index.has(target)) {
        strong(target)
        low.set(node, Math.min(low.get(node) as number, low.get(target) as number))
      } else if (onStack.has(target)) {
        low.set(node, Math.min(low.get(node) as number, index.get(target) as number))
      }
    }
    if (low.get(node) === index.get(node)) {
      const members: string[] = []
      for (;;) {
        const member = stack.pop() as string
        onStack.delete(member)
        members.push(member)
        if (member === node) break
      }
      if (members.length > 1 || (next.get(node) ?? []).includes(node)) found.push([...members].sort())
    }
  }
  for (const node of next.keys()) {
    if (!index.has(node)) strong(node)
  }
  return found
}

export const checkArchitecture = (): readonly Violation[] => {
  const files = Object.keys(LAYERS)
    .flatMap((layer) => listSources(join(ROOT, layer)))
    .map((path) => posix(relative(ROOT, path)))
    .sort()
  const known = new Set(files)
  const layerOf = (file: string): string => file.split("/")[0] as string

  const violations: Violation[] = []
  const modules = new Map<string, Module>()
  for (const file of files) {
    const source = readFileSync(join(ROOT, file), "utf8")
    const edges: Edge[] = []
    const externals: Readonly<{ specifier: string }>[] = []
    for (const { specifier, typeOnly } of readImports(file, source)) {
      if (specifier.startsWith("./") || specifier.startsWith("../")) {
        const to = resolveRelative(file, specifier, known)
        if (to === undefined) {
          violations.push({ rule: "dangling", file, detail: `imports ${specifier}, which resolves to no source file inside the walls` })
        } else {
          edges.push({ to, specifier, typeOnly })
        }
      } else {
        externals.push({ specifier })
      }
    }
    modules.set(file, { edges, externals })
  }

  for (const [file, module] of modules) {
    const layer = LAYERS[layerOf(file)] as Layer
    for (const edge of module.edges) {
      const target = layerOf(edge.to)
      if (layer.may.includes(target)) continue
      if (layerOf(file) === "app" && edge.to === APP_WIRE_EXCEPTION) continue
      violations.push({
        rule: "layer",
        file,
        detail: `imports ${edge.to} — ${layerOf(file)} may reach ${layer.may.join("|")}${layerOf(file) === "app" ? ` and ${APP_WIRE_EXCEPTION}` : ""}`,
      })
    }
    for (const external of module.externals) {
      if (external.specifier.startsWith("node:")) {
        if (layer.platform === "any" || layer.platform.includes(external.specifier)) continue
        violations.push({
          rule: "platform",
          file,
          detail: `imports ${external.specifier} — ${layerOf(file)} allows ${layer.platform.length === 0 ? "no platform module" : layer.platform.join("|")}`,
        })
      } else if (!layer.npm) {
        violations.push({ rule: "npm", file, detail: `imports ${external.specifier} — ${layerOf(file)} imports no packages; vendor wire stops at adapters (§17.1)` })
      }
    }
  }

  const wire = modules.get(WIRE)
  if (wire !== undefined && (wire.edges.length > 0 || wire.externals.length > 0)) {
    violations.push({ rule: "wire", file: WIRE, detail: "the wire contract is self-contained — zero imports, so the app bundle stays core-free (§17.2)" })
  }
  for (const doorFile of DOORS) {
    const door = readFileSync(join(ROOT, doorFile), "utf8")
    for (const { text, law } of DOOR_FORBIDDEN) {
      if (door.includes(text)) {
        violations.push({ rule: "door", file: doorFile, detail: `${law} (§11.14) — found ${JSON.stringify(text)}; machine/ingress.ts owns the landing` })
      }
    }
  }

  for (const cycle of valueCycles(modules)) {
    violations.push({ rule: "cycle", file: cycle[0] as string, detail: `value-import cycle among ${cycle.join(" ⇄ ")} — break it or make an edge \`import type\`` })
  }

  return violations.sort((a, b) => (a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : a.file < b.file ? -1 : a.file > b.file ? 1 : a.detail < b.detail ? -1 : 1))
}

const main = (): void => {
  const violations = checkArchitecture()
  for (const violation of violations) {
    console.error(`${violation.rule.toUpperCase().padEnd(8)} ${violation.file} — ${violation.detail}`)
  }
  if (violations.length > 0) {
    console.error(`arch-check: ${violations.length} violation${violations.length === 1 ? "" : "s"}`)
    process.exitCode = 1
    return
  }
  console.log("arch-check: clean — the walls hold, no value cycles, the doors stay sealed")
}

if (process.argv[1]?.endsWith("arch-check.ts")) main()
