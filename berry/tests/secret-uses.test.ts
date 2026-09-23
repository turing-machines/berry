import assert from "node:assert/strict"
import test from "node:test"
import { createServer, type IncomingHttpHeaders, type Server } from "node:http"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Memory, type ByteStorage } from "../memory/memory.ts"
import type { Address } from "../memory/address.ts"
import { WebFetch } from "../adapters/web/web-fetch.ts"
import { HostComputer } from "../adapters/computer/host-computer.ts"
import { ComputerTools } from "../world/computer-tools.ts"
import type { FileValue, Files } from "../world/files.ts"
import { guardTool } from "../world/guard.ts"
import { appendValue, type Tool, type ToolInvocation } from "../processor/invocation.ts"
import { toolDefinitionAddress } from "../processor/context-descriptor.ts"
import { decodeUtf8 } from "../utils/utf8.ts"
import type { Json } from "../utils/json.ts"
import { heldSecrets } from "./fixtures/held-secrets.ts"

// Stan staging trace 2026-09-23: asked where an API key goes, the chat told the person to paste it into the chat or
// `store` it, where the append-only record would keep it for good. A key is named by its handle and put in by the tool
// that uses it, for the use the person allowed, and no byte of it is ever appended.
const KEY = "tok-1f2e3d4c5b6a7980-api"

class MemoryFiles implements Files {
  readonly values = new Map<string, FileValue>()
  read(path: string): FileValue | undefined { return this.values.get(path) }
  write(path: string, value: FileValue): void { this.values.set(path, value) }
}

/** Every byte the record was ever given, so a witness can say the key never reached it, in any spelling. */
class SpyStorage implements ByteStorage {
  readonly #bytes = new Map<string, Uint8Array>()
  read(address: Address): Uint8Array | undefined { return this.#bytes.get(address.toString())?.slice() }
  write(address: Address, bytes: Uint8Array): void { if (!this.#bytes.has(address.toString())) this.#bytes.set(address.toString(), Uint8Array.from(bytes)) }
  holds(needle: string): boolean {
    const spellings = [needle, JSON.stringify(needle).slice(1, -1), Buffer.from(needle).toString("base64")]
    return [...this.#bytes.values()].some(bytes => spellings.some(spelling => Buffer.from(bytes).includes(spelling)))
  }
}

type Heard = { path: string; headers: IncomingHttpHeaders }
const listen = async (t: { after(fn: () => Promise<void>): void }, answer: (path: string) => Readonly<{ status: number; headers?: Record<string, string> }> | undefined): Promise<Readonly<{ origin: string; heard: Heard[] }>> => {
  const heard: Heard[] = []
  const server: Server = createServer((request, response) => {
    heard.push({ path: request.url ?? "", headers: request.headers })
    const redirect = answer(request.url ?? "")
    if (redirect !== undefined) { response.writeHead(redirect.status, redirect.headers); response.end(); return }
    response.writeHead(200, { "content-type": "application/json" })
    response.end(JSON.stringify({ authorization: request.headers.authorization ?? null }))
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())))
  const address = server.address()
  if (address === null || typeof address === "string") throw new Error("no port")
  return { origin: `http://127.0.0.1:${address.port}`, heard }
}

const fixture = () => {
  const storage = new SpyStorage()
  const memory = new Memory(storage)
  const { secrets, redactor } = heldSecrets()
  let serial = 0
  const invocation = (tool: Tool, args: Json): ToolInvocation => ({ tool: toolDefinitionAddress(memory, tool.definition), argument: appendValue(memory, args), request: appendValue(memory, { serial: ++serial }), slot: 0 })
  const text = (address: Address): string => decodeUtf8(memory.get(address)!.data())
  return { storage, memory, secrets, redactor, invocation, text }
}

test("a web request names its key by handle: the origin the person allowed receives the value, and no byte of it reaches the record", async t => {
  const { storage, memory, secrets, redactor, invocation, text } = fixture()
  const api = await listen(t, () => undefined)
  await secrets.put("API_TOKEN", KEY, [api.origin])
  const fetch = guardTool(redactor, new WebFetch({ files: new MemoryFiles(), timeoutMs: 5_000, maxBytes: 100_000, secrets }))
  const result = await fetch.execute(memory, invocation(fetch, { url: `${api.origin}/echo`, headers: { Authorization: "Bearer {secret:API_TOKEN}", Accept: "application/json" } }))
  assert.equal(api.heard[0]!.headers.authorization, `Bearer ${KEY}`, "the service got the key")
  assert.equal(api.heard[0]!.headers.accept, "application/json", "a plain header rides as given, replacing the default of its name")
  assert.match(text(result), /\[secret:API_TOKEN\]/, "the echo stands as the mark")
  assert.equal(storage.holds(KEY), false, "no spelling of the key was ever appended")
  assert.equal((await secrets.names())[0]!.used, "2026-09-24T00:00:00Z", "the use is recorded, never the value")
})

test("a key is refused before any byte is sent where the person did not allow it, and a redirect to another origin goes without it", async t => {
  const { storage, memory, secrets, redactor, invocation } = fixture()
  const other = await listen(t, () => undefined)
  const api = await listen(t, path => path === "/away" ? { status: 302, headers: { location: `${other.origin}/echo` } } : path === "/home" ? { status: 301, headers: { location: "/echo" } } : undefined)
  await secrets.put("API_TOKEN", KEY, [api.origin])
  const fetch = guardTool(redactor, new WebFetch({ files: new MemoryFiles(), timeoutMs: 5_000, maxBytes: 100_000, secrets }))
  await assert.rejects(fetch.execute(memory, invocation(fetch, { url: `${other.origin}/echo`, headers: { Authorization: "Bearer {secret:API_TOKEN}" } })), new RegExp(`\\{secret:API_TOKEN\\} may be used at ${api.origin.replace(/[.]/g, "\\.")}, not ${other.origin.replace(/[.]/g, "\\.")}`))
  assert.equal(other.heard.length, 0, "the refused request never left")
  await fetch.execute(memory, invocation(fetch, { url: `${api.origin}/home`, headers: { Authorization: "Bearer {secret:API_TOKEN}" } }))
  assert.deepEqual(api.heard.slice(-2).map(heard => [heard.path, heard.headers.authorization]), [["/home", `Bearer ${KEY}`], ["/echo", `Bearer ${KEY}`]], "a hop within the origin keeps the key")
  await fetch.execute(memory, invocation(fetch, { url: `${api.origin}/away`, headers: { Authorization: "Bearer {secret:API_TOKEN}", "X-Plain": "kept" } }))
  assert.equal(other.heard.at(-1)!.path, "/echo")
  assert.equal(other.heard.at(-1)!.headers.authorization, undefined, "a hop to another origin carries no key")
  assert.equal(other.heard.at(-1)!.headers["x-plain"], "kept", "a header that held no key rides on")
  await assert.rejects(fetch.execute(memory, invocation(fetch, { url: `${api.origin}/echo`, headers: { Authorization: "Bearer {secret:NO_SUCH_KEY}" } })), /\{secret:NO_SUCH_KEY\} names no secret of this machine/)
  const bare = new WebFetch({ files: new MemoryFiles(), timeoutMs: 5_000, maxBytes: 100_000 })
  await assert.rejects(bare.execute(memory, invocation(bare, { url: `${api.origin}/echo`, headers: { Authorization: "Bearer {secret:API_TOKEN}" } })), /holds no keys/)
  await assert.rejects(fetch.execute(memory, invocation(fetch, { url: `${api.origin}/echo`, headers: { Host: "evil.example" } })), /not a header this call may set/)
  assert.equal(storage.holds(KEY), false)
})

test("a command names its key by handle in its environment: the process sees the value, its output stands with the mark", { skip: process.platform === "win32" }, async t => {
  const { storage, memory, secrets, redactor, invocation, text } = fixture()
  const root = await mkdtemp(join(tmpdir(), "berry-secret-uses-"))
  const computer = new HostComputer({ root, environment: { PATH: process.env["PATH"] }, isolated: false, terminationGraceMs: 200 })
  const tools = new ComputerTools(computer, 1_048_576, undefined, true, undefined, secrets)
  t.after(async () => { await tools.shutdown(true); await rm(root, { recursive: true, force: true }) })
  await secrets.put("API_TOKEN", KEY, ["exec"])
  await secrets.put("WEB_ONLY", "tok-web-only-00000000", ["https://api.example.com"])
  const exec = guardTool(redactor, tools.tools.find(tool => tool.definition.name === "exec")!)
  const result = await exec.execute(memory, invocation(exec, { command: 'printf "%s" "$X"', environment: { X: "{secret:API_TOKEN}" } }))
  assert.match(text(result), /\[secret:API_TOKEN\]/, "the process printed the value and the record holds the mark")
  await assert.rejects(exec.execute(memory, invocation(exec, { command: "true", environment: { X: "{secret:WEB_ONLY}" } })), /may be used at https:\/\/api\.example\.com, not exec/)
  assert.equal(storage.holds(KEY), false)
})
