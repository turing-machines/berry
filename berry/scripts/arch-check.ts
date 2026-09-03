import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import ts from "typescript"

/**
 * The architecture checker — the dependency rules as one executable fact.
 * Builds and tests call the same Architecture checker; both
 * consult this one table, so the layer rules and their enforcement cannot drift.
 *
 * Seven laws:
 * 1. DIRECTION — each layer names exactly what it may reach; the table is
 *    the whole grant. The core (memory, processor) is pure: its one host
 *    import is node:crypto, and no layer above it is reachable even as a
 *    type — except sanctioned ports and primitive value contracts, type-only.
 * 2. NO VALUE CYCLE — a value cycle evaluates a partially initialized
 *    module; type-only edges are erased at runtime and stay lawful.
 * 3. SEALED ENDPOINTS — server/wire.ts imports nothing, so a client bundle
 *    stays repo-free; the app reaches the repo only through that wire.
 * 4. EXECUTION OWNERSHIP — Processor owns HeadPort and transition
 *    primitives, Loop schedules spaces, Dispatcher reduces bundles; Machine
 *    composes one or more Processors and lifecycle.
 * 5. INSTALLATION IDENTITY — Machine owns machineId; World may only project it.
 * 6. COMPUTER ROOT — standard composition fixes Computer's mutable filesystem
 *    at the installation workspace; host configuration cannot redirect it.
 * 7. FILE SEAM — the filesystem adapter is graph-blind and every standard
 *    file ingress is normalized by the one FileGraph component.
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
  model: { may: ["model"], types: ["memory", "processor"], platform: ["node:fs"], npm: ["yaml"] },
  infra: { may: ["infra"], platform: ["node:fs"], npm: false },
  // types world: the tool seam — a port defined in world (computer) is
  // driven by an adapter; type-only, the mirror of world's ToolDefinition read
  adapters: { may: ["memory", "processor", "model", "infra", "adapters"], types: ["world"], platform: "any", npm: true },
  // crypto: the peer endpoint's keys — a machine's identity lives beside memory, never in it
  world: { may: ["memory", "machine", "world"], types: ["model", "adapters", "processor"], platform: ["node:crypto", "node:fs", "node:path"], npm: false },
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

const SKIP_DIRS = new Set(["node_modules", "clients", "scripts", "tests", "catalog", "spec", "workspace"])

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

const sourceOf = (file: string): ts.SourceFile => (
  ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true)
)

const classNamed = (source: ts.SourceFile, name: string): ts.ClassDeclaration | undefined => (
  source.statements.find((statement): statement is ts.ClassDeclaration => (
    ts.isClassDeclaration(statement) && statement.name?.text === name
  ))
)

const memberName = (member: ts.ClassElement, source: ts.SourceFile): string | undefined => {
  if (member.name === undefined) return undefined
  return member.name.getText(source).replace(/^#/, "")
}

const memberNames = (cls: ts.ClassDeclaration, source: ts.SourceFile): Set<string> =>
  new Set(cls.members.flatMap((member) => {
    const name = memberName(member, source)
    return name === undefined ? [] : [name]
  }))

/** The class's property declarations whose written type is exactly typeName. */
const propertiesTyped = (cls: ts.ClassDeclaration, source: ts.SourceFile, typeName: string): readonly ts.ClassElement[] =>
  cls.members.filter((member) => ts.isPropertyDeclaration(member) && member.type?.getText(source) === typeName)

const visit = (root: ts.Node, accept: (node: ts.Node) => void): void => {
  const descend = (node: ts.Node): void => {
    accept(node)
    ts.forEachChild(node, descend)
  }
  descend(root)
}

const readEdges = (file: string): readonly Edge[] => {
  const source = sourceOf(file)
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

const checkArchitecture = (): readonly string[] => {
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
      if (layer === "world" && target === "processor" && (!edge.typeOnly || relative(ROOT, edge.to) !== "processor/port.ts")) {
        violations.push(`${rel}: World may depend only on the type-only processor/port.ts contract, not ${edge.spec}`)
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
  const wireRelative = relative(ROOT, wire)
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
    for (const edge of readEdges(file)) {
      if (!edge.spec.startsWith(".") || !relative(appDir, edge.to).startsWith("..")) continue
      if (relative(ROOT, edge.to) !== wireRelative) {
        violations.push(`${relative(ROOT, file)}: the app reaches the repo only through server/wire.ts, not ${edge.spec}`)
      }
    }
  }

  // EXECUTION OWNERSHIP (§8, §11): one Processor may advance many
  // graph-named spaces. Machine assembles executors but cannot become one.
  const processorFile = join(ROOT, "processor", "processor.ts")
  const processorPortFile = join(ROOT, "processor", "port.ts")
  const loopFile = join(ROOT, "processor", "loop.ts")
  const dispatchFile = join(ROOT, "processor", "dispatch.ts")
  const machineFile = join(ROOT, "machine.ts")
  const processorSource = sourceOf(processorFile)
  const loopSource = sourceOf(loopFile)
  const dispatchSource = sourceOf(dispatchFile)
  const machineSource = sourceOf(machineFile)
  const processorClass = classNamed(processorSource, "Processor")
  const loopClass = classNamed(loopSource, "Loop")
  const dispatcherClass = classNamed(dispatchSource, "Dispatcher")
  const machineClass = classNamed(machineSource, "Machine")
  if (processorClass === undefined) {
    violations.push("processor/processor.ts: Processor is the required execution owner")
  } else {
    const names = memberNames(processorClass, processorSource)
    for (const required of ["head", "stepAt", "fork", "appendResult"]) {
      if (!names.has(required)) violations.push(`processor/processor.ts: Processor must own ${required} (§8, §11)`)
    }
    const heads = propertiesTyped(processorClass, processorSource, "HeadPort")
    if (heads.length !== 1 || memberName(heads[0] as ts.ClassElement, processorSource) !== "head") {
      violations.push("processor/processor.ts: Processor must own exactly one selected HeadPort")
    }
    for (const component of ["Loop", "Dispatcher"]) {
      const fields = propertiesTyped(processorClass, processorSource, component)
      if (fields.length !== 1) violations.push(`processor/processor.ts: Processor must compose exactly one ${component}`)
      let constructions = 0
      visit(processorClass, (node) => {
        if (ts.isNewExpression(node) && node.expression.getText(processorSource) === component) constructions += 1
      })
      if (constructions !== 1) violations.push(`processor/processor.ts: Processor must assemble exactly one ${component}`)
    }
  }
  if (loopClass === undefined) {
    violations.push("processor/loop.ts: Loop is the required computation-space scheduler")
  } else {
    const names = memberNames(loopClass, loopSource)
    for (const required of ["frames", "run", "slot", "drive"]) {
      if (!names.has(required)) violations.push(`processor/loop.ts: Loop must own ${required} (§8)`)
    }
    visit(loopClass, (node) => {
      if (ts.isIdentifier(node) && (node.text === "HeadPort" || node.text === "Model")) {
        violations.push(`processor/loop.ts: Loop cannot own the ${node.text} port (§8)`)
      }
    })
  }
  if (dispatcherClass === undefined) {
    violations.push("processor/dispatch.ts: Dispatcher is the required bundle reducer")
  } else {
    const names = memberNames(dispatcherClass, dispatchSource)
    for (const required of ["settleRecordedOutput", "dispatch", "externals"]) {
      if (!names.has(required)) violations.push(`processor/dispatch.ts: Dispatcher must own ${required} (§8)`)
    }
    visit(dispatcherClass, (node) => {
      if (ts.isIdentifier(node) && (node.text === "HeadPort" || node.text === "Model")) {
        violations.push(`processor/dispatch.ts: Dispatcher cannot own the ${node.text} port (§8)`)
      }
    })
  }
  if (machineClass === undefined) {
    violations.push("machine.ts: Machine is the required installation composite")
  } else {
    const names = memberNames(machineClass, machineSource)
    for (const required of ["machineId", "start", "stop"]) {
      if (!names.has(required)) violations.push(`machine.ts: Machine must own ${required} (§11)`)
    }
    for (const forbidden of ["head", "frames", "selectedHead", "stepAt", "fork", "frame", "settle", "join", "joinAt", "commit", "loop", "dispatcher", "dispatch"]) {
      if (names.has(forbidden)) violations.push(`machine.ts: ${forbidden} is Processor execution state, not Machine composition (§8, §11)`)
    }
    const processors = propertiesTyped(machineClass, machineSource, "Processor")
    if (processors.length === 0) violations.push("machine.ts: Machine must compose at least one Processor")
    let constructions = 0
    let parallelJoins = 0
    visit(machineClass, (node) => {
      if (ts.isNewExpression(node) && node.expression.getText(machineSource) === "Processor") constructions += 1
      if (
        ts.isCallExpression(node)
        && ts.isPropertyAccessExpression(node.expression)
        && node.expression.expression.getText(machineSource) === "Promise"
        && node.expression.name.text === "all"
      ) parallelJoins += 1
    })
    if (constructions !== processors.length) violations.push("machine.ts: every declared Processor must be assembled exactly once")
    if (parallelJoins !== 0) violations.push("machine.ts: concurrent branch settlement belongs to Processor, not Machine")
  }

  // The HeadPort contract is Processor-owned; concrete persistence belongs
  // behind adapters. Explicit implements clauses keep structural typing from
  // silently smearing this boundary across layers.
  let headPortDeclarations = 0
  let headPortAdapters = 0
  for (const file of files) {
    const source = sourceOf(file)
    visit(source, (node) => {
      if (ts.isInterfaceDeclaration(node) && node.name.text === "HeadPort") {
        headPortDeclarations += 1
        if (file !== processorPortFile) violations.push(`${relative(ROOT, file)}: HeadPort is declared only at Processor's port boundary`)
      }
      if (!ts.isClassDeclaration(node)) return
      const implementsHead = node.heritageClauses?.some((clause) => (
        clause.token === ts.SyntaxKind.ImplementsKeyword
        && clause.types.some((type) => /(?:^|\.)HeadPort$/.test(type.expression.getText(source)))
      )) ?? false
      if (!implementsHead) return
      if (layerOf(file) !== "adapters") {
        violations.push(`${relative(ROOT, file)}: a concrete HeadPort belongs behind adapters`)
      } else {
        headPortAdapters += 1
      }
    })
  }
  if (headPortDeclarations !== 1) violations.push("processor/port.ts: HeadPort must have exactly one declaration")
  if (headPortAdapters === 0) violations.push("adapters: at least one concrete HeadPort is required")

  // INSTALLATION IDENTITY (§11–12): World is a door, not another identity
  // owner. Its getter must project the Machine-owned nominal identifier.
  const worldFile = join(ROOT, "world", "port.ts")
  const worldSource = sourceOf(worldFile)
  const worldClass = classNamed(worldSource, "World")
  const worldOptions = worldSource.statements.find((statement): statement is ts.TypeAliasDeclaration => (
    ts.isTypeAliasDeclaration(statement) && statement.name.text === "WorldOptions"
  ))
  if (worldOptions !== undefined && ts.isTypeLiteralNode(worldOptions.type)) {
    const ownsIdentity = worldOptions.type.members.some((member) => member.name?.getText(worldSource) === "identity")
    if (ownsIdentity) violations.push("world/port.ts: WorldOptions cannot inject a second installation identity")
  }
  const identity = worldClass?.members.find((member): member is ts.GetAccessorDeclaration => (
    ts.isGetAccessorDeclaration(member) && member.name.getText(worldSource) === "identity"
  ))
  if (identity === undefined || !/return this\.#machine\.machineId\b/.test(identity.getText(worldSource))) {
    violations.push("world/port.ts: World.identity must project Machine.machineId")
  }

  // COMPUTER ROOT (§10): composition alone selects the working root —
  // BERRY_WORKSPACE when set, otherwise the machine directory's workspace;
  // nothing else redirects the standard Computer's mutable filesystem authority.
  const runtimeFile = join(ROOT, "composition", "runtime.ts")
  const runtimeSource = sourceOf(runtimeFile)
  let fixedWorkspace = false
  visit(runtimeSource, (node) => {
    if (
      ts.isVariableDeclaration(node)
      && ts.isIdentifier(node.name)
      && node.name.text === "workspace"
      && node.initializer?.getText(runtimeSource) === 'resolve(this.environment.get("BERRY_WORKSPACE") ?? join(directory, "workspace"))'
    ) fixedWorkspace = true
  })
  if (!fixedWorkspace) violations.push("composition/runtime.ts: Computer root must be BERRY_WORKSPACE ?? join(directory, \"workspace\") (§10)")
  const hostComputerSource = sourceOf(join(ROOT, "adapters", "host-computer.ts"))
  const isolatedComputerText = hostComputerSource.getFullText()
  if (!/const SANDBOX_WORKSPACE = "\/workspace"/.test(isolatedComputerText)) {
    violations.push("adapters/host-computer.ts: isolated Computer must expose the fixed /workspace name (§10)")
  }
  if (!/"--bind", this\.#root, SANDBOX_WORKSPACE/.test(isolatedComputerText) || !/"--chdir", projectedCwd/.test(isolatedComputerText)) {
    violations.push("adapters/host-computer.ts: isolated Computer must bind and enter its one workspace projection (§10)")
  }
  if (!/"--remount-ro", "\/"/.test(isolatedComputerText)) {
    violations.push("adapters/host-computer.ts: isolated Computer synthetic root must be read-only (§10)")
  }

  // FILE SEAM (§5, §10): host paths and graph identity meet in exactly one
  // component. The adapter owns filesystem effects, never Memory writes.
  const fileAdapterFile = join(ROOT, "adapters", "file-system.ts")
  const fileAdapterSource = sourceOf(fileAdapterFile)
  const forbiddenFileAdapterNames = new Set(["Address", "BlockDraft", "Memory", "Payload", "Sequence", "Tree"])
  visit(fileAdapterSource, (node) => {
    if (ts.isIdentifier(node) && forbiddenFileAdapterNames.has(node.text)) {
      violations.push(`adapters/file-system.ts: FileSystem cannot own graph name ${node.text} (§5, §10)`)
    }
  })
  const fileWorldFile = join(ROOT, "world", "files.ts")
  const fileWorldSource = sourceOf(fileWorldFile)
  const fileGraph = classNamed(fileWorldSource, "FileGraph")
  if (fileGraph === undefined) {
    violations.push("world/files.ts: FileGraph is the required external-tree normalization seam")
  } else {
    const names = memberNames(fileGraph, fileWorldSource)
    for (const required of ["read", "readStream", "write"]) {
      if (!names.has(required)) violations.push(`world/files.ts: FileGraph must own ${required} (§5, §10)`)
    }
    for (const legacy of ["capture", "captureStream", "capturePaths", "project"]) {
      if (names.has(legacy)) violations.push(`world/files.ts: FileGraph legacy verb ${legacy} duplicates read/write (§5, §10)`)
    }
  }
  const fileSeamConsumers: Readonly<Record<string, string>> = {
    "composition/seed.ts": "new FileGraph",
    "world/computer-tools.ts": "new FileGraph",
    "world/port.ts": "new FileGraph",
  }
  for (const [file, spelling] of Object.entries(fileSeamConsumers)) {
    if (!readFileSync(join(ROOT, file), "utf8").includes(spelling)) violations.push(`${file}: standard file ingress must use FileGraph (§5, §10)`)
  }
  const runtimeText = readFileSync(runtimeFile, "utf8")
  if ((runtimeText.match(/files: fileGraph/g) ?? []).length !== 2 || !runtimeText.includes("graph: fileGraph")) {
    violations.push("composition/runtime.ts: standard file ingresses must share the one FileGraph for their Memory (§5, §10)")
  }
  const bundleText = readFileSync(join(ROOT, "memory", "bundle.ts"), "utf8")
  if (!bundleText.includes("static export(memory: Memory, roots: readonly Address[])") || !bundleText.includes("import(memory: Memory): readonly Address[]") || /static capture\(|install\(memory:/.test(bundleText)) {
    violations.push("memory/bundle.ts: closed-graph exchange is exactly export/import; encode/decode remain its byte codec (§5)")
  }
  const memoryText = readFileSync(join(ROOT, "memory", "memory.ts"), "utf8")
  if (/VolatileStorage|static volatile\(/.test(memoryText)) {
    violations.push("memory/memory.ts: physical storage implementations and factories belong to adapters (§5)")
  }
  const callDispatcherText = readFileSync(join(ROOT, "processor", "dispatch.ts"), "utf8")
  if (/\benter\(output|semantics\.enter/.test(callDispatcherText)) {
    violations.push("processor/dispatch.ts: scalar call must use the same request/fork/join path as every call bundle (§8)")
  }
  const callProcessorText = readFileSync(join(ROOT, "processor", "processor.ts"), "utf8")
  if (/returnFromFrame|BlockDraft\.result\(frame/.test(callProcessorText)) {
    violations.push("processor/processor.ts: a frame's final Block must be delivered by Loop's one caller-line result, never a private terminal pair (§8)")
  }
  const resolverText = readFileSync(join(ROOT, "processor", "resolver.ts"), "utf8")
  const fileWorldText = readFileSync(fileWorldFile, "utf8")
  const computerPortText = readFileSync(join(ROOT, "world", "computer.ts"), "utf8")
  const computerText = readFileSync(join(ROOT, "world", "computer-tools.ts"), "utf8")
  if (!resolverText.includes("static bindings(content: Content)")) {
    violations.push("processor/resolver.ts: result-local names must be derived from typed binding suffixes (§7)")
  }
  if (!resolverText.includes("MARKDOWN_TARGET")) {
    violations.push("processor/resolver.ts: visible Markdown targets must record their resolved typed edge (§7)")
  }
  // THE DECORATED LABEL (§7): the one lawful punctuation reading is a bound
  // label under `#` or `./`, guarded by the occupied set; any other alias
  // manufacture is a violation
  if (!resolverText.includes("#undecorated(") || !resolverText.includes("#ambiguous.has(") || resolverText.includes("const relative =")) {
    violations.push("processor/resolver.ts: resolution reads a decorated bound label and manufactures no other alias (§7)")
  }
  const compilerText = readFileSync(join(ROOT, "processor", "compile.ts"), "utf8")
  if (!compilerText.includes("#namespaceText") || /call · command|operations\s*=/.test(compilerText)) {
    violations.push("processor/compile.ts: namespace entries may expose structure, never their consumers (§7)")
  }
  if ((computerText.match(/required: \["command"\]/g) ?? []).length !== 2 || computerText.includes("LAUNCH_CHOICE") || computerText.includes('args["program"]')) {
    violations.push("world/computer-tools.ts: bash and spawn expose one command field (§10)")
  }
  // THE PROGRAM IN THE LINE (§10): run and spawn take one shell line, and a
  // program stands in it by its resolved word — no argv beside the line
  if (computerText.includes('name: "run"') || computerText.includes("class RunTool") || !computerText.includes('name: "bash"') || computerText.includes('name: "computer"') || !computerText.includes("addresses no bytes or text: a program in a command line is an immutable value") || /args: \{ type: "array"/.test(computerText)) {
    violations.push("world/computer-tools.ts: bash and spawn are one shell line with programs standing in it by their words — one bounded Tool, one persistent Tool, never an argv beside the line (§10)")
  }
  if (/ToolDefinition|implements Tool|ComputerSessions|Memory|FileGraph/.test(computerPortText)) {
    violations.push("world/computer.ts: the external Computer port cannot contain Tool implementations or graph/session dependencies (§10)")
  }
  const hostComputerText = readFileSync(join(ROOT, "adapters", "host-computer.ts"), "utf8")
  const launchText = readFileSync(join(ROOT, "world", "launch.ts"), "utf8")
  if (computerText.includes("BoundedComputerTool") || computerText.includes("#language") || !computerText.includes("class BashTool implements Tool") || !computerText.includes("new BashTool(options, spawn)")) {
    violations.push("world/computer-tools.ts: bash is the one bounded Tool contract composed over the one session mechanism, with background bash riding the one spawn contract (§10)")
  }
  if (!computerText.includes("class OutputProjection") || !computerText.includes("this.#output.content(result")) {
    violations.push("world/computer-tools.ts: bounded Tools must share only their completed-output projection (§10)")
  }
  if (!hostComputerText.includes('["/bin/bash", "-o", "pipefail", "-lc", command]') || hostComputerText.includes('"/bin/sh", "-lc"') || !launchText.includes('kind: "command"; command: string') || launchText.includes('kind: "bash"; command')) {
    violations.push("Computer: one launch kind, every line under Bash with pipefail, on the standing process port (§10)")
  }
  const processorPortText = readFileSync(processorPortFile, "utf8")
  const dispatcherText = readFileSync(dispatchFile, "utf8")
  if (/ContextCompiler|Resolver|Dispatcher|\bclass\s/.test(processorPortText)) {
    violations.push("processor/port.ts: the outside contract cannot contain Processor subsystems or implementations (§14)")
  }
  if (!processorPortText.includes("references: ReadonlyMap<string, Address>") || processorPortText.includes("addresses: ReadonlyMap")) {
    violations.push("processor/port.ts: ToolRequest must expose only this call's resolved references (§7, §10)")
  }
  if (!resolverText.includes("argumentReferences(value: Json)") || !dispatcherText.includes("decoded.addresses.argumentReferences(call.args)") || !dispatcherText.includes("transported(address)")) {
    violations.push("processor: explicit argument addresses must resolve — and receipts project to their transported value — before outside dispatch (§7, §10)")
  }
  if ((fileWorldText.match(/bindings: \[path\]/g) ?? []).length !== 5) {
    violations.push("world/files.ts: read_file, edit_file, read_directory, write_directory and write_file (both forms share its one return) must bind each returned path to its typed value (§7, §10, §13)")
  }
  if (!fileWorldText.includes('name: "read_file"') || !fileWorldText.includes('name: "write_file"') || !fileWorldText.includes('name: "edit_file"') || !fileWorldText.includes('name: "read_directory"') || !fileWorldText.includes('name: "write_directory"') || /name: "pin_(?:file|tree)"|name: "write_tree"/.test(fileWorldText)) {
    violations.push("world/files.ts: the filesystem ACI is exactly read_file, write_file, edit_file, read_directory and write_directory (§10)")
  }
  if (!computerText.includes('kind: "files", bindings:')) {
    violations.push("world/computer-tools.ts: declared files must bind their paths to their typed values (§7, §10)")
  }
  const mcpClientText = readFileSync(join(ROOT, "seed", "mcp-client"), "utf8")
  const mcpGatewayText = readFileSync(join(ROOT, "seed", "mcp-gateway"), "utf8")
  const mcpTeachingText = readFileSync(join(ROOT, "seed", "mcp-stdio.md"), "utf8")
  const systemTeachingText = readFileSync(join(ROOT, "seed", "system.md"), "utf8")
  if (!mcpClientText.includes("Request.parse(Buffer.concat(chunks))") || !mcpClientText.includes('new ClientFault("input_invalid", "input must be valid JSON")')) {
    violations.push("seed/mcp-client: malformed stdin must end as the public input_invalid terminal (§10)")
  }
  if (!mcpGatewayText.includes('new PublicFault("socket_live"') || !mcpGatewayText.includes("if (this.ownsSocket) await unlink(this.socket)")) {
    violations.push("seed/mcp-gateway: the gateway must own live/stale socket arbitration and cleanup (§10)")
  }
  if (!mcpTeachingText.includes("Never unlink its socket with `bash`") || /Markdown image|attached in chat|Glass/.test(mcpTeachingText)) {
    violations.push("seed/mcp-stdio.md: the routine must preserve socket ownership without owning client presentation (§10, §13)")
  }
  if (!systemTeachingText.includes("open composition uses `load`") || !systemTeachingText.includes("closed composition uses `call`") || !systemTeachingText.includes("one brief handoff sentence—no recap")) {
    violations.push("seed/system.md: routines must expose both composition forms and returned deliverables must have one boundary (§7)")
  }
  if (!systemTeachingText.includes("mutable external files or processes require `computer.md`") || !systemTeachingText.includes("Applicable teachings compose")) {
    violations.push("seed/system.md: structural routine selection must compose the remaining teachings (§7)")
  }
  const systemTeachingProse = systemTeachingText.replace(/\s+/g, " ")
  if (!systemTeachingProse.includes("Maintain one standing complete candidate") || !systemTeachingProse.includes("same candidate under the same observation") || !systemTeachingProse.includes("smallest change causally derived from that condition")) {
    violations.push("seed/system.md: the root system must retain a candidate and converge from observed defects (§7)")
  }
  if (!systemTeachingText.includes("a fork, not a deliberation") || !systemTeachingText.includes("finite obligation set")) {
    violations.push("seed/system.md: the root system must derive finite obligations and fork measurable candidates (§7)")
  }

  const serverText = readFileSync(join(ROOT, "server", "server.ts"), "utf8")
  const pageText = readFileSync(join(ROOT, "server", "page.ts"), "utf8")
  if (!pageText.includes('referenced.body.kind === "bytes" || Tree.of(referenced) !== undefined')) {
    violations.push("server/page.ts: the attachment aperture must be exactly Payload or Tree (§13)")
  }
  if (!serverText.includes('block?.body.kind !== "bytes" && Tree.of(block) === undefined')) {
    violations.push("server/server.ts: attachment ingress must admit exactly Payload or Tree (§13)")
  }
  const attachmentText = readFileSync(join(ROOT, "clients", "app", "src", "attachments.tsx"), "utf8")
  if (!attachmentText.includes('from "./entry.ts"') || /export type AttachmentEntry\s*=/.test(attachmentText)) {
    violations.push("clients/app/src/attachments.tsx: attachment identity must come from the pure entry projection (§13)")
  }
  if (!attachmentText.includes('lone.kind === "audio"') || !attachmentText.includes('<DomMedia tag="audio" uri={lone.uri}') || !attachmentText.includes("{metaLabel(entry)}")) {
    violations.push("clients/app/src/attachments.tsx: the one attachment Gallery must render lone audio inline and the one document chip its metadata from the shared entry (§13)")
  }
  const entryText = readFileSync(join(ROOT, "clients", "app", "src", "entry.ts"), "utf8")
  for (const required of ["entryOfBlock", "entriesOf", "treeChildren"]) {
    if (!entryText.includes(required)) violations.push(`clients/app/src/entry.ts: attachment projection must own ${required} (§13)`)
  }
  const feedText = readFileSync(join(ROOT, "clients", "app", "src", "feed.ts"), "utf8")
  const bindingViewText = readFileSync(join(ROOT, "clients", "app", "src", "bindings.ts"), "utf8")
  const rowsText = readFileSync(join(ROOT, "clients", "app", "src", "rows.tsx"), "utf8")
  if (!bindingViewText.includes("resultBindings") || !feedText.includes("resultBindings(body.content)")) {
    violations.push("Glass: result attachment evidence must derive from the exact ordered binding suffix (§7, §13)")
  }
  if (!feedText.includes("explicitlyPlaced.has(value)") || !feedText.includes('kind: "attachments"')) {
    violations.push("clients/app/src/feed.ts: explicit placement must own a value over its default result evidence (§13)")
  }
  if (!rowsText.includes('item.kind === "attachments"') || !rowsText.includes("<Gallery entries={entries}")) {
    violations.push("clients/app/src/rows.tsx: result evidence must use the one attachment Gallery (§13)")
  }

  return violations
}

if (process.argv[1] !== undefined && import.meta.url.endsWith(process.argv[1].split("/").pop() as string)) {
  const violations = checkArchitecture()
  for (const held of violations) console.error(`arch: ${held}`)
  if (violations.length > 0) {
    console.error(`arch: ${violations.length} violation(s) — the layer rules are the architecture; fix the code or amend the table consciously`)
    process.exit(1)
  }
  console.log("arch: every layer rule holds")
}
