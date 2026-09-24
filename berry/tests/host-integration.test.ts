import assert from "node:assert/strict"
import type { Json } from "../utils/json.ts"
import test from "node:test"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { once } from "node:events"
import { WebSocket } from "ws"
import { Composition, BerryServer, ModelCatalog, ModelFactory, FileSystem, type AccessPolicy, type Model, type Computer, type CompositionOptions } from "../public.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { appendValue } from "../processor/invocation.ts"
import { HostComputer } from "../adapters/computer/host-computer.ts"
import { decodeJson, jsonObject } from "../utils/json.ts"
import { compileSeed, seedOffer } from "../composition/seed.ts"
import { readSource } from "../composition/source.ts"
import { importBundle } from "../memory/bundle.ts"
import { readContextDescriptor, toolDefinitionAt } from "../processor/context-descriptor.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { setTimeout as delay } from "node:timers/promises"

const catalog = ModelCatalog.fromText(`providers:
  fixture:
    protocol: openai
    auth_env: UNUSED_FIXTURE_KEY
models:
  fixture:
    provider: fixture
    wire: fixture
    max_output: 128
`)

test("a Cloud composition supplies registration data to its first generation and refreshes it on cold start", async t => {
  const directory = mkdtempSync(join(tmpdir(), "berry-profile-boot-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  let account = { id: "owner", name: "Alex", email: "alex@example.test" }
  let reads = 0, generations = 0
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    assert.equal(String(url), "https://account.example/api/services/profile")
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer paired-installation")
    reads++
    return Response.json(account)
  })
  t.mock.method(ModelFactory.prototype, "create", () => ({ generate: async (context: Parameters<Model["generate"]>[0]) => {
    generations++
    assert.match(JSON.stringify(context), new RegExp(account.name))
    assert.match(JSON.stringify(context), new RegExp(account.email.replaceAll(".", "\\.")))
    assert.match(JSON.stringify(context), /Registered name/)
    return ScriptedModel.say("Hello")
  } }))
  const options: CompositionOptions = {
    environment: { BERRY_DIR: join(directory, "state"), BERRY_WORKSPACE: join(directory, "workspace"), BERRY_MODEL: "text", LOG: "off" },
    computer: { spawn: async () => { throw new Error("unused") } }, files: new FileSystem({ root: join(directory, "workspace"), create: true }),
    services: { default: { mode: "cloud", gateway: "https://account.example/api/inference", token: "paired-installation" } },
    catalog: ModelCatalog.fromText(JSON.stringify({ providers: { cloud: { protocol: "openrouter", base_url: "https://account.example/api/inference", auth_env: "BERRY_CLOUD_TOKEN" } }, models: { text: { provider: "cloud", wire: "fixture", max_output: 128 } } })),
  }
  let runtime = new Composition(options)
  t.after(() => runtime.shutdown())
  await runtime.ready
  assert.equal(reads, 1)
  assert.equal(generations, 0, "registration sync does not call a model")
  await runtime.world.resume()
  assert.ok(generations > 0)
  await runtime.shutdown()
  account = { ...account, name: "Alexandra", email: "new@example.test" }
  runtime = new Composition(options)
  await runtime.ready
  assert.equal(reads, 2)
  const before = generations
  await runtime.world.accept([{ kind: "text", text: "Hello again" }])
  await runtime.world.resume()
  assert.ok(generations > before)
})

test("the chat's context states the machine's own email address: it is never a task's to learn", async t => {
  // Phone 2026-09-23T08:35Z: asked for the machine's address, the chat said it would find out and launched a task.
  const directory = mkdtempSync(join(tmpdir(), "berry-mail-address-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  let seen = ""
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url)).pathname
    if (path === "/api/services/mail/address") return Response.json({ address: "berry-abc123@mail.example.test" })
    if (path === "/api/services/profile") return Response.json({ id: "owner", name: "Alex", email: "alex@example.test" })
    // The inbox is a long poll: it holds until the machine lets go of it.
    return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true }))
  })
  t.mock.method(ModelFactory.prototype, "create", () => ({ generate: async (context: Parameters<Model["generate"]>[0]) => { seen = JSON.stringify(context); return ScriptedModel.say("Hello") } }))
  const runtime = new Composition({
    environment: { BERRY_DIR: join(directory, "state"), BERRY_WORKSPACE: join(directory, "workspace"), BERRY_MODEL: "text", LOG: "off" },
    computer: { spawn: async () => { throw new Error("unused") } }, files: new FileSystem({ root: join(directory, "workspace"), create: true }),
    services: { default: { mode: "cloud", gateway: "https://account.example/api/inference", token: "paired-installation" }, mail: { mode: "cloud", gateway: "https://account.example/api/services", token: "paired-installation" } },
    catalog: ModelCatalog.fromText(JSON.stringify({ providers: { cloud: { protocol: "openrouter", base_url: "https://account.example/api/inference", auth_env: "BERRY_CLOUD_TOKEN" } }, models: { text: { provider: "cloud", wire: "fixture", max_output: 128 } } })),
  })
  t.after(() => runtime.shutdown())
  await runtime.ready
  for (let attempt = 0; attempt < 100 && !seen.includes("berry-abc123"); attempt++) {
    await runtime.world.accept([{ kind: "text", text: "What is your email address?" }])
    await runtime.world.resume()
    if (!seen.includes("berry-abc123")) await delay(20)
  }
  assert.match(seen, /This machine's own email address: berry-abc123@mail\.example\.test/)
})

test("a routine that names the modalities it needs runs on a row that reads them: a picture a text-only row cannot see is read with look", async t => {
  // Dev 2026-09-21: asked what a picture showed, a task on a text-only row installed OCR for fourteen minutes and never answered.
  const directory = mkdtempSync(join(tmpdir(), "berry-look-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0])
  const seen: { row: string; pictures: number }[] = []
  const runtime = new Composition({
    environment: { BERRY_DIR: join(directory, "state"), BERRY_WORKSPACE: join(directory, "workspace"), BERRY_MODEL: "blind", UNUSED_FIXTURE_KEY: "fixture", LOG: "off" },
    catalog: ModelCatalog.fromText(`providers:
  fixture: {protocol: openrouter, auth_env: UNUSED_FIXTURE_KEY}
models:
  blind: {provider: fixture, wire: blind, max_output: 128, modalities: {input: [text], output: [text]}}
  eyes: {provider: fixture, wire: eyes, max_output: 128, modalities: {input: [text, image], output: [text]}}
`),
    models: { create: (row: string) => ({ generate: async context => {
      const pictures = context.messages.flatMap(message => message.content).filter(part => part.kind === "data" && part.mediaType === "image/png")
      seen.push({ row, pictures: pictures.length })
      if (row === "blind" && seen.filter(held => held.row === "blind").length === 1) {
        const picture = pictures[0]
        assert.ok(picture?.kind === "data", "the person's picture stands in the chat's window")
        return ScriptedModel.call("look", { question: "What is in the picture?", pictures: [`sha256:${picture.address}`] })
      }
      return ScriptedModel.say("A single red pixel")
    } }) },
    files: new FileSystem({ root: join(directory, "workspace"), create: true }), computer: { spawn: async () => { throw new Error("unused") } },
  })
  t.after(() => runtime.shutdown())
  await runtime.ready
  await runtime.world.accept([{ kind: "text", text: "What is in the picture?" }, { kind: "data", data: png, mediaType: "image/png", name: "picture.png" }])
  await runtime.world.resume()
  const looked = seen.find(held => held.row === "eyes")
  assert.ok(looked !== undefined, `look ran on the row that reads images: ${JSON.stringify(seen)}`)
  assert.equal(looked.pictures, 1, "the picture the argument names is in look's first window, not a load away")
  assert.deepEqual(seen.map(held => held.row), ["blind", "eyes", "blind"], "the chat stays on the selected row; only look moves")
})

test("a routine whose modalities no catalog row covers is withheld, not offered", async t => {
  const directory = mkdtempSync(join(tmpdir(), "berry-look-none-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  let offered: readonly string[] = []
  const runtime = new Composition({
    environment: { BERRY_DIR: join(directory, "state"), BERRY_WORKSPACE: join(directory, "workspace"), BERRY_MODEL: "blind", UNUSED_FIXTURE_KEY: "fixture", LOG: "off" },
    catalog: ModelCatalog.fromText(`providers:
  fixture: {protocol: openrouter, auth_env: UNUSED_FIXTURE_KEY}
models:
  blind: {provider: fixture, wire: blind, max_output: 128, modalities: {input: [text], output: [text]}}
`),
    models: { create: () => ({ generate: async context => { offered = context.tools.map(tool => tool.name); return ScriptedModel.say("Hello") } }) },
    files: new FileSystem({ root: join(directory, "workspace"), create: true }), computer: { spawn: async () => { throw new Error("unused") } },
  })
  t.after(() => runtime.shutdown())
  await runtime.ready
  await runtime.world.accept([{ kind: "text", text: "Hello" }])
  await runtime.world.resume()
  assert.ok(offered.includes("task") && !offered.includes("look"), `offered: ${offered.join(", ")}`)
})

test("host restoration resumes unfinished work without any connected client or new person input", { timeout: 15_000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), "berry-host-restore-"))
  const environment = { BERRY_DIR: join(directory, "state"), BERRY_WORKSPACE: join(directory, "workspace"), BERRY_MODEL: "fixture", BERRY_MODEL_CLASSIFIER: "check", UNUSED_FIXTURE_KEY: "fixture", LOG: "off" }
  let launches = 0, taskTurns = 0
  const waitForTurn = async (count: number) => {
    for (let attempt = 0; attempt < 1000 && taskTurns < count; attempt++) await delay(10)
    assert.equal(taskTurns, count)
  }
  const options: CompositionOptions = { environment, catalog: ModelCatalog.fromText(`providers:
  fixture: {protocol: openrouter, auth_env: UNUSED_FIXTURE_KEY}
models:
  fixture: {provider: fixture, wire: fixture, max_output: 128}
  check: {provider: fixture, wire: check, class: classifier, context: 32000, modalities: {input: [text], output: []}}
`),
    files: new FileSystem({ root: environment.BERRY_WORKSPACE, create: true }), computer: { spawn: async () => { throw new Error("unused") } },
    models: { classify: () => ({ classify: async () => ({ answers: {} }) }), create: () => ({ generate: async (context, signal) => {
      if (context.argument?.text?.includes('"request"')) {
        taskTurns++
        await new Promise<void>((_resolve, reject) => {
          if (signal?.aborted) reject(signal.reason)
          else signal?.addEventListener("abort", () => reject(signal.reason), { once: true })
        })
      }
      if (launches++ === 0) return ScriptedModel.call("task", { title: "Website", request: "Build a website" })
      return ScriptedModel.say("The task is running")
    } }) },
  }
  let runtime = new Composition(options)
  t.after(async () => { await runtime.shutdown(); rmSync(directory, { recursive: true, force: true }) })
  await runtime.ready
  await runtime.world.accept([{ kind: "text", text: "Build a website" }])
  void runtime.world.resume().catch(() => undefined)
  await waitForTurn(1)
  const task = runtime.world.sessions({ ended: true })[1]!.sessid
  await runtime.shutdown()
  runtime = new Composition(options)
  await runtime.ready
  await waitForTurn(2)
  assert.ok(runtime.world.sessions({ ended: true }).find(session => session.sessid.equals(task))?.busy)
  assert.equal(runtime.world.sessions({ ended: true }).length, 2, "restoration does not launch another task")
})

const fixture = async (t: { after(fn: () => Promise<void>): void }, access?: AccessPolicy, configured: Record<string, string> = {}, extra: Readonly<{ returns?: Json; answer?: string }> = {}) => {
  const directory = mkdtempSync(join(tmpdir(), "berry-host-"))
  const environment = { BERRY_DIR: join(directory, "state"), BERRY_WORKSPACE: join(directory, "workspace"), BERRY_MODEL: "fixture", LOG: "off", ...configured }
  const model: Model = { generate: async () => ({ items: [{ kind: "text", text: extra.answer ?? "fixture complete" }], finishReason: "stop" }) }
  const runtime = new Composition({ environment, catalog, models: { create: () => model }, ...(extra.returns === undefined ? {} : { returns: extra.returns }),
    files: new FileSystem({ root: environment.BERRY_WORKSPACE, create: true }),
    computer: { spawn: async () => { throw new Error("fixture cannot execute commands") } } })
  await runtime.ready
  const server = new BerryServer({ world: runtime.world, ...(access === undefined ? {} : { access }) })
  t.after(async () => { await runtime.world.interrupt(); await server.close(); await runtime.shutdown(); rmSync(directory, { recursive: true, force: true }) })
  return { runtime, server, environment }
}

test("host timers retain residency and survive update shutdown with passive recordings", async t => {
  const directory = mkdtempSync(join(tmpdir(), "berry-host-timer-"))
  const environment = { BERRY_DIR: join(directory, "state"), BERRY_WORKSPACE: join(directory, "workspace"), BERRY_MODEL: "fixture", LOG: "off" }
  let generated = 0
  const options: CompositionOptions = { environment, catalog,
    files: new FileSystem({ root: environment.BERRY_WORKSPACE, create: true }), computer: { spawn: async () => { throw new Error("unused") } },
    models: { create: () => ({ generate: async () => { generated++; return { items: [{ kind: "text", text: "Done" }], finishReason: "stop" } } }) },
  }
  let runtime = new Composition(options)
  t.after(async () => { await runtime.shutdown(); rmSync(directory, { recursive: true, force: true }) })
  await runtime.ready
  await runtime.world.resume()
  const read = (address: Parameters<typeof runtime.world.read>[0]) => jsonObject(decodeJson(runtime.world.read(address)!.data()), "host value")
  const id = read(await runtime.recordings.open({ source: "host recorder" })).id as string
  const snapshot = await runtime.recordings.append(id, 0, { text: "Keep this" })
  const scheduled = read(await runtime.timers.set("2099-01-01T00:00:00Z", { kind: "input", to: "root", value: "Due later" }))
  assert.equal(runtime.activity.busy, true, "pending timers prevent automatic host parking")
  assert.equal(runtime.world.busy, false, "a future timer owns no model run")
  assert.deepEqual(await runtime.prepareUpdate(), { ready: true })
  await runtime.shutdown()
  runtime = new Composition(options)
  await runtime.ready
  assert.equal(runtime.timers.pending().length, 1)
  assert.ok(runtime.recordings.snapshot(id).equals(snapshot))
  assert.equal(generated, 1)
  await runtime.timers.cancel(scheduled.id as string)
  assert.equal(runtime.activity.busy, false)
  assert.equal(runtime.world.sessions({ ended: true }).length, 1)
})

test("a fresh shell launches tasks and does no web work of its own: configured search and page reads are the task program's, offered without loading a descriptor", async t => {
  const { runtime } = (await fixture(t, undefined, { SERPER_API_KEY: "isolated-search-fixture" }))
  const tools = runtime.world.compile().tools.map(tool => tool.name)
  assert.ok(tools.includes("task"), "the chat calls tasks, programs that run as sessions of their own")
  assert.ok(tools.includes("send"))
  assert.ok(!tools.includes("web_search") && !tools.includes("web_fetch"), "the web is a task's, never the conversation's turn")
  const memory = volatileMemory()
  const source = readSource(new URL("../seed", import.meta.url).pathname)
  const task = readContextDescriptor(memory, importBundle(memory, compileSeed(source, "task", seedOffer(source))))
  assert.equal(task.session, true, "the task declares itself a session")
  const offered = task.tools.flatMap(address => { const definition = toolDefinitionAt(memory, address); return definition === undefined ? [] : [definition.name] })
  assert.ok(offered.includes("web_search") && offered.includes("web_fetch"), "the task program holds the web tools")
})

test("a deployment's returns contract makes the machine refuse a narration as the answer and take the JSON it asks for", async t => {
  const returns = { type: "object", required: ["answer"], additionalProperties: false, properties: { answer: { type: "string" } } }
  const narrated = (await fixture(t, undefined, { BERRY_STEPS: "3" }, { returns, answer: "Let me look at the page now." }))
  assert.deepEqual(narrated.runtime.world.compile().responseSchema, returns, "the root frame carries the deployment's schema")
  await narrated.runtime.world.resume()
  assert.notEqual(narrated.runtime.world.status, "terminal", "words that are not the JSON asked for never stand as the return")
  assert.match(JSON.stringify(narrated.runtime.world.compile().messages), /one JSON value matching its result schema: the value ends the turn/, "the refusal names the contract, not only the parser's token")
  const answered = (await fixture(t, undefined, { BERRY_STEPS: "3" }, { returns, answer: JSON.stringify({ answer: "42" }) }))
  const result = await answered.runtime.world.resume()
  assert.equal(answered.runtime.world.status, "terminal")
  assert.equal(result.steps, 1, "the JSON asked for returns at once")
  // The reader is total: a value the schema accepts returns whatever words led to it, and the words stand as notes.
  const noted = (await fixture(t, undefined, { BERRY_STEPS: "3" }, { returns, answer: "The page shows the answer.\n\n```json\n{\"answer\":\"42\"}\n```" }))
  const settled = await noted.runtime.world.resume()
  assert.equal(noted.runtime.world.status, "terminal", "words before the value cost no second generation")
  assert.equal(settled.steps, 1)
  const last = [...noted.runtime.world.compile().messages].reverse().find(message => message.role === "assistant")
  assert.equal(last?.content.map(part => part.kind === "text" ? part.text : "").join(""), '{"answer":"42"}', "the value alone is the return")
  const returned = noted.runtime.world.trace().events.map(({ event }) => event).find(event => event.kind === "return")
  assert.ok(returned?.kind === "return" && returned.notes !== undefined, "the words stand as the return's notes")
  assert.equal(new TextDecoder().decode(noted.runtime.world.read(returned.notes)!.data()), "The page shows the answer.")
})

test("a prelude's connection outlives the settle run that made it, so the next step calls the server's tool", async t => {
  const directory = mkdtempSync(join(tmpdir(), "berry-host-prelude-"))
  const environment = { ...process.env, BERRY_DIR: join(directory, "state"), BERRY_WORKSPACE: join(directory, "workspace"), BERRY_MODEL: "fixture", LOG: "off", BERRY_STEPS: "3" }
  const model: Model = { generate: async () => ({ items: [{ kind: "text", text: "fixture complete" }], finishReason: "stop" }) }
  const runtime = new Composition({ environment, catalog, models: { create: () => model } })
  t.after(async () => { await runtime.shutdown(); rmSync(directory, { recursive: true, force: true }) })
  await runtime.ready
  // The computer's shell sees no variable of this test: the server is named by absolute paths.
  const server = process.platform === "win32" ? `& "${process.execPath}" "${join(import.meta.dirname, "fixtures/mcp-server.mjs")}"` : `"${process.execPath}" "${join(import.meta.dirname, "fixtures/mcp-server.mjs")}"`
  // A connection's tools are offered where a connecting tool is: the browser skill offers mcp, so its reading comes first.
  await runtime.prelude([{ skill: "browser-work" }, { tool: "mcp", args: { action: "connect", command: server, name: "fixture" } }, { tool: "echo", args: { value: 42 } }])
  assert.equal(runtime.world.status, "ready")
  const standing = runtime.mcp.list() as Readonly<{ standing: boolean }>[]
  assert.equal(standing[0]?.standing, true, "the connection stands after the run that made it ended")
  const text = JSON.stringify(runtime.world.compile().messages)
  assert.match(text, /value.{1,12}42/, "the connected tool's receipt stands in the window")
  assert.ok(runtime.world.compile().tools.some(tool => tool.name === "echo"), "the connection's tools are offered to the model's first generation")
})

test("a deployment's prelude reads a skill and lands the machine's own receipts before the first generation", async t => {
  const { runtime } = (await fixture(t, undefined, { BERRY_STEPS: "3" }))
  await runtime.prelude([{ skill: "computer-work" }, { tool: "store", args: { value: { scene: "prepared" } } }])
  assert.equal(runtime.world.status, "ready", "no generation was admitted; the model is asked next")
  const context = runtime.world.compile()
  assert.ok(context.tools.some(tool => tool.name === "exec"), "the skill the machine read offers its tools as the model's own reading would")
  const text = JSON.stringify(context.messages)
  assert.match(text, /Machine initiated these invocations/)
  assert.match(text, /computer-work/, "the skill's reading stands in the window")
  assert.match(text, /scene.{1,12}prepared/, "the second step's receipt stands in the window too")
  await assert.rejects(runtime.prelude([{ skill: "no-such-skill" }]), /names no skill/)
  await assert.rejects(runtime.prelude([{ tool: "no_such_tool", args: {} }]), /names no tool/)
  // A step that fails stands as its failure, and a later step naming a tool that failure left unoffered is skipped, never a fault.
  await runtime.prelude([{ tool: "exec", args: { command: "true" } }, { tool: "browser_snapshot", args: {} }])
  assert.equal(runtime.world.status, "ready")
  assert.match(JSON.stringify(runtime.world.compile().messages), /fixture cannot execute commands/, "the failed step's receipt stands in the window")
  const result = await runtime.world.resume()
  assert.equal(result.steps, 1, "the model's first generation is the run's first step")
  assert.equal(runtime.world.status, "terminal")
})

test("a hosted browser receipt uses its composed driver door without exposing the host capability", async t => {
  const { runtime } = (await fixture(t, undefined, { BERRY_BROWSER_DOOR: "https://driver.example/machine/fixture/" }))
  const memory = volatileMemory()
  const argument = appendValue(memory, { action: "open", url: "https://example.com" })
  const opening = runtime.browsers.execute(memory, { request: argument, tool: argument, argument, slot: 0 })
  // The receipt waits for the page's host: here the Glass window that would show it.
  for (let attempt = 0; runtime.browsers.list().length === 0 && attempt < 200; attempt++) await new Promise(resolve => setTimeout(resolve, 5))
  runtime.browsers.find(runtime.browsers.list()[0]!.host.split("/")[2]!, "host")!.host({ send: () => {}, close: () => {} }, "glass")
  const result = await opening
  const value = JSON.parse(new TextDecoder().decode(memory.get(result)!.data()))
  const token = /^wss:\/\/driver\.example\/machine\/fixture\/browser\/([^/]+)\/drive$/.exec(value.driver)?.[1]
  assert.ok(token)
  // The page's automation is a connection the machine makes itself; a computer that cannot run it leaves the page standing and the receipt saying why.
  assert.match(String(value.automation?.error), /fixture cannot execute commands/)
  assert.ok(runtime.browsers.find(token, "drive"))
  assert.equal(runtime.browsers.find(token, "host"), undefined)
  assert.equal(value.host, undefined)
})

test("host composition uses only supplied environment and isolates two durable machines", async t => {
  const a = (await fixture(t))
  const b = (await fixture(t))
  assert.deepEqual(a.runtime.environment.snapshot(), a.environment)
  assert.equal(a.runtime.environment.get("UNUSED_FIXTURE_KEY"), undefined)
  const before = b.runtime.world.head.toString()
  await a.runtime.world.input([{ kind: "text", text: "private input A" }])
  assert.equal(b.runtime.world.head.toString(), before)
  assert.notEqual(a.runtime.world.head.toString(), before)
  assert.ok(!JSON.stringify(b.runtime.world.compile()).includes("private input A"))
})

test("access policy runs before every data/control route and WebSocket upgrade", async t => {
  const requests: string[] = []
  const f = (await fixture(t, { authorize: request => {
    requests.push(`${request.upgrade ? "WS" : request.method} ${request.url}`)
    return { allowed: false, status: 401 }
  } }))
  await f.server.listen(0)
  const base = `http://127.0.0.1:${f.server.address()!.port}`
  const before = f.runtime.world.head.toString()
  for (const path of ["/state", "/trace", "/compile", "/conversation", "/data?address=bad", "/site/invalid/index.html", "/screen/frame?address=bad", "/browsers", "/casts"]) {
    assert.equal((await fetch(base+path)).status, 401, path)
  }
  for (const path of ["/send", "/resume", "/interrupt", "/browser/open", "/cast/open", "/screen/input", "/model"]) {
    assert.equal((await fetch(base+path, { method: "POST", body: "{}" })).status, 401, path)
  }
  for (const path of ["/events", "/browser/unknown/drive", "/cast/unknown/view"]) {
    const wire = new WebSocket(base.replace("http", "ws")+path)
    const response = await new Promise<number>((resolve,reject) => {
      wire.once("unexpected-response", (_, incoming) => { incoming.resume(); resolve(incoming.statusCode!); wire.terminate() })
      wire.on("error", error => { if (wire.readyState !== WebSocket.CLOSING && wire.readyState !== WebSocket.CLOSED) reject(error) })
    })
    assert.equal(response,401)
  }
  assert.equal(f.runtime.world.head.toString(),before)
  assert.ok(requests.includes("WS /browser/unknown/drive"))
})

test("access failure is closed and revocation ends an admitted event stream", async t => {
  const lifetime = new AbortController()
  let unavailable = false
  const f = (await fixture(t, { authorize: () => {
    if (unavailable) throw new Error("identity backend unavailable")
    return { allowed: true, lifetime: lifetime.signal }
  } }))
  await f.server.listen(0)
  const base = `http://127.0.0.1:${f.server.address()!.port}`
  const wire = new WebSocket(base.replace("http", "ws")+"/events")
  const message = once(wire, "message")
  await message
  const closed = once(wire, "close")
  lifetime.abort()
  await closed
  assert.equal((await fetch(base+"/state")).status,401)
  unavailable = true
  assert.equal((await fetch(base+"/state")).status,503)
})

test("transport releases host observers on HTTP, WebSocket and rejected upgrade paths", async t => {
  let active = 0
  const f = (await fixture(t, { authorize: () => {
    active++
    let released = false
    return { allowed: true, release: () => { if (!released) { released = true; active-- } } }
  } }))
  await f.server.listen(0)
  const base = `http://127.0.0.1:${f.server.address()!.port}`
  const response = await fetch(base + "/state")
  await response.text()
  assert.equal(active, 0)
  const wire = new WebSocket(base.replace("http", "ws") + "/events")
  await once(wire, "open")
  assert.equal(active, 1)
  const closed = once(wire, "close")
  wire.close()
  await closed
  // Closing the client can precede the server's socket close event.
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(active, 0)
  const rejected = new WebSocket(base.replace("http", "ws") + "/browser/missing/drive")
  rejected.on("error", () => {})
  await new Promise<void>(resolve => rejected.once("close", () => resolve()))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(active, 0)
})

test("anonymous standalone mode cannot accidentally bind a public interface", async t => {
  const f = (await fixture(t))
  await assert.rejects(f.server.listen(0,"0.0.0.0"),/access policy/)
  await f.server.listen(0)
  assert.equal((await fetch(`http://127.0.0.1:${f.server.address()!.port}/state`)).status,200)
})

test("custom resource ports share one durable workspace across tools, commands and runtime restarts", async t => {
  const directory = mkdtempSync(join(tmpdir(), "berry-resource-pair-"))
  const attached = join(directory, "attached-workspace")
  const unused = join(directory, "must-not-be-created")
  const environment = { BERRY_DIR: join(directory, "state"), BERRY_WORKSPACE: unused, BERRY_MODEL: "fixture", LOG: "off" }
  const files = new FileSystem({ root: attached, create: true, spellings: { "/workspace": attached } })
  const computers: Computer = { spawn: async launch => {
    assert.equal(launch.command, "fixture-append")
    const file = await files.read("/workspace/report.txt")
    assert.ok(file?.kind === "file")
    assert.equal(new TextDecoder().decode(await file.read()), "written by the file tool")
    const bytes = new TextEncoder().encode("updated on the attached computer")
    await files.write("/workspace/report.txt", { kind: "file", size: bytes.length, read: () => bytes })
    return { cwd: "/workspace", write: async () => 0, close: async () => {}, stop: async () => {}, release: () => {},
      events: async function* () { yield { kind: "exit" as const, code: 0, signal: null } } }
  } }
  let step = 0
  const model: Model = { generate: async context => {
    const call = (tool: string, args: { [key: string]: string }) => ({ items: [{ kind: "call" as const, tool, arguments: args }], finishReason: "tool" as const })
    switch (step++) {
      case 0: return call("write_file", { path: "/workspace/report.txt", text: "written by the file tool" })
      case 1: return call("exec", { command: "fixture-append" })
      case 2: return call("read_file", { path: "/workspace/report.txt" })
      default:
        assert.match(JSON.stringify(context.messages), /updated on the attached computer/)
        return { items: [{ kind: "text", text: "resource pair verified" }], finishReason: "stop" }
    }
  } }
  let runtime = new Composition({ environment, catalog, models: { create: () => model }, computer: computers, files })
  await runtime.ready
  t.after(async () => { await runtime.shutdown(); rmSync(directory, { recursive: true, force: true }) })
  // The chat lists no work skill since 2026-09-20, work being a task's: a deployment that works on the root line
  // reads the skill by its prelude, as the benches do.
  await runtime.prelude([{ skill: "computer-work" }])
  await runtime.world.input([{ kind: "text", text: "Write, change and read the same workspace file" }])
  assert.equal(step, 4)
  assert.match(JSON.stringify(runtime.world.compile()), /resource pair verified/)
  assert.equal(existsSync(unused), false, "a custom port must not create a second local workspace")
  const head = runtime.world.head.toString()
  await runtime.shutdown()
  runtime = new Composition({ environment, catalog, models: { create: () => ({ generate: async () => ({ items: [], finishReason: "stop" }) }) },
    computer: computers, files: new FileSystem({ root: attached, spellings: { "/workspace": attached } }) })
  await runtime.ready
  assert.equal(runtime.world.head.toString(), head)
  assert.match(JSON.stringify(runtime.world.compile()), /updated on the attached computer/)
  const stored = await files.read("/workspace/report.txt")
  assert.ok(stored?.kind === "file")
  assert.equal(new TextDecoder().decode(await stored.read()), "updated on the attached computer")
  assert.equal(existsSync(unused), false)
})

test("partial custom resource pairs fail before creating durable state", () => {
  const directory = mkdtempSync(join(tmpdir(), "berry-refused-pair-"))
  const state = join(directory, "state")
  const environment = { BERRY_DIR: state }
  const computer: Computer = { spawn: async () => { throw new Error("must not execute") } }
  const files = { read: () => undefined, write: () => {} }
  try {
    for (const partial of [{ computer }, { files }]) {
      assert.throws(() => new Composition({ environment, ...partial } as CompositionOptions), /supplied together/)
      assert.equal(existsSync(state), false)
    }
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

test("host-composed secret paths stay hidden from the default local Computer", { skip: !HostComputer.isolationAvailable(), timeout: 10_000 }, async t => {
  // /tmp is independently remounted; a home fixture proves explicit masking.
  const directory = mkdtempSync(join(homedir(), ".berry-secret-test-"))
  const secret = join(directory, "service.env")
  writeFileSync(secret, "HOST_SERVICE_SECRET=fixture-secret")
  writeFileSync(join(directory, "visible"), "visible")
  let step = 0
  const model: Model = { generate: async context => {
    if (step++ === 0) return { items: [{ kind: "call", tool: "exec", arguments: {
      command: `test -s '${directory}/visible' && test ! -s '${secret}' && test -z "$HOST_SERVICE_SECRET" && echo isolation-verified`,
    } }], finishReason: "tool" }
    const messages = JSON.stringify(context.messages)
    const last = context.messages.findLast(item => item.role === "tool")!
    const text = last.content.find(item => item.kind === "text")
    assert.ok(text?.kind === "text")
    const receipt = JSON.parse(text.text).result.value
    assert.equal(receipt.exitCode, 0)
    assert.equal(receipt.stdout, "isolation-verified\n")
    assert.doesNotMatch(messages, /fixture-secret/)
    return { items: [{ kind: "text", text: "verified" }], finishReason: "stop" }
  } }
  const runtime = new Composition({ catalog, models: { create: () => model }, computerHidden: [secret],
    environment: { BERRY_DIR: join(directory, "state"), BERRY_WORKSPACE: join(directory, "workspace"), BERRY_MODEL: "fixture", LOG: "off", HOST_SERVICE_SECRET: "fixture-secret" } })
  await runtime.ready
  t.after(async () => { await runtime.shutdown(); rmSync(directory, { recursive: true, force: true }) })
  await runtime.prelude([{ skill: "computer-work" }])
  await runtime.world.input([{ kind: "text", text: "Verify host secret isolation" }])
  assert.equal(step, 2)
})
