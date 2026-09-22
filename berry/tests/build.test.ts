import { systemOf, pinnedArgument } from "../scripts/eval-value.ts"
import { resultMessages, pendingCalls, presentedResult, whole } from "../scripts/eval-value.ts"
import assert from "node:assert/strict"
import test from "node:test"
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { Build } from "../composition/build.ts"
import { parseSourceBlock } from "../compiler/source-format.ts"
import { compileSource } from "../compiler/compile.ts"
import { link } from "../compiler/link.ts"
import { compileSeed, seedOffer } from "../composition/seed.ts"
import { readSource } from "../composition/source.ts"
import { Machine } from "../machine.ts"
import { Address } from "../memory/address.ts"
import { edgeSet } from "../memory/block.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import type { Memory } from "../memory/memory.ts"
import { contextDescriptorData, readContextDescriptor, routinesOf, toolDefinitionAddress } from "../processor/context-descriptor.ts"
import { encodeJson, isJsonObject } from "../utils/json.ts"
import { materialize, type Tool } from "../processor/invocation.ts"
import { parseReference, reference } from "../processor/references.ts"
import { REFERENCE_PATTERN } from "../utils/reference-text.ts"
import type { Context, Model } from "../model.ts"
import { decodeUtf8 } from "../utils/utf8.ts"
import { FileTools, type Files, type FileValue } from "../world/files.ts"

const encoder = new TextEncoder()
const resultBytes = 1_000_000
const limits = Object.freeze({ sources: 32, bytes: 1_000_000 })
const source = (name: string, body: string, tools: readonly string[] = []): string => `---
model:
  class: generation
name: ${name}
description: ${name} context
parameters:
  type: object
  additionalProperties: true
tools: ${tools.length === 0 ? "[]" : `\n${tools.map((tool) => `  - ${tool}`).join("\n")}`}
---
${body}`

const context = (addresses: readonly Address[]): Context => Object.freeze({
  request: "request",
  system: "",
  messages: [],
  tools: [],
  addresses: Object.freeze(addresses.map(String)),
})

const system = (memory: Memory, target: Address): string => {
  const descriptor = readContextDescriptor(memory, target)
  const block = memory.get(descriptor.system)
  assert.ok(block !== undefined)
  return decodeUtf8(block.data())
}

test("omitted source parameters and tools link identically to an explicit zero-parameter definition", () => {
  const header = "---\nmodel:\n  class: generation\nname: main\ndescription: A callable teaching\n"
  const read = (fields: string) => parseSourceBlock(`${header}${fields}---\nTeaching`, "source")[0]!
  const short = read("")
  const explicit = read("parameters: {type: object, additionalProperties: false}\ntools: []\n")
  assert.deepEqual(short, explicit)
  const memory = volatileMemory()
  const compile = (definition: typeof short) => link(memory, compileSource(new Map([["main", definition]]), "main"))
  const root = compile(short)
  assert.ok(root.equals(compile(explicit)))
  const scalar = parseSourceBlock(`${header.replace("model:\n  class: generation", "model: generation")}---\nTeaching`, "source")[0]!
  assert.ok(root.equals(compile(scalar)), "the class-only spelling compiles to the same descriptor")
  for (const value of ["true", "null", "12", "[]", "unknown"]) {
    assert.throws(() => parseSourceBlock(`${header.replace("model:\n  class: generation", `model: ${value}`)}---\nTeaching`, "source"), /model/)
  }
  assert.deepEqual(readContextDescriptor(memory, root).parameters, { type: "object", additionalProperties: false })
  assert.deepEqual(read("parameters: {type: object, additionalProperties: true}\n").tools, [])
  assert.deepEqual(read("tools: [load]\n").parameters, explicit.parameters)
  for (const fields of ["parameters: null\n", "parameters: []\n", "tools: null\n", "tools: false\n", "extra: true\n"]) {
    assert.throws(() => read(fields), /parameters|tools|unknown frontmatter/)
  }
  assert.throws(() => parseSourceBlock("---\nmodel:\n  class: generation\nname: main\n---\nTeaching", "source"), /missing frontmatter field description/)
  assert.throws(() => parseSourceBlock("---\nname: main\ndescription: A teaching\n---\nTeaching", "source"), /first field is model/, "a definition says its model's class before its name")
  assert.throws(() => parseSourceBlock("---\nmodel:\n  role: main\nname: main\ndescription: A teaching\n---\nTeaching", "source"), /mapping that names its class/, "and the class is said, never read from an absence")
})

test("source line endings do not change definition boundaries or compiled graph identity", () => {
  const lf = `${source("main", "[[guide]]\n```\n---\nmodel:\n  class: generation\nname: literal\n```\n", ["guide"])}\n${source("guide", "First line\nSecond line\n")}`
  const compile = (text: string) => compileSeed(new Map(parseSourceBlock(text, "fixture").map(value => [value.name, value])), "main")
  const expected = compile(lf)
  assert.deepEqual(compile(lf.replaceAll("\n", "\r\n")), expected)
  assert.deepEqual(compile(lf.replace("\n", "\r\n")), expected)
})

test("source paths resolve from their own container and erase to the same graph as names", t => {
  const directory = mkdtempSync(join(tmpdir(), "berry-source-paths-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  mkdirSync(join(directory, "browser"))
  writeFileSync(join(directory, "main.md"), source("main", "{{browser/intro.md}}\n[[browser/browser-work]]"))
  writeFileSync(join(directory, "browser/intro.md"), source("intro", "[[./browser-work.md]]\n```\n[[./missing]]\n```"))
  writeFileSync(join(directory, "browser/browser-work.md"), source("browser-work", "[[../computer.md]]"))
  writeFileSync(join(directory, "computer.md"), source("computer", "Computer instructions"))
  writeFileSync(join(directory, "browser/program.ts"), "throw new Error('source reading must not execute installed programs')")
  const paths = readSource(directory)
  const named = new Map([...paths].map(([name, descriptor]) => [name, { ...descriptor,
    body: descriptor.body.replace("{{browser/intro.md}}", "{{intro}}")
      .replace("[[browser/browser-work]]", "[[browser-work]]")
      .replace("[[./browser-work.md]]", "[[browser-work]]")
      .replace("[[../computer.md]]", "[[computer]]"),
  }]))
  assert.deepEqual(compileSeed(paths, "main"), compileSeed(named, "main"))
  const memory = volatileMemory()
  const root = importBundle(memory, compileSeed(paths, "main"))
  assert.match(system(memory, root), /browser-work — browser-work context \(load: sha256:/)
  assert.match(system(memory, root), /\[\[\.\/missing\]\]/, "fenced paths remain literal")
  assert.doesNotMatch(system(memory, root), /browser\/browser-work/)

  const check = (body: string, expected: RegExp): void => {
    writeFileSync(join(directory, "main.md"), source("main", body))
    assert.throws(() => compileSeed(readSource(directory), "main"), expected)
  }
  check("[[browser/missing]]", /names no definition/)
  check("[[../outside]]", /escapes the source root/)
  check("[[/computer.md]]", /must be a relative source path/)
  check("[[./main]]", /cannot reference itself/)
  check("{{./main}}", /includes itself/)
  writeFileSync(join(directory, "browser/intro.md"), `${source("intro", "a")}\n${source("second", "b")}`)
  check("[[browser/intro]]", /names multiple definitions/)
})

test("source containers scope routine names; paths select exports without changing callable identity", t => {
  const directory = mkdtempSync(join(tmpdir(), "berry-source-modules-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  for (const side of ["left", "right"]) {
    mkdirSync(join(directory, side))
    writeFileSync(join(directory, side, "main.md"), `${source(`run_${side}`, "[[#helper]]", ["helper"])}\n${source("helper", `${side} helper`)}`)
  }
  const main = (left: string) => source("main", "Use both libraries", [`./${left}/main.md#run_left`, "./right/main.md#run_right"])
  writeFileSync(join(directory, "main.md"), main("left"))
  const compile = () => compileSeed(readSource(directory), "./main.md")
  const original = compile()
  const memory = volatileMemory()
  const root = importBundle(memory, original)
  const runners = routinesOf(memory, readContextDescriptor(memory, root))
  assert.equal(runners.length, 2)
  const helpers = runners.map(address => {
    const routine = readContextDescriptor(memory, address)
    const helper = routinesOf(memory, routine)[0]!
    assert.equal(readContextDescriptor(memory, helper).name, "helper")
    assert.match(system(memory, address), /helper — helper context \(load: sha256:/)
    assert.doesNotMatch(system(memory, address), /main\.md|run_left|run_right/)
    return system(memory, helper)
  })
  assert.deepEqual(helpers.sort(), ["left helper", "right helper"])
  assert.throws(() => compileSeed(readSource(directory), "helper"), /names multiple definitions/)

  renameSync(join(directory, "left"), join(directory, "relocated"))
  writeFileSync(join(directory, "main.md"), main("relocated"))
  assert.deepEqual(compile(), original, "moving a module and updating its import preserves every compiled byte")

  writeFileSync(join(directory, "main.md"), source("main", "[[helper]]"))
  assert.throws(compile, /names multiple definitions/, "a nonlocal ambiguous symbol never selects by directory order")
  writeFileSync(join(directory, "main.md"), source("main", "Two helpers", ["./relocated/main#helper", "./right/main#helper"]))
  assert.throws(compile, /duplicate callable name helper/, "a single native tool interface must remain unambiguous")
  writeFileSync(join(directory, "main.md"), `${source("main", "one")}\n${source("main", "two")}`)
  assert.throws(() => readSource(directory), /duplicate context descriptor name main/, "one container cannot export the same name twice")
})

test("build links visible source Blocks reproducibly and preserves prior versions", async () => {
  const memory = volatileMemory()
  const build = new Build(limits)
  const right = memory.append(encoder.encode(source("right", "RIGHT")), [])
  const rootV1 = memory.append(encoder.encode(`${source("main", "ROOT_CONTEXT_V1", ["left", "right"])}\n${source("left", "LEFT")}`), [])
  const argumentV1 = materialize(memory, context([rootV1, right]), { sources: [reference(right), reference(rootV1)] }, "build arguments")
  const encoded = memory.get(argumentV1)
  assert.ok(encoded !== undefined)
  assert.deepEqual(JSON.parse(new TextDecoder().decode(encoded.data())), { sources: [reference(right), reference(rootV1)] })
  assert.equal(encoded.edges.length, 2)
  const invocation = Object.freeze({ request: memory.append(encoder.encode("request"), []), slot: 0, tool: memory.append(encodeJson(build.definition), []), argument: argumentV1 })

  const descriptorV1 = await build.execute(memory, invocation)
  assert.equal((await build.execute(memory, invocation)).toString(), descriptorV1.toString())
  assert.equal(readContextDescriptor(memory, descriptorV1).name, "main")
  assert.equal(system(memory, descriptorV1), "ROOT_CONTEXT_V1")
  assert.deepEqual(routinesOf(memory, readContextDescriptor(memory, descriptorV1)).map((tool) => readContextDescriptor(memory, tool).name).sort(), ["left", "right"])

  const combined = memory.append(encoder.encode(`${source("main", "ROOT_CONTEXT_V1", ["left", "right"])}\n${source("left", "LEFT")}\n${source("right", "RIGHT")}`), [])
  const combinedArgument = materialize(memory, context([combined]), { sources: [reference(combined)] }, "build arguments")
  assert.equal((await build.execute(memory, { ...invocation, argument: combinedArgument })).toString(), descriptorV1.toString())

  const noMain = memory.append(encoder.encode(source("worker", "WORKER")), [])
  const noMainArgument = materialize(memory, context([noMain]), { sources: [reference(noMain)] }, "build arguments")
  await assert.rejects(build.execute(memory, { ...invocation, argument: noMainArgument }), /source root is missing: main/)
  const malformed = memory.append(encoder.encode("# not a definition\n"), [])
  const malformedArgument = materialize(memory, context([malformed]), { sources: [reference(malformed)] }, "build arguments")
  await assert.rejects(build.execute(memory, { ...invocation, argument: malformedArgument }), new RegExp(`^Error: ${reference(malformed)}(:\\d+)?: definition must begin with frontmatter`), "a source fault names its Block as the sha256: reference the model copies")

  const rootV2 = memory.append(encoder.encode(`${source("main", "ROOT_CONTEXT_V2", ["left", "right"])}\n${source("left", "LEFT")}`), [])
  const argumentV2 = materialize(memory, context([rootV2, right]), { sources: [reference(rootV2), reference(right)] }, "build arguments")
  const descriptorV2 = await build.execute(memory, { ...invocation, argument: argumentV2 })
  assert.equal(descriptorV2.equals(descriptorV1), false)
  assert.equal(system(memory, descriptorV1), "ROOT_CONTEXT_V1")
  assert.equal(system(memory, descriptorV2), "ROOT_CONTEXT_V2")
})

const descriptor = (memory: Memory, held: readonly Tool[] = []): Address => {
  const text = memory.append(encoder.encode("SHELL"), [])
  const edges = edgeSet([text, ...held.map((tool) => toolDefinitionAddress(memory, tool.definition))])
  return memory.append(contextDescriptorData(
    { name: "shell", description: "shell", parameters: { type: "object", additionalProperties: true } },
    edges.findIndex((edge) => edge.equals(text)),
  ), edges)
}

const messageText = (context: Context): string => context.messages.at(-1)?.content.flatMap((part) => part.kind === "text" ? [part.text] : part.mediaType === "application/json" ? [new TextDecoder().decode(part.data)] : []).join("\n") ?? ""

class VolatileFiles implements Files {
  readonly #values = new Map<string, FileValue>()

  read(path: string): FileValue | undefined {
    return this.#values.get(path)
  }

  write(path: string, value: FileValue): void {
    this.#values.set(path, value)
  }
}

test("a running shell builds and immediately calls a nested fanout context", async () => {
  const memory = volatileMemory()
  const build = new Build(limits)
  const files = new FileTools(new VolatileFiles(), { bytes: 1_000_000, entries: 32, depth: 8 })
  const definitions = Object.freeze({
    "/main.md": `${source("main", "ROOT_CONTEXT", ["left", "right"])}\n${source("left", "LEFT")}\n${source("right", "RIGHT")}`,
  })
  let built: Address | undefined
  const model: Model = {
    generate: async (compiled) => {
      if (pendingCalls(compiled).length > 0) return { items: [], finishReason: "stop" }
      const results = resultMessages(compiled)
      const calls = compiled.messages.flatMap((message) => message.role === "assistant" ? message.calls ?? [] : [])
      const current = systemOf(compiled)
      if (current === "LEFT") return ScriptedModel.say("LEFT_OK")
      if (current === "RIGHT") return ScriptedModel.say("RIGHT_OK")
      if (current === "ROOT_CONTEXT") {
        assert.equal(pinnedArgument(compiled), '{"job":"smoke"}')
        if (results.length === 0) return ScriptedModel.bundle({ tool: "left", args: {} }, { tool: "right", args: {} })
        return ScriptedModel.say("ROOT_CONTEXT_OK")
      }
      const writes = calls.filter((call) => call.tool === "write_file")
      if (writes.length === 0) {
        return ScriptedModel.bundle(...Object.entries(definitions).map(([path, text]) => ({ tool: "write_file", args: { path, text } })))
      }
      const result = (id: string): string => {
        const value = results.find((message) => message.call === id)?.address
        assert.ok(value !== undefined)
        return value
      }
      const addressAt = (path: string): string => {
        const call = writes.find((candidate) => isJsonObject(candidate.args) && candidate.args["path"] === path)
        assert.ok(call !== undefined)
        const message = results.find((held) => held.call === call.id)
        assert.ok(message !== undefined)
        // The receipt names the file: a write_file result is a receipt whose file field is the source Block's reference.
        const receipt = presentedResult(message)["value"]
        assert.ok(isJsonObject(receipt) && typeof receipt["file"] === "string" && receipt["outcome"] === "created")
        assert.ok(compiled.addresses.includes(whole(compiled, receipt["file"]).toString()), "the receipt's file reference is visible, spelled as the window speaks")
        return receipt["file"]
      }
      const builds = calls.filter((call) => call.tool === "build")
      if (builds.length === 0) return ScriptedModel.call("build", { sources: [addressAt("/main.md")] })
      const rawCalls = calls.filter((call) => call.tool === "call")
      if (rawCalls.length === 0) {
        const value = result((builds[0] as typeof builds[number]).id)
        built = parseReference(value, "build result")
        assert.ok(compiled.addresses.includes(built.toString()))
        const selector = compiled.tools.find((tool) => tool.name === "call")
        assert.deepEqual(selector?.parameters["properties"], { tool: { type: "string", pattern: REFERENCE_PATTERN }, argument: {} }, "the tool list is fixed at birth: a built descriptor widens visibility, never the tool list")
        return ScriptedModel.call("call", { tool: value, argument: { job: "smoke" } })
      }
      return ScriptedModel.say("SHELL_OK")
    },
  }
  const root = descriptor(memory, [build, ...files.tools])
  const machine = new Machine({
    memory,
    heads: new VolatileHead(),
    resultBytes,
    model: () => model,
    tools: [build, ...files.tools],
  })
  await machine.start(exportBundle(memory, root), memory.append(encodeJson({}), []))
  const result = await machine.run(16)

  assert.equal(result.steps, 10)
  assert.equal(machine.status, "terminal")
  assert.equal(messageText(machine.compile()), "SHELL_OK")
  assert.ok(built !== undefined)
  assert.equal(system(memory, built), "ROOT_CONTEXT")
  const restored = volatileMemory()
  importBundle(restored, machine.export())
  assert.equal(system(restored, built), "ROOT_CONTEXT")
})

test("the seed language context receives the live development tools on demand", async () => {
  const memory = volatileMemory()
  const build = new Build(limits)
  const files = new FileTools(new VolatileFiles(), { bytes: 1_000_000, entries: 32, depth: 8 })
  const model: Model = {
    generate: async (compiled) => {
      if (compiled.system.includes("You develop context definitions for the Berry language machine")) {
        const names = compiled.tools.map((tool) => tool.name)
        if (!names.includes("read_file")) {
          const address = /computer-work — [^\n]*\(load: (sha256:[0-9a-f]+)\)/.exec(compiled.system)?.[1]
          assert.ok(address)
          return ScriptedModel.call("load", { from: address })
        }
        for (const name of ["build", "read_file", "write_file", "edit_file", "load", "store", "call"]) assert.ok(names.includes(name), `${name} is absent from language context`)
        return ScriptedModel.say("LANGUAGE_READY")
      }
      if (compiled.messages.some((message) => message.role === "tool")) return ScriptedModel.say("SHELL_OK")
      return ScriptedModel.call("language", { task: "create context definitions" })
    },
  }
  const machine = new Machine({
    memory,
    heads: new VolatileHead(),
    resultBytes,
    model: () => model,
    tools: [build, ...files.tools],
  })
  // Exercise the language routine directly; task completion has its own integration witnesses.
  await machine.start(((source) => compileSeed(source, "language", seedOffer(source, [build, ...files.tools])))(readSource(new URL("../seed", import.meta.url).pathname)), memory.append(encodeJson({ task: "create context definitions" }), []))
  const result = await machine.run(8)
  assert.equal(result.steps, 2)
  assert.equal(machine.status, "terminal")
  assert.equal(messageText(machine.compile()), "LANGUAGE_READY")
})
