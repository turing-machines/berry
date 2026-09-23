import assert from "node:assert/strict"
import test from "node:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { HostComputer } from "../adapters/computer/host-computer.ts"
import { ComputerTools } from "../world/computer-tools.ts"
import { Mcp } from "../world/mcp.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { Address } from "../memory/address.ts"
import { decodeJson, isJsonObject, type Json } from "../utils/json.ts"
import { appendValue, type Tool, type ToolInvocation } from "../processor/invocation.ts"
import { toolDefinitionAddress } from "../processor/context-descriptor.ts"
import { guardTool } from "../world/guard.ts"
import { heldSecrets } from "./fixtures/held-secrets.ts"

const SECRET = "tok-9f8e7d6c5b4a3210-secret"

const fixture = async (t: { after(fn: () => Promise<void>): void }) => {
  const root = await mkdtemp(join(tmpdir(), "berry-mcp-secrets-"))
  const computer = new HostComputer({ root, isolated: process.platform === "linux", environment: {
    PATH: process.env.PATH, HOME: root, SystemRoot: process.env.SystemRoot,
    BERRY_NODE: process.execPath,
    BERRY_MCP_CLIENT: join(import.meta.dirname, "../seed/mcp/client.ts"),
    BERRY_MCP_SERVER: join(import.meta.dirname, "fixtures/mcp-secrets-server.mjs"),
  } })
  const processes = new ComputerTools(computer, 1024 * 1024, undefined, false)
  const windows = process.platform === "win32"
  const launches: Readonly<{ command: string; environment?: Readonly<Record<string, string>> }>[] = []
  const { secrets, redactor } = heldSecrets()
  await secrets.put("GITHUB_TOKEN", SECRET, ["mcp:secrets", "mcp:ro", "mcp:mcp"])
  await secrets.put("OTHER_TOKEN", "tok-elsewhere-00000000", ["https://api.example.com"])
  const mcp = new Mcp(
    { launch: (id, command, signal, environment) => { launches.push({ command, ...(environment === undefined ? {} : { environment }) }); return processes.launch(id, command, signal, environment) }, end: id => processes.end(id) },
    command => windows ? `& $env:BERRY_NODE $env:BERRY_MCP_CLIENT ${command}` : `"$BERRY_NODE" "$BERRY_MCP_CLIENT" ${command}`,
    () => [], () => performance.now(),
    { secrets, variable: name => windows ? `$env:${name}` : `"$${name}"` },
  )
  t.after(async () => { await mcp.shutdown(); await processes.shutdown(true); await rm(root, { recursive: true, force: true }) })
  const memory = volatileMemory()
  let serial = 0
  const invocation = (tool: Tool, args: Json): ToolInvocation => ({
    tool: toolDefinitionAddress(memory, tool.definition), argument: appendValue(memory, args),
    request: appendValue(memory, { serial: ++serial }), slot: 0,
  })
  const server = windows ? "$env:BERRY_NODE $env:BERRY_MCP_SERVER" : '"$BERRY_NODE" "$BERRY_MCP_SERVER"'
  const value = (address: Address | Promise<Address>) => Promise.resolve(address).then(held => decodeJson(memory.get(held)!.data()))
  return { root, mcp, memory, invocation, server, launches, value, redactor }
}

test("a secret an MCP server needs is named {secret:NAME}: the value rides the process's environment for this connection's use, the line and the record hold the handle", { timeout: 30_000 }, async t => {
  const { mcp, memory, invocation, server, launches, value, redactor } = await fixture(t)
  const receipt = await value(mcp.execute(memory, invocation(mcp, { action: "connect", name: "secrets", command: `${server} --token {secret:GITHUB_TOKEN}`, environment: { GH_TOKEN: "{secret:GITHUB_TOKEN}", AUTH: "Bearer {secret:GITHUB_TOKEN}", PLAIN: "visible" } })))
  assert.ok(isJsonObject(receipt) && receipt["connection"] === "connect:1" || isJsonObject(receipt), "connected")
  const launch = launches[0]!
  assert.doesNotMatch(launch.command, /tok-9f8e/, "the shell line never carries the value")
  assert.match(launch.command, process.platform === "win32" ? /\$env:GITHUB_TOKEN/ : /"\$GITHUB_TOKEN"/, "the line refers to the variable as the shell does")
  assert.deepEqual(launch.environment, { GITHUB_TOKEN: SECRET, GH_TOKEN: SECRET, AUTH: `Bearer ${SECRET}`, PLAIN: "visible" }, "the process's environment carries the values, by the names the line and the map used")
  const catalog = decodeJson(memory.get(Address.parse(String((receipt as Record<string, Json>)["catalog"]).slice(7)))!.data()) as Record<string, Json>
  assert.equal(catalog["command"], `${server} --token {secret:GITHUB_TOKEN}`, "the record keeps the handle")
  assert.deepEqual(catalog["environment"], { GH_TOKEN: "{secret:GITHUB_TOKEN}", AUTH: "Bearer {secret:GITHUB_TOKEN}", PLAIN: "visible" })
  assert.doesNotMatch(JSON.stringify(catalog), /tok-9f8e/)
  // The server saw the value: its argv and its environment, read back through the guard so the record holds the mark.
  const peek = guardTool(redactor, mcp.tools.find(tool => tool.definition.name === "peek")!)
  const reply = await value(peek.execute(memory, invocation(peek, { name: "GH_TOKEN" }))) as Record<string, Json>
  const shown = JSON.stringify(reply)
  assert.doesNotMatch(shown, /tok-9f8e/, "a tool's reply that echoes the value holds the mark, never the value")
  assert.match(shown, /\[secret:GITHUB_TOKEN\]/)
  assert.match(shown, /--token/, "the server did get its argument")
})

test("a key missing or not allowed for this connection is refused by name and use, and the retired spelling points to the one", { timeout: 30_000 }, async t => {
  const { mcp, memory, invocation, server, launches } = await fixture(t)
  await assert.rejects(mcp.execute(memory, invocation(mcp, { action: "connect", command: `${server} {secret:MISSING_TOKEN}` })), /\{secret:MISSING_TOKEN\} names no secret of this machine.*Settings → Keys/)
  await assert.rejects(mcp.execute(memory, invocation(mcp, { action: "connect", name: "other", command: server, environment: { X: "{secret:GITHUB_TOKEN}" } })), /may be used at mcp:mcp, mcp:ro, mcp:secrets, not mcp:other/)
  await assert.rejects(mcp.execute(memory, invocation(mcp, { action: "connect", command: server, environment: { X: "{secret:OTHER_TOKEN}" } })), /not mcp:mcp/)
  await assert.rejects(mcp.execute(memory, invocation(mcp, { action: "connect", command: `${server} {env:GITHUB_TOKEN}` })), /\{env:GITHUB_TOKEN\} is not a handle; a secret is named \{secret:GITHUB_TOKEN\}/)
  await assert.rejects(mcp.execute(memory, invocation(mcp, { action: "connect", command: server, environment: { "bad name": "x" } })), /names a variable as a shell does/)
  assert.equal(launches.length, 0, "no process starts for a line that cannot be resolved")
})

test("a read-only connection binds only the tools the server declares read-only, and says so in the record and the listing", { timeout: 30_000 }, async t => {
  const { mcp, memory, invocation, server, value } = await fixture(t)
  const receipt = await value(mcp.execute(memory, invocation(mcp, { action: "connect", name: "ro", command: server, readOnly: true }))) as Record<string, Json>
  assert.equal(receipt["readOnly"], true)
  assert.deepEqual(receipt["tools"], ["peek"])
  assert.deepEqual(receipt["unbound"], [{ name: "poke", reason: "the connection is read-only and the server does not declare this tool read-only (annotations.readOnlyHint)" }])
  assert.deepEqual(mcp.tools.map(tool => tool.definition.name), ["peek"], "nothing of an unbound tool is offered")
  const listed = (mcp.list() as Record<string, Json>[])[0]!
  assert.equal(listed["readOnly"], true)
  const catalog = decodeJson(memory.get(Address.parse(String(receipt["catalog"]).slice(7)))!.data()) as Record<string, Json>
  assert.equal(catalog["readOnly"], true)
  await assert.rejects(mcp.execute(memory, invocation(mcp, { action: "connect", command: server, readOnly: "yes" })), /readOnly is a boolean/)
})
