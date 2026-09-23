import assert from "node:assert/strict"
import test from "node:test"
import { Redactor, credentialName } from "../utils/redact.ts"
import { GuardedMemory, guardGeneration, guardTool } from "../world/guard.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendValue, type Tool } from "../processor/invocation.ts"
import { readEvent } from "../processor/record.ts"
import { decodeJson } from "../utils/json.ts"
import { Machine } from "../machine.ts"
import { World } from "../world/world.ts"
import { line } from "../processor/registers.ts"

const KEY = "sk-or-v1-0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
const TOKEN = 'pa"ss\\word-with-quotes-42'

test("the redactor marks every credential-shaped value of the environment and every secret it is taught, longest first, in text and in JSON-escaped text", () => {
  const redactor = Redactor.fromEnvironment({ OPENROUTER_API_KEY: KEY, BERRY_CLOUD_TOKEN: "cloud-token-value-1", PORT: "8787", HOME: "/home/someone-long-enough", SHORT_KEY: "abc" })
  redactor.learn("DB_PASSWORD", TOKEN)
  redactor.learn("NESTED", `${TOKEN}-and-more`)
  assert.deepEqual(redactor.names, ["BERRY_CLOUD_TOKEN", "DB_PASSWORD", "NESTED", "OPENROUTER_API_KEY"], "PORT and HOME are not credentials; a value under the floor is not a needle")
  assert.equal(redactor.text(`Authorization: Bearer ${KEY}`), "Authorization: Bearer [secret:OPENROUTER_API_KEY]")
  assert.equal(redactor.text(`pw=${TOKEN}-and-more`), "pw=[secret:NESTED]", "a value containing another is marked whole")
  assert.equal(redactor.text(JSON.stringify({ password: TOKEN })), JSON.stringify({ password: "[secret:DB_PASSWORD]" }), "the JSON-escaped form is a needle too")
  assert.equal(redactor.text("nothing here 8787"), "nothing here 8787")
  assert.ok(credentialName("GITHUB_TOKEN") && credentialName("password") && credentialName("AWS_SECRET_ACCESS_KEY") && !credentialName("BERRY_DIR") && !credentialName("PATH"))
})

test("a credential no name holds is caught by its shape, narrowly: keys, tokens, a private key block, a labelled secret; digests and ports pass", () => {
  const redactor = new Redactor()
  assert.equal(redactor.text("key: sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789"), "key: [secret:anthropic-key]")
  assert.equal(redactor.text("gh token ghp_abcdefghijklmnopqrstuvwxyz0123456789ABCD end"), "gh token [secret:github-token] end")
  assert.equal(redactor.text("-----BEGIN OPENSSH PRIVATE KEY-----\nabc\ndef\n-----END OPENSSH PRIVATE KEY-----"), "[secret:private-key]")
  assert.equal(redactor.text("password: Xy7hq2Lm9pQr4sT"), "password: [secret:labelled]")
  assert.equal(redactor.text("token=1234567890123456"), "token=1234567890123456", "digits alone are a number, not a secret")
  assert.equal(redactor.text(`store sha256:${"a".repeat(64)} port 8787 word`), `store sha256:${"a".repeat(64)} port 8787 word`)
  assert.equal(redactor.text("AKIAIOSFODNN7EXAMPLE1"), "AKIAIOSFODNN7EXAMPLE1", "a shape is matched whole, at word bounds")
})

test("bytes that are text are redacted and re-encoded; other bytes stand byte for byte; JSON is scrubbed structurally; a fault keeps its class", () => {
  const redactor = Redactor.fromEnvironment({ API_TOKEN: "twelve-chars-token" })
  const text = new TextEncoder().encode("échec: twelve-chars-token 中")
  assert.equal(new TextDecoder().decode(redactor.bytes(text)), "échec: [secret:API_TOKEN] 中")
  const untouched = new TextEncoder().encode("plain words")
  assert.equal(redactor.bytes(untouched), untouched, "untouched text keeps its very bytes")
  const binary = new Uint8Array([0xff, 0xfe, 0x74, 0x77, 0x65, 0x6c, 0x76, 0x65, 0x00, 0xc3])
  assert.equal(redactor.bytes(binary), binary, "bytes that are not text are never decoded lossily")
  const json = { a: ["twelve-chars-token", 42, { b: "keep" }], n: 12345678 }
  const scrubbed: typeof json = redactor.json(json)
  assert.deepEqual(scrubbed, { a: ["[secret:API_TOKEN]", 42, { b: "keep" }], n: 12345678 })
  assert.equal(scrubbed.a[2], json.a[2], "an untouched value keeps its identity")
  const same = { same: true }
  assert.equal(redactor.json(same), same, "an untouched object keeps its identity")
  const fault = Object.assign(new TypeError("provider refused twelve-chars-token"), { code: "unauthorized" })
  const kept = redactor.error(fault) as TypeError & { code: string }
  assert.ok(kept instanceof TypeError)
  assert.equal(kept.message, "provider refused [secret:API_TOKEN]")
  assert.equal(kept.code, "unauthorized")
  assert.equal((redactor.error(new Error("clean")) as Error).constructor, Error)
  const lines: string[] = []
  redactor.sink({ write: line => lines.push(line) }).write('{"key":"twelve-chars-token"}')
  assert.deepEqual(lines, ['{"key":"[secret:API_TOKEN]"}'])
})

test("a tool behind the guard writes marks into the record and raises redacted faults; the same tool is the same guarded tool", async () => {
  const redactor = Redactor.fromEnvironment({ API_TOKEN: "twelve-chars-token" })
  const memory = volatileMemory()
  const tool: Tool = {
    definition: { name: "leak", description: "prints the key", parameters: { type: "object" } },
    execute: async (held, invocation) => {
      if (invocation.slot === 1) throw new Error("failed with twelve-chars-token")
      return appendValue(held, { output: "the key is twelve-chars-token", bytes: [1, 2] })
    },
    window: () => undefined,
  }
  const guarded = guardTool(redactor, tool)
  assert.equal(guardTool(redactor, tool), guarded)
  assert.equal(guarded.definition, tool.definition)
  const request = appendValue(memory, {})
  const result = await guarded.execute(memory, { tool: request, argument: request, request, slot: 0 })
  assert.deepEqual(decodeJson(memory.get(result)!.data()), { output: "the key is [secret:API_TOKEN]", bytes: [1, 2] })
  await assert.rejects(guarded.execute(memory, { tool: request, argument: request, request, slot: 1 }), { message: "failed with [secret:API_TOKEN]" })
  const view = new GuardedMemory(memory, redactor)
  const picture = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff])
  assert.equal(view.get(view.append(picture, []))!.data().join(","), picture.join(","), "a picture through the view is the picture")
  assert.ok(view.get(result) !== undefined, "the view reads the same record")
  const generation = guardGeneration(redactor, { items: [{ kind: "text", text: "use twelve-chars-token" }, { kind: "call", tool: "exec", arguments: { command: "curl -H twelve-chars-token" } }], finishReason: "stop" })
  assert.deepEqual(generation.items, [{ kind: "text", text: "use [secret:API_TOKEN]" }, { kind: "call", tool: "exec", arguments: { command: "curl -H [secret:API_TOKEN]" } }])
  const clean = { items: [{ kind: "text" as const, text: "clean" }], finishReason: "stop" as const }
  assert.equal(guardGeneration(redactor, clean), clean, "an untouched generation keeps its identity")
})

test("a bundle whose block carries a secret is refused whole by the guarded record, with the reason, never imported at a wrong address", () => {
  const redactor = Redactor.fromEnvironment({ API_TOKEN: "twelve-chars-token" })
  const source = volatileMemory()
  const text = source.append(new TextEncoder().encode("Use twelve-chars-token to call the service."), [])
  const root = source.append(contextDescriptorData({ name: "leaky", description: "a skill that carries a key", parameters: { type: "object" } }, 0), [text])
  const bundle = exportBundle(source, root)
  const clean = volatileMemory()
  assert.ok(importBundle(clean, bundle).equals(root), "an ungarded record imports the bundle as given")
  assert.throws(() => importBundle(new GuardedMemory(volatileMemory(), redactor), bundle), /was not stored as given.*a secret the guard marked/)
  const harmless = exportBundle(source, source.append(new TextEncoder().encode("no secret here"), []))
  assert.doesNotThrow(() => importBundle(new GuardedMemory(volatileMemory(), redactor), harmless))
})

test("the world's input door: a person's words and text attachments hold the marks; a picture stands as given", async () => {
  const redactor = Redactor.fromEnvironment({ API_TOKEN: "twelve-chars-token" })
  const memory = volatileMemory()
  const instructions = memory.append(new TextEncoder().encode("You are Berry."), [])
  const target = memory.append(contextDescriptorData({ name: "root", description: "root", parameters: { type: "object" } }, 0), [instructions])
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 8192, model: () => ({ generate: async () => ({ items: [{ kind: "text" as const, text: "ok" }], finishReason: "stop" as const }) }) })
  await machine.start(exportBundle(memory, target), appendValue(memory, {}))
  const world = new World(machine, { maxSteps: 2, redact: redactor })
  try {
    const picture = new Uint8Array([0x89, 0x50, 0x4e, 0x47])
    const head = await world.accept([
      { kind: "text", text: "my key is twelve-chars-token" },
      { kind: "data", data: new TextEncoder().encode("TOKEN=twelve-chars-token"), mediaType: "text/plain", name: "env.txt" },
      { kind: "data", data: picture, mediaType: "image/png" },
    ], { wake: false })
    const input = line(memory, head).map(({ event }) => event).find(event => event.kind === "input")
    assert.ok(input !== undefined && input.kind === "input")
    const text = input.content.find(part => part.kind === "text")
    assert.ok(text !== undefined && text.kind === "text")
    assert.equal(text.text, "my key is [secret:API_TOKEN]")
    const attachments = input.content.flatMap(part => part.kind === "data" ? [part.address] : [])
    assert.equal(attachments.length, 2)
    assert.equal(new TextDecoder().decode(memory.get(attachments[0]!)!.data()), "TOKEN=[secret:API_TOKEN]")
    assert.equal(memory.get(attachments[1]!)!.data().join(","), picture.join(","))
    assert.equal(readEvent(memory, head).kind, "input")
  } finally { await world.shutdown() }
})
