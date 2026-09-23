import { existsSync, readFileSync, readdirSync } from "node:fs"
import { dirname, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const violations: string[] = []

const files = (directory: string): readonly string[] => readdirSync(resolve(root, directory), { withFileTypes: true })
  .flatMap(entry => entry.isDirectory() ? files(`${directory}/${entry.name}`)
    : entry.isFile() && /\.(ts|tsx|cjs)$/.test(entry.name) ? [`${directory}/${entry.name}`] : [])
  .sort()

const source = (file: string): string => readFileSync(resolve(root, file), "utf8")
const imports = (file: string): readonly string[] => [...source(file).matchAll(/(?:from\s+|(?:require|import)\s*\(\s*|import\s*)["']([^"']+)["']/g)].map((match) => match[1] as string)

const permit = (file: string, allowed: (specifier: string) => boolean): void => {
  for (const specifier of imports(file)) if (!allowed(specifier)) violations.push(`${file} imports forbidden ${specifier}`)
}

const hostUtilities = new Set(["cli.ts", "env.ts", "log.ts"])
// llmjson is an extractable library. Even generic Berry utilities enter through
// its explicit validator/generator ports, never an import back into the host.
for (const file of files("llmjson")) permit(file, specifier => specifier.startsWith("./") && !specifier.includes(".."))
const pureUtility = (specifier: string): boolean => /^\.\.?\/utils\//.test(specifier) && !hostUtilities.has(specifier.split("/").at(-1)!)
for (const file of [...files("seed/browser"), ...files("seed/mcp")]) {
  permit(file, specifier => specifier.startsWith("node:") || specifier.startsWith("../../utils/"))
}
for (const file of files("seed/terminal")) {
  permit(file, specifier => specifier.startsWith("node:") || specifier.startsWith("./") || specifier.startsWith("../../utils/")
    || ["node-pty", "ws", "@xterm/headless", "@xterm/addon-serialize"].includes(specifier))
}
for (const file of files("utils")) {
  permit(file, (specifier) => specifier.startsWith("./") && !specifier.includes("..") && (hostUtilities.has(file.slice("utils/".length)) || !hostUtilities.has(specifier.slice(2)))
    || (["utils/env.ts", "utils/log.ts"].includes(file) && specifier === "node:fs")
    || (file === "utils/log.ts" && specifier === "node:util")
    || (file === "utils/parse-json.cjs" && specifier === "jsonrepair")
    || (file === "utils/markdown.ts" && specifier === "markdown-it"))
}

for (const file of files("memory")) {
  permit(file, (specifier) => specifier.startsWith("./") || ["bytes.ts", "errors.cjs", "hex.ts", "observation.ts"].some((name) => specifier === `../utils/${name}`) || (file === "memory/address.ts" && specifier === "node:crypto"))
}

for (const file of files("processor")) {
  permit(file, (specifier) => specifier.startsWith("./") || specifier.startsWith("../memory/") || specifier === "../model.ts" || pureUtility(specifier))
}

permit("model.ts", pureUtility)
permit("public.ts", specifier => specifier === "./world/world.ts" || ["./world/audio.ts", "./adapters/audio/remote.ts", "./adapters/audio/remote-speech.ts", "./adapters/transport/runtime-executor.ts", "./adapters/transport/runtime-channel.ts", "./adapters/storage/linux-writer-lock.ts", "./adapters/storage/writer-lock.ts", "./composition/machine-host.ts", "./composition/runtime-pool.ts", "./composition/runtime-compatibility.ts", "./world/embedding.ts", "./adapters/embeddings/tei.ts", "./composition/service-access.ts", "./adapters/web/serper-search.ts", "./world/search.ts", "./composition/runtime.ts", "./composition/voice-calls.ts", "./adapters/models/remote/live-socket.ts", "./world/voice-call.ts", "./world/media-session.ts", "./world/recording.ts", "./world/media.ts", "./adapters/media/webrtc-peer.ts", "./server/server.ts", "./server/access.ts", "./server/wire.ts", "./adapters/models/model-catalog.ts", "./adapters/models/model-factory.ts", "./adapters/computer/file-system.ts", "./adapters/computer/docker/docker-sandbox.ts", "./adapters/computer/docker/docker-resources.ts", "./adapters/computer/docker/docker-resolver.ts", "./adapters/computer/docker/docker-workspace.ts", "./adapters/resources/linux-disk.ts", "./adapters/resources/linux-resource-pool.ts", "./adapters/resources/runtime-usage.ts", "./adapters/resources/file-io.ts", "./adapters/storage/machine-checkpoint.ts", "./adapters/storage/checkpoint-archive.ts", "./adapters/secrets/host-custody.ts", "./adapters/secrets/cloud-custody.ts", "./model.ts", "./world/computer.ts", "./world/files.ts", "./utils/log.ts"].includes(specifier))
// Resolve adapter grants by target, independent of directory depth. Every
// concrete adapter must have a law; moving a file cannot hide it from review.
const checkedAdapters = new Set<string>()
const adapter = (file: string, allowed: (target: string) => boolean): void => {
  checkedAdapters.add(file)
  permit(file, specifier => allowed(specifier.startsWith(".")
    ? relative(root, resolve(root, dirname(file), specifier)).replaceAll("\\", "/") : specifier))
}
const node = (target: string): boolean => target.startsWith("node:")
const utility = (target: string): boolean => target.startsWith("utils/") && !hostUtilities.has(target.slice(6))
const storage = "adapters/storage/"
const computer = "adapters/computer/"
const docker = `${computer}docker/`
const browser = "adapters/browser/"
for (const file of files("adapters/audio")) adapter(file, target => node(target) || utility(target) || target === "world/audio.ts" || target.startsWith("adapters/audio/") || (file === "adapters/audio/remote-speech.ts" && (target === "ws" || target === "model.ts")))
adapter("adapters/media/pcm-pacer.ts", () => false)
adapter("adapters/media/webrtc-road.ts", target => ["node:module", "node:perf_hooks", "werift", "opusscript", "world/media.ts", "adapters/media/pcm-pacer.ts"].includes(target) || utility(target))
adapter("adapters/media/webrtc-worker.ts", target => ["node:worker_threads", "adapters/media/webrtc-road.ts"].includes(target) || utility(target))
adapter("adapters/media/webrtc-peer.ts", target => ["node:worker_threads", "world/media.ts", "adapters/media/webrtc-road.ts"].includes(target) || utility(target))
adapter(`${storage}machine-checkpoint.ts`, target => node(target) || target.startsWith("memory/") || [ `${storage}file-storage.ts`, "utils/parse-json.cjs", "adapters/resources/file-snapshot.ts" ].includes(target))
adapter(`${storage}checkpoint-archive.ts`, target => node(target) || ["tar", `${storage}machine-checkpoint.ts`].includes(target))
adapter(`${storage}file-persistence.ts`, target => node(target) || target.startsWith("memory/") || target === "machine.ts" || target === `${storage}file-storage.ts`)
for (const name of ["file-storage.ts", "volatile-storage.ts", "volatile-head.ts"]) {
  adapter(`${storage}${name}`, target => node(target) || target.startsWith("memory/") || target === "machine.ts")
}
adapter(`${storage}writer-lock.ts`, () => false)
adapter(`${storage}linux-writer-lock.ts`, target => node(target) || target === `${storage}writer-lock.ts`)
adapter(`${storage}erase-directory.ts`, node)
adapter("adapters/resources/linux-disk.ts", target => node(target) || target === "utils/parse-json.cjs")
adapter("adapters/resources/linux-resource-pool.ts", node)
adapter("adapters/resources/runtime-usage.ts", target => target === "node:perf_hooks")
adapter("adapters/resources/file-io.ts", () => false)
adapter("adapters/resources/file-snapshot.ts", node)
adapter(`${browser}process-browser.ts`, target => node(target) || utility(target) || ["world/browser.ts", "world/cast.ts"].includes(target))
adapter(`${browser}chromium-host.ts`, target => node(target) || ["utils/parse-json.cjs", `${browser}browser-controls.ts`, `${browser}browser-profile.ts`, `${browser}page-protocol.cjs`].includes(target))
adapter(`${browser}browser-profile.ts`, target => node(target) || target === "utils/parse-json.cjs")
adapter(`${browser}browser-controls.ts`, () => false)
adapter(`${browser}page-protocol.cjs`, () => false)
for (const name of ["docker-sandbox.ts", "docker-guardian.ts", "docker-workspace.ts", "docker-resolver.ts"]) {
  adapter(`${docker}${name}`, target => node(target) || target === "utils/parse-json.cjs"
    || ["docker-guardian.ts", "docker-workspace.ts", "docker-sandbox.ts", "docker-resolver.ts"].some(name => target === `${docker}${name}`))
}
for (const name of ["docker-resources.ts", "docker-bridge.ts", "docker-file-value.ts", "docker-file-channel.ts", "docker-reset.ts"]) {
  adapter(`${docker}${name}`, target => node(target)
    || ["docker-sandbox.ts", "docker-file-value.ts", "docker-file-channel.ts", "docker-reset.ts"].some(name => target === `${docker}${name}`)
    || [`${storage}erase-directory.ts`, `${computer}host-computer.ts`, `${computer}file-system.ts`, "utils/parse-json.cjs", "world/files.ts", "world/computer.ts"].includes(target))
}
adapter(`${computer}host-computer.ts`, target => node(target) || utility(target)
  || ["world/computer.ts", `${computer}host-platform.ts`, `${storage}erase-directory.ts`].includes(target))
adapter(`${computer}host-platform.ts`, target => node(target) || ["world/computer.ts", `${computer}linux-processes.ts`].includes(target))
adapter(`${computer}linux-processes.ts`, target => node(target) || target === "world/computer.ts")
adapter(`${computer}file-system.ts`, target => node(target) || utility(target) || ["world/files.ts", "adapters/resources/file-io.ts", "adapters/resources/file-snapshot.ts"].includes(target))
for (const file of files("adapters/embeddings")) adapter(file, target => node(target) || utility(target) || ["world/embedding.ts", "openai"].includes(target))
// A secrets vendor speaks the one port and its own wire: node's crypto and files for the sealed store, fetch for a vault
// served over HTTP; nothing of the record, the processor or another adapter, so no value can reach them by an import.
for (const file of files("adapters/secrets")) adapter(file, target => node(target) || ["world/secrets.ts", "utils/parse-json.cjs"].includes(target) || target.startsWith("adapters/secrets/"))
adapter("adapters/scheduling/host-yield.ts", node)
adapter("adapters/documents/pdf-text.ts", target => ["pdfjs-dist/legacy/build/pdf.mjs", "utils/media.ts", "world/files.ts"].includes(target))
adapter("adapters/transport/runtime-channel.ts", target => node(target) || utility(target))
adapter("adapters/transport/runtime-executor.ts", target => node(target) || utility(target) || target === "adapters/transport/runtime-channel.ts")
for (const file of files("adapters/web")) {
  if (file === "adapters/web/public-http.ts") { adapter(file, node); continue }
  if (file === "adapters/web/link-previews.ts") { adapter(file, target => utility(target) || ["htmlparser2", "server/link-preview.ts", "server/wire.ts", "adapters/web/public-http.ts", "adapters/web/oembed.ts"].includes(target)); continue }
  if (file === "adapters/web/oembed.ts") { adapter(file, target => utility(target) || target === "adapters/web/public-http.ts"); continue }
  if (file === "adapters/web/remote-notices.ts") { adapter(file, target => target === "world/attention.ts"); continue }
  if (file === "adapters/web/remote-profile.ts") { adapter(file, target => utility(target) || target === "world/account-profile.ts"); continue }
  if (file === "adapters/web/remote-mail.ts") { adapter(file, target => utility(target) || ["world/mail.ts", "html-to-text"].includes(target)); continue }
  if (file === "adapters/web/duckduckgo-search.ts") { adapter(file, target => utility(target) || ["htmlparser2", "world/search.ts"].includes(target)); continue }
  adapter(file, target => utility(target) || target.startsWith("adapters/web/") || target.startsWith("memory/") || target.startsWith("processor/")
    || ["model.ts", "world/files.ts", "world/search.ts", "html-to-text"].includes(target)
    // A request's handles are put in on the tool's side, for the request's own origin: the fetch speaks the secrets port.
    || (file === "adapters/web/web-fetch.ts" && target === "world/secrets.ts"))
}

permit("composition/governor.ts", specifier => ["../memory/address.ts", "../memory/memory.ts", "../model.ts", "../processor/record.ts", "../processor/registers.ts", "../processor/processor.ts"].includes(specifier) || pureUtility(specifier))
// Composition selects model authority; only the factory owns provider construction and its queue.
for (const file of files("composition")) permit(file, specifier => !specifier.startsWith("../adapters/models/")
  || ["../adapters/models/model-factory.ts", "../adapters/models/model-catalog.ts"].includes(specifier))
if (/reasoningFloor|reasoning_floor|\.provider\.protocol/.test(source("composition/runtime.ts"))) violations.push("composition/runtime.ts lowers model effort to endpoint capabilities; this belongs to adapters")

for (const file of ["machine.ts", "model.ts", "clients/desktop/main.cjs", "clients/desktop/browser-host.cjs", ...["llmjson", "adapters", "compiler", "processor", "world", "server", "indexer", "composition", "infra", "scripts", "clients/app/src", "utils", "seed/browser", "seed/mcp", "seed/terminal"].flatMap(files)].filter((file) => file !== "utils/parse-json.cjs")) {
  if (/\bJSON\s*\.\s*parse\s*\(/.test(source(file)) || /\bresponse\s*\.\s*json\s*\(/.test(source(file))) violations.push(`${file} bypasses the shared JSON parser`)
  if (imports(file).some((specifier) => specifier === "jsonrepair" || specifier.startsWith("jsonrepair/"))) violations.push(`${file} bypasses the shared JSON repair owner`)
}
// The phone's AbortSignal is React Native's abort-controller polyfill: no throwIfAborted, no reason. Node and a browser
// have both, so a test passes and the phone shows "TypeError: undefined is not a function" (2026-09-20, Pixel 9).
for (const file of files("clients/app/src").filter(file => file !== "clients/app/src/abort.ts")) {
  if (/\.\s*throwIfAborted\s*\(/.test(source(file))) violations.push(`${file} calls signal.throwIfAborted, which the phone's runtime lacks; use throwIfAborted(signal) of clients/app/src/abort.ts`)
}

for (const file of files("compiler")) {
  if (file === "compiler/link.ts") permit(file, (specifier) => specifier.startsWith("../memory/"))
  else if (file === "compiler/compile.ts") permit(file, (specifier) => specifier.startsWith("./") || specifier.startsWith("../processor/") || specifier === "../model.ts" || pureUtility(specifier))
  else if (file === "compiler/source-format.ts") permit(file, (specifier) => specifier.startsWith("../processor/") || specifier === "../model.ts" || pureUtility(specifier) || specifier === "yaml")
  else violations.push(`${file} has no compiler-layer import law`)
}
permit("machine.ts", (specifier) => specifier.startsWith("./memory/") || specifier.startsWith("./processor/") || specifier === "./model.ts" || pureUtility(specifier))

const models = "adapters/models/"
// The retry law (the owner's, 2026-09-20: retries are ONE mechanism for every model call): the loop, its wait, its
// backoff and its word live in adapters/models/retry.ts, admitted to the three roads' model files alone, and no other
// model adapter holds the makings of a loop; the wait is the loop's, so node:timers/promises is admitted to none. A
// live session's redial is its socket's own protocol and carries none of these. tests/model-retry.test.ts reads the
// same markers and counts the roads.
const retry = `${models}retry.ts`
const retryMarkers: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bRetryBackoff\b/, "holds a backoff of its own"],
  [/\.delay\s*\(/, "computes a retry's wait"],
  [/["'`]model\.retry/, "says a retry in its own words"],
  [/node:timers\/promises/, "waits between attempts by itself"],
]
for (const file of files("adapters/models")) if (file !== retry) for (const [marker, fault] of retryMarkers) if (marker.test(source(file))) violations.push(`${file} ${fault}: the one retry loop is ${retry}`)
const modelAdapters = files("adapters/models").filter(file => file !== `${models}model-catalog.ts`)
adapter(`${models}model-catalog.ts`, target => ["model.ts", "node:fs", "yaml"].includes(target))
for (const file of modelAdapters) {
  adapter(file, target => {
    if (target === "model.ts" || target.startsWith("utils/")) return true
    if (file.endsWith("/live-session.ts") || file.endsWith("/realtime-session.ts")) {
      if (target === `${models}live-ingress.ts`) return true
    }
    if (file.startsWith(`${models}remote/`)) return target.startsWith(`${models}remote/`) || target === "ws" || target === "node:crypto"
    if (file === `${models}model-factory.ts`) return modelAdapters.includes(target) || target === `${models}model-catalog.ts`
    if (file.startsWith(`${models}openai/`)) return target.startsWith(`${models}openai/`) || target.startsWith("openai/")
    if (file.startsWith(`${models}openrouter/`)) return target.startsWith(`${models}openrouter/`) || target.startsWith(`${models}responses/`)
      || [`${models}minimax/minimax-responses.ts`, `${models}xiaomi/mimo-responses.ts`, retry, "openai"].includes(target) || target.startsWith("openai/")
    if ([`${models}gemini/tool-schema.ts`, `${models}minimax/minimax-responses.ts`, `${models}xiaomi/mimo-responses.ts`].includes(file) && target === `${models}json-tool-values.ts`) return true
    if (file.startsWith(`${models}gemini/`)) return target.startsWith(`${models}gemini/`) || target === "@google/genai"
      || (file.endsWith("live-session.ts") && target === "node:crypto")
      || ([`${models}gemini/live-worker.ts`, `${models}gemini/live-connection.ts`].includes(file) && target === "node:worker_threads")
    if (file.startsWith(`${models}anthropic/`)) return target.startsWith(`${models}anthropic/`) || target === "@anthropic-ai/sdk" || target.startsWith("@anthropic-ai/sdk/")
      || [`${models}generation-cuts.ts`, `${models}model-diagnostics.ts`].includes(target) || (file.endsWith("anthropic-model.ts") && target === retry)
    if (file.startsWith(`${models}responses/`)) return target.startsWith(`${models}responses/`)
      || target === `${models}model-diagnostics.ts` || target === `${models}generation-cuts.ts` || target === "openai" || target.startsWith("openai/")
      || (["responses-model.ts", "responses-dialect.ts"].some(name => file.endsWith(name)) && target === retry)
    if (file === `${models}minimax/minimax-responses.ts` || file === `${models}xiaomi/mimo-responses.ts`) return target === `${models}responses/responses-dialect.ts`
    // The decisions road: one HTTP exchange under the same transport observation and retry loop as the Responses road.
    if (file.startsWith(`${models}systemone/`)) return target.startsWith(`${models}systemone/`)
      || target === `${models}model-diagnostics.ts` || (file.endsWith("classifier-model.ts") && target === retry)
    return file === `${models}model-diagnostics.ts` && target.startsWith("openai/")
  })
}
for (const file of files("adapters")) {
  if (!checkedAdapters.has(file)) violations.push(`${file} has no adapter import law`)
}

for (const file of files("world")) {
  permit(file, (specifier) => specifier.startsWith("./") || specifier.startsWith("../memory/") || specifier.startsWith("../processor/") || specifier === "../model.ts" || pureUtility(specifier) || specifier === "../machine.ts"
    || (file === "world/understanding.ts" && specifier === "../llmjson/index.ts"))
}

for (const file of files("indexer")) permit(file, specifier => specifier.startsWith("./") || specifier.startsWith("node:") || pureUtility(specifier)
  || ["../server/wire.ts", "../world/embedding.ts", "../world/recall.ts", "../adapters/embeddings/trigram.ts"].includes(specifier)
  || (file === "indexer/main.ts" && specifier === "../composition/embeddings.ts"))

for (const file of files("server")) {
  permit(file, (specifier) => specifier.startsWith("./") || specifier.startsWith("../memory/") || specifier.startsWith("../processor/") || specifier.startsWith("../world/") || specifier.startsWith("../utils/") || specifier.startsWith("node:") || specifier === "ws" || (file === "server/screen.ts" && specifier === "tar") || (["server/voice-call-socket.ts", "server/media-socket.ts", "server/recording-socket.ts"].includes(file) && specifier === "../model.ts"))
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

// Every program of the seed says the class of model it runs on, and says it first: `model:` opens the
// frontmatter, before the name. A program that said nothing ran on generation by default, so which of the three
// classes a file belongs to was read from an absence; the descriptor parser keeps that default only for programs
// already in a machine's record, which no check can rewrite.
const seedPrograms = (directory: string): readonly string[] => readdirSync(resolve(root, directory), { withFileTypes: true })
  .flatMap(entry => entry.isDirectory() ? seedPrograms(`${directory}/${entry.name}`) : entry.isFile() && entry.name.endsWith(".md") ? [`${directory}/${entry.name}`] : [])
for (const file of seedPrograms("seed")) {
  if (!/^---\nmodel:(?: |\n  class: )(generation|live|classifier)\n/.test(source(file))) violations.push(`${file} does not open with an explicit model class: generation, live or classifier`)
}

// A program that sends work out does none of it: where a program's tools hold a session program (`task`), its tools
// are its whole reach, and nothing it links, includes or calls as a routine offers a tool it does not hold. What
// offers one is a work skill, and a work skill is the task's. The chat said "work is a task's, never this
// conversation's turn" and listed computer-work, screen-work and browser-work with their addresses a paragraph later,
// so two work requests typed in the chat made 0 task calls and 15 work calls on the root line: no chip, no Stop, no
// completion check, the root window grown from 8 099 to 46 197 input tokens (phone tape 2026-09-19T22:54–23:11Z); the
// call's program lists no such skill and delegated every time. A session program is the door and is not walked through.
{
  const programs = new Map<string, Readonly<{ file: string; tools: readonly string[]; session: boolean; links: readonly string[] }>>()
  for (const file of seedPrograms("seed")) {
    const text = source(file), end = text.indexOf("\n---", 4)
    const front = `${text.slice(0, end)}\n`, body = text.slice(end + 4)
    const name = /^name: *(\S+) *$/m.exec(front)?.[1]
    if (name === undefined) continue
    programs.set(name, { file, session: /^session: *true *$/m.test(front),
      tools: [.../^tools:\n((?: +- .+\n)*)/m.exec(front)?.[1]?.matchAll(/^ +- *(\S+) *$/gm) ?? []].map(match => match[1]!),
      links: [...body.matchAll(/\[\[\s*([a-zA-Z0-9_./-]+)\s*\]\]|^\{\{\s*([a-zA-Z0-9_./-]+)\s*\}\}$/gm)].map(match => (match[1] ?? match[2])!.split("/").at(-1)!.replace(/\.md$/, "")) })
  }
  const routines = (tools: readonly string[]): readonly string[] => tools.filter(tool => programs.get(tool)?.session === false)
  for (const [name, program] of programs) {
    if (!program.tools.some(tool => programs.get(tool)?.session === true)) continue
    const seen = new Set([name]), queue = [...program.links, ...routines(program.tools)]
    while (queue.length > 0) {
      const reached = queue.shift()!, held = programs.get(reached)
      if (held === undefined || seen.has(reached)) continue
      seen.add(reached)
      const foreign = held.tools.filter(tool => !program.tools.includes(tool))
      if (foreign.length > 0) violations.push(`${program.file}: ${name} sends work out and reaches ${reached}, which offers ${foreign.join(", ")}; a program that delegates holds no hands for the work, and a skill that offers them is the task's`)
      queue.push(...held.links, ...routines(held.tools))
    }
  }
}

// The runtime never reads the bench, the research or the results: the eval oracle cannot reach a live decision.
for (const file of ["machine.ts", "model.ts", ...["memory", "processor", "world", "composition", "adapters", "compiler", "server"].flatMap(files)]) {
  if (imports(file).some(specifier => /(^|\/)(cloud|berry-cloud)(\/|$)/.test(specifier))) violations.push(`${file} imports private hosting code`)
  if (imports(file).some((specifier) => /(^|\/)(bench|research|results)(\/|$)/.test(specifier))) violations.push(`${file} imports the bench, the research or the results`)
}
// A provider adapter carries the wire, never a machine observation or a frame's decision.
for (const file of modelAdapters) {
  if (/source:\s*"machine"|Machine observation|lastGeneration\s*:/.test(source(file))) violations.push(`${file} constructs a machine observation or a frame's decision`)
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
if (!/this\.#machine\.input\(content(?:,\s*metadata)?\)/.test(world)) violations.push("World does not commit operator input through Machine")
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
