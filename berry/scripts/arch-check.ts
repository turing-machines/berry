import { existsSync, readFileSync, readdirSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const violations: string[] = []

const files = (directory: string): readonly string[] => readdirSync(resolve(root, directory), { withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
  .map((entry) => `${directory}/${entry.name}`)
  .sort()

const source = (file: string): string => readFileSync(resolve(root, file), "utf8")
const imports = (file: string): readonly string[] => [...source(file).matchAll(/from\s+["']([^"']+)["']/g)].map((match) => match[1] as string)

const permit = (file: string, allowed: (specifier: string) => boolean): void => {
  for (const specifier of imports(file)) if (!allowed(specifier)) violations.push(`${file} imports forbidden ${specifier}`)
}

for (const file of files("memory")) {
  permit(file, (specifier) => specifier.startsWith("./") || (file === "memory/address.ts" && specifier === "node:crypto"))
}

for (const file of files("processor")) {
  permit(file, (specifier) => specifier.startsWith("./") || specifier.startsWith("../memory/"))
  if (/\bsystem\b/.test(source(file))) violations.push(`${file} leaks a provider message role into Processor`)
}

if (/\bsystem\b/.test(source("server/wire.ts"))) violations.push("server/wire.ts exposes a provider message role as machine state")

for (const file of files("compiler")) {
  if (file === "compiler/link.ts") permit(file, (specifier) => specifier.startsWith("../memory/"))
  else if (file === "compiler/compile.ts") permit(file, (specifier) => specifier.startsWith("./") || specifier.startsWith("../processor/"))
  else if (file === "compiler/source-format.ts") permit(file, (specifier) => specifier.startsWith("../processor/") || specifier === "yaml")
  else violations.push(`${file} has no compiler-layer import law`)
}
permit("machine.ts", (specifier) => specifier.startsWith("./memory/") || specifier.startsWith("./processor/"))

for (const file of files("world")) {
  permit(file, (specifier) => specifier.startsWith("./") || specifier.startsWith("../memory/") || specifier.startsWith("../processor/") || specifier === "../machine.ts")
}

for (const file of files("server")) {
  permit(file, (specifier) => specifier.startsWith("./") || specifier.startsWith("../memory/") || specifier.startsWith("../processor/") || specifier.startsWith("../world/") || specifier.startsWith("../infra/") || specifier.startsWith("node:") || specifier === "ws")
}

const absent = [
  "memory/codec.ts",
  "memory/payload.ts",
  "memory/tree.ts",
  "link.ts",
  "composition/compiler.ts",
  "composition/source-format.ts",
  "processor/loop.ts",
  "processor/port.ts",
  "processor/projector.ts",
  "model/model.ts",
  "adapters/assemble.ts",
  "adapters/chat-wire.ts",
  "adapters/dialect.ts",
  "adapters/openai.ts",
  "adapters/openrouter.ts",
  "adapters/command-model.ts",
  "adapters/host-clock.ts",
  "adapters/http-diagnostic.ts",
  "adapters/recall.ts",
  "adapters/serper.ts",
  "server/page.ts",
  "server/route.ts",
  "server/view.ts",
  "world/port.ts",
  "world/tool.ts",
  "seed/command.md",
]
for (const file of absent) if (existsSync(resolve(root, file))) violations.push(`${file} is a retired legacy mechanism`)
if (existsSync(resolve(root, "spec"))) violations.push("spec is retired")

const processor = source("processor/processor.ts")
if (processor.includes(".generate(") || processor.includes(".execute(")) violations.push("Processor invokes an execution unit; Machine alone schedules execution")
if (!processor.includes("step(state: ProcessorState, generation: Generation)")) violations.push("Processor step does not consume one prepared state and Generation")

const machine = source("machine.ts")
if (!machine.includes("binding.executor.execute(compiled.context, compiled.target, registers, signal)")) violations.push("Machine does not own Context → Generation scheduling")
if (!machine.includes("this.#processor.step(state, generation)")) violations.push("Machine does not commit Generation through Processor step")

const modelExecutor = source("adapters/model-executor.ts")
if (!modelExecutor.includes(".generate(context, signal)")) violations.push("ModelExecutor does not own Model generation")

const world = source("world/world.ts")
if (!world.includes("this.#machine.input(content)")) violations.push("World does not commit operator input through Machine")
if (world.includes("new Memory(") || world.includes("new Processor(")) violations.push("World constructs a lower-layer owner")

const legacyWords = /\b(Tree|Payload|ToolPort|HeadPort|CompilerLimits|BlockDraft|MemoryDomain)\b/
for (const file of [...files("memory"), ...files("compiler"), ...files("processor"), "machine.ts", ...files("world")]) {
  if (legacyWords.test(source(file))) violations.push(`${file} names a retired legacy abstraction`)
}

if (violations.length > 0) {
  for (const violation of violations) console.error(violation)
  process.exitCode = 1
} else {
  console.log(`architecture ok: ${[...files("memory"), ...files("compiler"), ...files("processor"), "machine.ts", ...files("world")].length} core files`)
}
