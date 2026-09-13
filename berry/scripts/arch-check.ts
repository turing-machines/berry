import { existsSync, readFileSync, readdirSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const violations: string[] = []

const files = (directory: string): readonly string[] => readdirSync(resolve(root, directory), { withFileTypes: true })
  .filter((entry) => entry.isFile() && /\.(ts|tsx|cjs)$/.test(entry.name))
  .map((entry) => `${directory}/${entry.name}`)
  .sort()

const source = (file: string): string => readFileSync(resolve(root, file), "utf8")
const imports = (file: string): readonly string[] => [...source(file).matchAll(/(?:from\s+|(?:require|import)\s*\(\s*|import\s*)["']([^"']+)["']/g)].map((match) => match[1] as string)

const permit = (file: string, allowed: (specifier: string) => boolean): void => {
  for (const specifier of imports(file)) if (!allowed(specifier)) violations.push(`${file} imports forbidden ${specifier}`)
}

const hostUtilities = new Set(["cli.ts", "env.ts", "log.ts"])
const pureUtility = (specifier: string): boolean => /^\.\.?\/utils\//.test(specifier) && !hostUtilities.has(specifier.split("/").at(-1)!)
for (const file of [...files("seed/browser"), ...files("seed/mcp")]) {
  permit(file, specifier => specifier.startsWith("node:") || specifier.startsWith("../../utils/"))
}
for (const file of files("utils")) {
  permit(file, (specifier) => specifier.startsWith("./") && !specifier.includes("..") && (hostUtilities.has(file.slice("utils/".length)) || !hostUtilities.has(specifier.slice(2)))
    || (["utils/env.ts", "utils/log.ts"].includes(file) && specifier === "node:fs")
    || (file === "utils/log.ts" && specifier === "node:util")
    || (file === "utils/parse-json.cjs" && specifier === "jsonrepair"))
}

for (const file of files("memory")) {
  permit(file, (specifier) => specifier.startsWith("./") || ["bytes.ts", "errors.cjs", "hex.ts", "observation.ts"].some((name) => specifier === `../utils/${name}`) || (file === "memory/address.ts" && specifier === "node:crypto"))
}

for (const file of files("processor")) {
  permit(file, (specifier) => specifier.startsWith("./") || specifier.startsWith("../memory/") || specifier === "../model.ts" || pureUtility(specifier))
}

permit("model.ts", pureUtility)
permit("public.ts", specifier => ["./composition/runtime.ts", "./server/server.ts", "./server/access.ts", "./adapters/model-catalog.ts", "./adapters/model-factory.ts", "./adapters/file-system.ts", "./adapters/docker-sandbox.ts", "./adapters/docker-resources.ts", "./adapters/docker-resolver.ts", "./adapters/docker-workspace.ts", "./adapters/linux-disk.ts", "./adapters/linux-resource-pool.ts", "./adapters/machine-checkpoint.ts", "./model.ts", "./world/computer.ts", "./world/files.ts"].includes(specifier))
permit("adapters/machine-checkpoint.ts", specifier => specifier.startsWith("node:") || specifier.startsWith("../memory/") || specifier === "./file-storage.ts" || specifier === "../utils/parse-json.cjs")
permit("adapters/linux-disk.ts", specifier => specifier.startsWith("node:") || specifier === "../utils/parse-json.cjs")
permit("adapters/linux-resource-pool.ts", specifier => specifier.startsWith("node:"))
permit("adapters/process-browser.ts", specifier => specifier.startsWith("node:") || pureUtility(specifier) || ["../world/browser.ts", "../world/cast.ts"].includes(specifier))
permit("adapters/chromium-host.ts", specifier => specifier.startsWith("node:") || specifier === "../utils/parse-json.cjs" || specifier === "./browser-controls.ts")
permit("adapters/browser-controls.ts", () => false)
permit("adapters/page-protocol.cjs", () => false)
for (const file of ["adapters/docker-sandbox.ts", "adapters/docker-guardian.ts", "adapters/docker-workspace.ts", "adapters/docker-resolver.ts"]) {
  permit(file, specifier => specifier.startsWith("node:") || specifier === "../utils/parse-json.cjs" || ["./docker-guardian.ts", "./docker-workspace.ts", "./docker-sandbox.ts", "./docker-resolver.ts"].includes(specifier))
}
for (const file of ["adapters/docker-resources.ts", "adapters/docker-bridge.ts", "adapters/docker-file-value.ts", "adapters/docker-reset.ts"]) {
  permit(file, specifier => specifier.startsWith("node:") || ["./docker-sandbox.ts", "./docker-file-value.ts", "./docker-reset.ts", "./erase-directory.ts", "./host-computer.ts", "./file-system.ts", "../utils/parse-json.cjs", "../world/files.ts", "../world/computer.ts"].includes(specifier))
}

permit("composition/governor.ts", specifier => ["../memory/address.ts", "../memory/memory.ts", "../model.ts", "../processor/record.ts", "../processor/registers.ts", "../processor/processor.ts"].includes(specifier) || pureUtility(specifier))
if (/reasoningFloor|reasoning_floor|\.provider\.protocol/.test(source("composition/runtime.ts"))) violations.push("composition/runtime.ts lowers model effort to endpoint capabilities; this belongs to adapters")

for (const file of ["machine.ts", "model.ts", "clients/desktop/main.cjs", "clients/desktop/browser-host.cjs", ...["adapters", "compiler", "processor", "world", "server", "indexer", "composition", "infra", "scripts", "clients/app/src", "utils", "seed/browser", "seed/mcp"].flatMap(files)].filter((file) => file !== "utils/parse-json.cjs")) {
  if (/\bJSON\s*\.\s*parse\s*\(/.test(source(file)) || /\bresponse\s*\.\s*json\s*\(/.test(source(file))) violations.push(`${file} bypasses the shared JSON parser`)
  if (imports(file).some((specifier) => specifier === "jsonrepair" || specifier.startsWith("jsonrepair/"))) violations.push(`${file} bypasses the shared JSON repair owner`)
}

for (const file of files("compiler")) {
  if (file === "compiler/link.ts") permit(file, (specifier) => specifier.startsWith("../memory/"))
  else if (file === "compiler/compile.ts") permit(file, (specifier) => specifier.startsWith("./") || specifier.startsWith("../processor/") || specifier === "../model.ts" || pureUtility(specifier))
  else if (file === "compiler/source-format.ts") permit(file, (specifier) => specifier.startsWith("../processor/") || specifier === "../model.ts" || pureUtility(specifier) || specifier === "yaml")
  else violations.push(`${file} has no compiler-layer import law`)
}
permit("machine.ts", (specifier) => specifier.startsWith("./memory/") || specifier.startsWith("./processor/") || specifier === "./model.ts" || pureUtility(specifier))

const modelAdapters = new Set(["scripted-model.ts", "responses-codec.ts", "responses-model.ts", "model-diagnostics.ts", "model-scheduler.ts", "model-factory.ts"])
permit("adapters/model-catalog.ts", specifier => specifier === "../model.ts" || specifier === "node:fs" || specifier === "yaml")
for (const name of modelAdapters) {
  permit(`adapters/${name}`, (specifier) => specifier.startsWith("./") && modelAdapters.has(specifier.slice(2))
    || specifier === "../model.ts" || (name === "model-factory.ts" && specifier === "./model-catalog.ts")
    || specifier.startsWith("../utils/") || specifier === "openai" || specifier.startsWith("openai/")
    || (name === "responses-model.ts" && ["node:timers/promises", "node:crypto"].includes(specifier)))
}

for (const file of files("world")) {
  permit(file, (specifier) => specifier.startsWith("./") || specifier.startsWith("../memory/") || specifier.startsWith("../processor/") || specifier === "../model.ts" || pureUtility(specifier) || specifier === "../machine.ts")
}

for (const file of files("server")) {
  permit(file, (specifier) => specifier.startsWith("./") || specifier.startsWith("../memory/") || specifier.startsWith("../processor/") || specifier.startsWith("../world/") || specifier.startsWith("../utils/") || specifier.startsWith("node:") || specifier === "ws")
}

const absent = [
  "json.cjs", "json.d.cts", "processor/json.ts", "processor/hex.ts", "processor/media.ts", "memory/observation.ts", "adapters/http-response.ts", "infra/cli.ts", "infra/env.ts", "infra/log.ts", "clients/desktop/external-url.cjs",
  "memory/codec.ts",
  "memory/payload.ts",
  "memory/tree.ts",
  "link.ts",
  "composition/compiler.ts",
  "composition/source-format.ts",
  "processor/loop.ts",
  "processor/port.ts",
  "processor/projector.ts",
  "processor/executor.ts",
  "processor/model.ts",
  "model/catalog.ts",
  "adapters/assemble.ts",
  "adapters/chat-wire.ts",
  "adapters/dialect.ts",
  "adapters/openai.ts",
  "adapters/openrouter.ts",
  "adapters/command-model.ts",
  "adapters/model-executor.ts",
  "adapters/host-clock.ts",
  "adapters/http-diagnostic.ts",
  "adapters/recall.ts",
  "adapters/serper.ts",
  "server/page.ts",
  "server/route.ts",
  "server/view.ts",
  "world/port.ts",
  "world/tool.ts",
  "world/bash-executor.ts",
  "seed/command.md",
]
for (const file of absent) if (existsSync(resolve(root, file))) violations.push(`${file} is a retired legacy mechanism`)
if (existsSync(resolve(root, "model"))) violations.push("model/ is retired; the shared contract is model.ts")
if (existsSync(resolve(root, "spec"))) violations.push("spec is retired")

// The runtime never reads the bench, the research or the results: the eval oracle cannot reach a live decision.
for (const file of ["machine.ts", "model.ts", ...["memory", "processor", "world", "composition", "adapters", "compiler", "server"].flatMap(files)]) {
  if (imports(file).some(specifier => /(^|\/)(cloud|berry-cloud)(\/|$)/.test(specifier))) violations.push(`${file} imports private hosting code`)
  if (imports(file).some((specifier) => /(^|\/)(bench|research|results)(\/|$)/.test(specifier))) violations.push(`${file} imports the bench, the research or the results`)
}
// A provider adapter carries the wire, never a machine observation or a frame's decision.
for (const name of modelAdapters) {
  if (/source:\s*"machine"|Machine observation|lastGeneration\s*:/.test(source(`adapters/${name}`))) violations.push(`adapters/${name} constructs a machine observation or a frame's decision`)
}
// Compilation is pure: it reads the record, never the clock, the processes or the files of the host.
if (/performance\.now|Date\.now|process\.(env|cwd|pid|hrtime)|readFileSync|readdirSync/.test(source("processor/compile.ts"))) violations.push("processor/compile.ts samples host state")
// The governor is policy over the record, never a caller of a model.
if (/\.generate\(/.test(source("composition/governor.ts"))) violations.push("composition/governor.ts calls a model")

const processor = source("processor/processor.ts")
if (processor.includes(".generate(") || processor.includes(".execute(")) violations.push("Processor invokes an execution unit; Machine alone schedules execution")
if (!processor.includes("step(state: ProcessorState, generation: Generation, head: Address = state.registers.head)")) violations.push("Processor step does not consume a prepared snapshot, Generation and append head")

const machine = source("machine.ts")
if (!machine.includes("this.#model(compiled.target, registers).generate(compiled.context, cancellation)")) violations.push("Machine does not own Context → Model scheduling")
if (!machine.includes("this.#processor.step(state, generation, scope.head())")) violations.push("Machine does not commit Generation through Processor snapshot admission")

const world = source("world/world.ts")
if (!world.includes("this.#machine.input(content)")) violations.push("World does not commit operator input through Machine")
if (world.includes("new Memory(") || world.includes("new Processor(")) violations.push("World constructs a lower-layer owner")

const legacyWords = /\b(Tree|Payload|ToolPort|HeadPort|CompilerLimits|BlockDraft|MemoryDomain)\b/
for (const file of [...files("memory"), ...files("compiler"), ...files("processor"), "model.ts", "machine.ts", ...files("world")]) {
  if (legacyWords.test(source(file))) violations.push(`${file} names a retired legacy abstraction`)
}

if (violations.length > 0) {
  for (const violation of violations) console.error(violation)
  process.exitCode = 1
} else {
  console.log(`architecture ok: ${[...files("memory"), ...files("compiler"), ...files("processor"), "model.ts", "machine.ts", ...files("world")].length} core files`)
}
