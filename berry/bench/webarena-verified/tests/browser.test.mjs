import assert from "node:assert/strict"
import test from "node:test"
import { createRequire } from "node:module"
import { createServer } from "node:http"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { Composition } from "../../../composition/runtime.ts"
import { BerryServer } from "../../../server/server.ts"
import { ModelCatalog } from "../../../adapters/models/model-catalog.ts"
import { FileSystem } from "../../../adapters/computer/file-system.ts"
import { McpClient } from "../../../seed/mcp/client.ts"
import { HostComputer } from "../../../adapters/computer/host-computer.ts"
import { ProcessAttachment } from "../../../world/process-attachment.ts"
import { appendValue } from "../../../processor/invocation.ts"
import { toolDefinitionAddress as definitionAddress } from "../../../processor/context-descriptor.ts"
import { decodeJson } from "../../../utils/json.ts"

const require = createRequire(import.meta.url)
const { chromium } = require("playwright")
const executable = process.env.BENCH_CHROMIUM ?? chromium.executablePath()

test("benchmark isolation hides answers while the archived runner and workspace remain usable", { skip: !HostComputer.isolationAvailable(), timeout: 20_000 }, async () => {
  const base = join(import.meta.dirname, "../../../.berry")
  mkdirSync(base, { recursive: true })
  const root = mkdtempSync(join(base, "webarena-isolation-"))
  const hidden = join(root, "bench")
  const evaluator = join(hidden, ".venv")
  const workspace = join(hidden, "results/1/0/workspace")
  mkdirSync(workspace, { recursive: true })
  mkdirSync(evaluator)
  writeFileSync(join(evaluator, "answer.txt"), "private expected answer")
  const program = join(root, "archived-runner.cjs")
  writeFileSync(program, `const fs = require('node:fs'); if (fs.existsSync(${JSON.stringify(join(evaluator, "answer.txt"))})) throw Error('answer leaked'); fs.writeFileSync('/workspace/proof.txt', 'visible workspace'); console.log('isolated')`)
  const computer = new HostComputer({ root: workspace, temporary: join(workspace, ".tmp"), hidden: [hidden, evaluator], environment: { PATH: process.env.PATH } })
  const quote = text => "'" + text.replaceAll("'", "'\"'\"'") + "'"
  try {
    const child = await computer.spawn({ request: "isolation", command: `${quote(process.execPath)} ${quote(program)}` }, new AbortController().signal)
    const result = await new ProcessAttachment(child, 65536).observe(10_000, undefined, "exit")
    assert.equal(result.events.find(event => event.kind === "exit")?.code, 0, JSON.stringify(result))
    assert.equal(readFileSync(join(workspace, "proof.txt"), "utf8"), "visible workspace")
  } finally { await computer.reset(); rmSync(root, { recursive: true, force: true }) }
})

test("Berry browser MCP records the submitted form and response in a completed HAR", { skip: !existsSync(executable), timeout: 40_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "berry-webarena-test-"))
  const requests = []
  const site = createServer((req, res) => {
    requests.push({ url: req.url, header: req.headers["x-benchmark-user"] })
    res.setHeader("content-type", "text/html")
    if (req.url === "/submit") {
      let body = ""
      req.on("data", chunk => { body += chunk })
      req.on("end", () => res.end(`<title>Saved</title><p>Saved ${body}</p>`))
    } else res.end('<title>Form fixture</title><form action="/submit" method="POST"><label>Name<input name="name"></label><button>Save</button></form>')
  })
  await new Promise(resolve => site.listen(0, "127.0.0.1", resolve))
  const url = `http://127.0.0.1:${site.address().port}`
  writeFileSync(join(root, "storage.json"), JSON.stringify({ cookies: [], origins: [] }))
  writeFileSync(join(root, "browser.json"), JSON.stringify({ chromium: executable, directory: root,
    sites: { fixture: { url, headers: { "X-Benchmark-User": "fixture" } } } }))
  const runtime = new Composition({
    environment: { BERRY_DIR: join(root, "state"), BERRY_WORKSPACE: join(root, "workspace"), BERRY_MODEL: "fixture", LOG: "off" },
    computer: { spawn: async () => { throw new Error("No scripted machine tools") }, reset: async () => {} },
    files: new FileSystem({ root: join(root, "workspace"), create: true }),
    models: { create: () => ({ generate: async () => ({ items: [], finishReason: "stop" }) }) },
    catalog: ModelCatalog.fromText("providers:\n  fixture:\n    protocol: openai\n    auth_env: UNUSED\nmodels:\n  fixture:\n    provider: fixture\n    wire: fixture\n    max_output: 128\n"),
    browserCommand: [process.execPath, join(import.meta.dirname, "../browser.mjs"), "--host", join(root, "browser.json")],
  })
  const server = new BerryServer({ runtime })
  t.after(async () => {
    await runtime.shutdown(); await server.close()
    site.closeAllConnections(); await new Promise(resolve => site.close(resolve))
    rmSync(root, { recursive: true, force: true })
  })
  await server.listen(0)
  const session = runtime.browsers.open("fixture", url)
  await session.ready()
  const driver = `ws://127.0.0.1:${server.address().port}/browser/${session.driveToken}/drive`
  const client = new McpClient(process.execPath, [join(dirname(require.resolve("@playwright/mcp/package.json")), "cli.js"), "--cdp-endpoint", driver, "--output-dir", root], root)
  t.after(() => client.close())
  await client.start()
  let serial = 0
  const call = async (tool, args) => {
    const result = await client.execute(JSON.stringify({ id: ++serial, tool, args, timeoutMs: 10_000 }))
    assert.equal(result.ok, true, JSON.stringify(result))
    return result
  }
  await call("browser_snapshot", { filename: "before.md" })
  assert.match(readFileSync(join(root, "before.md"), "utf8"), /textbox "Name"/)
  // The normal foreign MCP tool executes on Berry's page projection, including real POST navigation.
  await call("browser_evaluate", { function: "() => { document.querySelector('input').value = 'Berry'; document.querySelector('form').requestSubmit() }" })
  const after = await call("browser_snapshot", { filename: "after.md" })
  assert.match(readFileSync(join(root, "after.md"), "utf8"), /Saved name=Berry/)
  // The snapshot the server wrote beside its reply rides the reply: the page is read in the generation that asked.
  assert.deepEqual(after.artifacts, [join(root, "after.md")])
  assert.match(after.artifactText[join(root, "after.md")], /Saved name=Berry/)
  await client.close()
  await runtime.shutdown()
  const files = readdirSync(join(root, "browser"))
  assert.equal(files.filter(file => file.endsWith(".complete")).length, 1)
  const har = JSON.parse(readFileSync(join(root, "browser", files.find(file => file.endsWith(".har"))), "utf8"))
  const post = har.log.entries.find(entry => entry.request.method === "POST")
  assert.equal(post.request.url, `${url}/submit`)
  assert.equal(post.request.postData.text, "name=Berry")
  assert.match(post.response.content.text, /Saved name=Berry/)
  assert.equal(post.response.status, 200)
  assert.ok(requests.every(request => request.header === "fixture"))
})

test("opening a page connects its automation: the browser tools stand by name until the page closes", { skip: !existsSync(executable) || !HostComputer.isolationAvailable(), timeout: 60_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "berry-webarena-connect-"))
  const site = createServer((req, res) => { res.setHeader("content-type", "text/html"); res.end('<title>Connected fixture</title><h1>Hello from the fixture</h1>') })
  await new Promise(resolve => site.listen(0, "127.0.0.1", resolve))
  const url = `http://127.0.0.1:${site.address().port}`
  writeFileSync(join(root, "storage.json"), JSON.stringify({ cookies: [], origins: [] }))
  writeFileSync(join(root, "browser.json"), JSON.stringify({ chromium: executable, directory: root, sites: { fixture: { url, headers: {} } } }))
  mkdirSync(join(root, "workspace"), { recursive: true })
  // The driver door must be the port the server listens on: reserve one first, as the benchmark worker does.
  const reservation = createServer()
  await new Promise(resolve => reservation.listen(0, "127.0.0.1", resolve))
  const port = reservation.address().port
  await new Promise(resolve => reservation.close(resolve))
  const runtime = new Composition({
    environment: { ...process.env, BERRY_DIR: join(root, "state"), BERRY_WORKSPACE: join(root, "workspace"), BERRY_MODEL: "fixture", LOG: "off", BERRY_COMPUTER_UNSAFE: "0", BERRY_PORT: String(port), BERRY_BROWSER_DOOR: `http://127.0.0.1:${port}` },
    models: { create: () => ({ generate: async () => ({ items: [], finishReason: "stop" }) }) },
    catalog: ModelCatalog.fromText("providers:\n  fixture:\n    protocol: openai\n    auth_env: UNUSED\nmodels:\n  fixture:\n    provider: fixture\n    wire: fixture\n    max_output: 128\n"),
    browserCommand: [process.execPath, join(import.meta.dirname, "../browser.mjs"), "--host", join(root, "browser.json")],
  })
  const server = new BerryServer({ runtime })
  t.after(async () => {
    await runtime.shutdown(); await server.close()
    site.closeAllConnections(); await new Promise(resolve => site.close(resolve))
    rmSync(root, { recursive: true, force: true })
  })
  await runtime.ready
  await server.listen(port)
  const mem = (await import("../../../adapters/storage/volatile-storage.ts")).volatileMemory()
  let serial = 0
  const invoke = async (tool, args) => {
    const invocation = { tool: definitionAddress(mem, tool.definition), argument: appendValue(mem, args), request: appendValue(mem, { serial: ++serial }), slot: 0 }
    return decodeJson(mem.get(await tool.execute(mem, invocation)).data())
  }
  const opened = await invoke(runtime.browsers, { action: "open", url, title: "Connected" })
  assert.ok(opened.automation && opened.automation.error === undefined, JSON.stringify(opened).slice(0, 700))
  assert.ok(opened.automation.tools.includes("browser_snapshot") && opened.automation.tools.includes("browser_click"), "the page's automation offers the browser tools by name")
  const snapshot = runtime.mcp.tools.find(tool => tool.definition.name === "browser_snapshot")
  assert.ok(snapshot, "the connected tool stands as a binding")
  const reply = await invoke(snapshot, {})
  assert.equal(reply.ok, true, JSON.stringify(reply).slice(0, 300))
  assert.match(JSON.stringify(reply.result), /Hello from the fixture/, "the page reaches the model in the reply itself")
  await invoke(runtime.browsers, { action: "close", session: opened.id })
  await new Promise(resolve => setTimeout(resolve, 500))
  assert.equal(runtime.mcp.tools.length, 0, "closing the page ends its automation and its tools")
})
