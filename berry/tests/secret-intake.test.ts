import assert from "node:assert/strict"
import test from "node:test"
import type { Address } from "../memory/address.ts"
import { Memory, type ByteStorage } from "../memory/memory.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { InMemorySecrets } from "../adapters/secrets/in-memory.ts"
import { exportBundle } from "../memory/bundle.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { readEvent } from "../processor/record.ts"
import { Machine } from "../machine.ts"
import { World } from "../world/world.ts"
import { Secrets, type SecretEntry } from "../world/secrets.ts"
import { IntakeRefused, secretIntake } from "../world/secret-intake.ts"
import { Redactor } from "../utils/redact.ts"

// Stan staging trace 2026-09-23: asked where an API key goes, the chat told the person to paste it into the chat or
// `store` it in the record, which keeps every byte for good. A pasted key is now stored before the words are recorded.

const OPENAI = "sk-proj-AbCdEfGhIjKlMnOpQrStUvWx0123456789"
const OPENAI_OTHER = "sk-proj-ZyXwVuTsRqPoNmLkJiHgFeDc9876543210"
const OPENROUTER = `sk-or-v1-${"0123456789abcdef".repeat(4)}`
const NAMED = "ghp_notashape_but_named_7Hq2"
const PASSWORD = "Tr0ub4dor3xyzQW"

/** Storage that keeps every byte it is given, so a test can scan the whole record. */
class Scanned implements ByteStorage {
  readonly bytes = new Map<string, Uint8Array>()
  read(address: Address): Uint8Array | undefined { return this.bytes.get(address.toString())?.slice() }
  write(address: Address, bytes: Uint8Array): void { if (!this.bytes.has(address.toString())) this.bytes.set(address.toString(), Uint8Array.from(bytes)) }
  holds(value: string): readonly string[] {
    const spellings = [value, JSON.stringify(value).slice(1, -1), Buffer.from(value).toString("base64"), Buffer.from(value).toString("hex")]
    return [...this.bytes.values()].flatMap(bytes => { const text = Buffer.from(bytes).toString("latin1"); return spellings.filter(spelling => text.includes(spelling)) })
  }
}

const owner = (store = new InMemorySecrets()) => {
  const redactor = new Redactor()
  return { store, redactor, secrets: new Secrets(store, redactor, () => "2026-09-24T00:00:00Z") }
}

test("a pasted key is stored under the name the person gives, its shape's name or a pasted name, and its words carry the mark", async () => {
  const { store, redactor, secrets } = owner()
  const intake = secretIntake(secrets, redactor)
  const [part] = await intake([{ kind: "text", text: `Here you go:\nGITHUB_PAT=${NAMED}\nand ${OPENAI} for the other one, plus ${OPENROUTER}.\npassword: ${PASSWORD}` }])
  assert.ok(part?.kind === "text")
  assert.equal(part.text, "Here you go:\n[secret:GITHUB_PAT stored]\nand [secret:OPENAI_API_KEY stored] for the other one, plus [secret:OPENROUTER_API_KEY stored].\npassword: [secret:PASTED_SECRET_1 stored]")
  const entries = new Map((await store.list()).map(entry => [entry.name, entry] as const))
  assert.equal(await store.read("GITHUB_PAT"), NAMED)
  assert.deepEqual(entries.get("GITHUB_PAT")?.uses, [], "a named key the person did not place is used nowhere until they allow it")
  assert.equal(await store.read("OPENAI_API_KEY"), OPENAI)
  assert.deepEqual(entries.get("OPENAI_API_KEY")?.uses, ["https://api.openai.com"], "a shape that names its service is used there alone")
  assert.deepEqual(entries.get("OPENROUTER_API_KEY")?.uses, ["https://openrouter.ai"], "an OpenRouter key is never taken for an OpenAI one")
  assert.equal(await store.read("PASTED_SECRET_1"), PASSWORD)
  for (const value of [NAMED, OPENAI, OPENROUTER, PASSWORD]) assert.match(redactor.text(`echo ${value}`), /\[secret:[A-Z_0-9]+\]/, "the redactor learned it before the store wrote it")
  assert.equal(redactor.text(part.text), part.text, "a mark crosses the guard as it is: its name after `[secret:` is no labelled secret")
})

test("a second key of the same shape is numbered, never written over the first; a key given again is stored once", async () => {
  const { store, redactor, secrets } = owner()
  await secrets.put("OPENAI_API_KEY", OPENAI, ["https://api.openai.com"])
  const intake = secretIntake(secrets, redactor)
  const [first] = await intake([{ kind: "text", text: `new one ${OPENAI_OTHER} and again ${OPENAI_OTHER}` }])
  assert.ok(first?.kind === "text")
  assert.equal(first.text, "new one [secret:OPENAI_API_KEY_2 stored] and again [secret:OPENAI_API_KEY_2 stored]")
  assert.equal(await store.read("OPENAI_API_KEY"), OPENAI, "the standing key is untouched")
  const [again] = await intake([{ kind: "text", text: `the first was ${OPENAI}` }])
  assert.ok(again?.kind === "text")
  assert.equal(again.text, "the first was [secret:OPENAI_API_KEY stored]")
  assert.deepEqual((await store.list()).map(entry => entry.name), ["OPENAI_API_KEY", "OPENAI_API_KEY_2"])
  const [named] = await intake([{ kind: "text", text: `OPENAI_API_KEY=${OPENAI_OTHER}` }])
  assert.ok(named?.kind === "text")
  assert.equal(named.text, "[secret:OPENAI_API_KEY stored]")
  assert.equal(await store.read("OPENAI_API_KEY"), OPENAI_OTHER, "a key the person names is theirs to rotate")
})

test("configuration and prose that only look like assignments stay words", async () => {
  const { store, redactor, secrets } = owner()
  const intake = secretIntake(secrets, redactor)
  const text = "NODE_ENV=production\nTODO: remember the milk tomorrow\nPORT=8080\nSee https://example.com/page"
  const [part] = await intake([{ kind: "text", text }])
  assert.ok(part?.kind === "text")
  assert.equal(part.text, text)
  assert.deepEqual(await store.list(), [])
})

const machineWorld = async (secrets: Secrets, redactor: Redactor) => {
  const storage = new Scanned(), memory = new Memory(storage)
  const instructions = memory.append(new TextEncoder().encode("You are Berry."), [])
  const target = memory.append(contextDescriptorData({ name: "root", description: "root", parameters: { type: "object" } }, 0), [instructions])
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 8192, model: () => ({ generate: async () => ({ items: [{ kind: "text" as const, text: "Noted." }], finishReason: "stop" as const }) }) })
  await machine.start(exportBundle(memory, target), appendValue(memory, {}))
  const world = new World(machine, { maxSteps: 4, redact: redactor, intake: secretIntake(secrets, redactor) })
  return { storage, memory, world }
}

test("the record never holds a pasted key: the input door stores it first, and a text attachment is taken the same way", async t => {
  const { store, redactor, secrets } = owner()
  const { storage, memory, world } = await machineWorld(secrets, redactor)
  t.after(() => world.shutdown())
  const head = await world.accept([
    { kind: "text", text: `use this key ${OPENAI} for the summaries` },
    { kind: "data", data: new TextEncoder().encode(`# .env\nSTRIPE_SECRET_KEY=${NAMED}\nNODE_ENV=production\n`), mediaType: "text/plain", name: ".env" },
  ])
  const input = readEvent(memory, head)
  assert.equal(input.kind, "input")
  assert.deepEqual(storage.holds(OPENAI), [], "no spelling of the key stands in any block")
  assert.deepEqual(storage.holds(NAMED), [], "nor of the attachment's key")
  assert.equal(await store.read("OPENAI_API_KEY"), OPENAI)
  assert.equal(await store.read("STRIPE_SECRET_KEY"), NAMED)
  assert.ok([...storage.bytes.values()].some(bytes => Buffer.from(bytes).toString("utf8").includes("[secret:OPENAI_API_KEY stored]")), "the words carry where it stood")
})

test("a key that cannot be stored refuses the whole message, and nothing of it is recorded", async t => {
  const failing = new class extends InMemorySecrets { override async write(_entry: SecretEntry, _value: string): Promise<void> { throw new Error(`disk full while writing ${OPENAI}`) } }()
  const { redactor, secrets } = owner(failing)
  const { storage, world } = await machineWorld(secrets, redactor)
  t.after(() => world.shutdown())
  const before = world.head
  await assert.rejects(world.accept([{ kind: "text", text: `my key ${OPENAI}` }]), (error: Error) =>
    error instanceof IntakeRefused && error.code === "secret_not_stored" && /OPENAI_API_KEY/.test(error.message) && !error.message.includes(OPENAI) && /nothing of the message was recorded/.test(error.message))
  assert.ok(world.head.equals(before), "the head did not move")
  assert.deepEqual(storage.holds(OPENAI), [])
})

test("words from outside and the machine's own inputs pass no intake: a letter's sender never writes this machine's keys", async t => {
  const { store, redactor, secrets } = owner()
  const { storage, world } = await machineWorld(secrets, redactor)
  t.after(() => world.shutdown())
  await world.accept([{ kind: "text", text: `a letter quoting ${OPENAI}` }], { origin: { via: "mail", from: "someone@example.com" } })
  assert.deepEqual(await store.list(), [], "nothing stored from a letter")
  assert.deepEqual(storage.holds(OPENAI), [], "the guard still marks the shape")
  await world.accept([{ kind: "text", text: `spoken ${OPENAI_OTHER}` }], { origin: { via: "call" } })
  assert.deepEqual((await store.list()).map(entry => entry.name), ["OPENAI_API_KEY"], "the person's words in a call are theirs")
})
