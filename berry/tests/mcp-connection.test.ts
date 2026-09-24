import assert from "node:assert/strict"
import test from "node:test"
import { McpConnection, Mcp } from "../world/mcp.ts"
import type { Observation } from "../world/receipt.ts"
import { ComputerTools } from "../world/computer-tools.ts"
import { HostComputer } from "../adapters/computer/host-computer.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { appendValue, ToolSet, type Tool, type ToolInvocation } from "../processor/invocation.ts"
import { contextDescriptorData, toolDefinitionAddress } from "../processor/context-descriptor.ts"
import { Processor } from "../processor/processor.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { decodeJson, jsonObject, type Json } from "../utils/json.ts"
import { Address } from "../memory/address.ts"
import { edgeSet } from "../memory/block.ts"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

const output = (text: string): Observation => ({ state: "running", events: [{ kind: "stdout", bytes: new TextEncoder().encode(text) }], truncated: false, delivered: { stdout: text.length, stderr: 0 } })

test("MCP aggregates process atoms and waits through partial and unrelated output without resending", async () => {
  const written: unknown[] = []
  const replies = [output('{"ready":true}\n{"id":999,"ok":true}\n{"id":'), output('"request:0","ok":true,"result":"answer"}\n')]
  let stops = 0
  const connection = new McpConnection({ write: async bytes => { written.push(JSON.parse(new TextDecoder().decode(bytes))); return bytes.length }, observe: async () => replies.shift()!, stop: async () => { stops++; return output("") } }, () => performance.now())
  assert.deepEqual(await connection.request("request:0", { tool: "echo", args: { text: "value" } }, 1000), { id: "request:0", ok: true, result: "answer" })
  assert.equal(written.length, 1)
  assert.equal(stops, 0)
  await connection.close()
  assert.equal(stops, 1)
})

test("MCP uncertainty stops the same attachment and never replays a mutation", async () => {
  let writes = 0, stops = 0
  const connection = new McpConnection({ write: async bytes => { writes++; return bytes.length }, observe: async () => { throw new Error("lost response") }, stop: async () => { stops++; return output("") } }, () => performance.now())
  const result = await connection.request("request:0", { tool: "mutate", args: {} }, 1000)
  assert.equal((result as { indeterminate: boolean }).indeterminate, true)
  assert.equal(writes, 1)
  assert.equal(stops, 1)
  await assert.rejects(connection.request("request:1", { tool: "mutate" }, 1000), /closed/)
})

const fixture = async (t: { after(fn: () => Promise<void>): void }, reserved: readonly string[] = []) => {
  const root = await mkdtemp(join(tmpdir(), "berry-mcp-connections-"))
  const computer = new HostComputer({ root, isolated: process.platform === "linux", environment: {
    PATH: process.env.PATH, HOME: root, SystemRoot: process.env.SystemRoot,
    BERRY_NODE: process.execPath,
    BERRY_MCP_CLIENT: join(import.meta.dirname, "../seed/mcp/client.ts"),
    BERRY_MCP_SERVER: join(import.meta.dirname, "fixtures/mcp-server.mjs"),
  } })
  const processes = new ComputerTools(computer, 1024 * 1024, undefined, false)
  const windows = process.platform === "win32"
  const mcp = new Mcp(processes, command => windows ? `& $env:BERRY_NODE $env:BERRY_MCP_CLIENT ${command}` : `"$BERRY_NODE" "$BERRY_MCP_CLIENT" ${command}`, () => reserved, () => performance.now())
  t.after(async () => { await mcp.shutdown(); await processes.shutdown(true); await rm(root, { recursive: true, force: true }) })
  const memory = volatileMemory()
  let serial = 0
  const invocation = (tool: Tool, args: Json): ToolInvocation => ({
    tool: toolDefinitionAddress(memory, tool.definition), argument: appendValue(memory, args),
    request: appendValue(memory, { serial: ++serial }), slot: 0,
  })
  const server = windows ? "$env:BERRY_NODE $env:BERRY_MCP_SERVER" : '"$BERRY_NODE" "$BERRY_MCP_SERVER"'
  return { root, processes, mcp, memory, invocation, server }
}

test("a connection is the machine's: its catalog stands as a Block, its tools as bindings while it stands, and disconnect ends both", async t => {
  const { root, processes, mcp, memory, invocation, server } = await fixture(t, ["large"])
  const receipt = jsonObject(await mcp.connect(memory, "connect:0", server, "fixture"), "connect receipt")
  assert.equal(receipt.connection, "connect:0")
  assert.equal(receipt.process, "connect:0", "the connection's process is the machine's, under the connection's id")
  assert.deepEqual(receipt.tools, ["echo", "error", "image", "slow", "die", "browser_click", "browser_snapshot", "browser_navigate", "browser_evaluate", "browser_type", "browser_fill_form", "browser_close", "browser_read_pages"], "every declared tool is bound by its own name")
  assert.deepEqual(receipt.unbound, [{ name: "large", reason: "the name is taken by a tool of this machine or of a standing connection" }])
  assert.match(String(receipt.catalog), /^sha256:[0-9a-f]{64}$/)
  const catalog = jsonObject(decodeJson(memory.get(Address.parse(String(receipt.catalog).slice(7)))!.data()), "catalog")
  assert.equal(catalog.name, "fixture")
  assert.equal((catalog.tools as Json[]).length, 14, "the catalog records every tool as declared, bound or not")
  assert.equal(processes.running, 1, "the base owns and counts the process")

  const tools = new ToolSet(memory, [mcp], () => mcp.tools)
  const echo = tools.named("echo")
  assert.ok(echo, "a connected tool is named like any other")
  assert.equal(echo.connection, "connect:0")
  assert.equal(tools.named("mcp")?.connects, true)
  const request = invocation({ definition: echo.definition, execute: echo.execute }, { value: "unchanged 中文" })
  const first = echo.execute(memory, request)
  const second = echo.execute(memory, request)
  assert.equal(first, second, "same graph request shares its effect")
  const reply = jsonObject(decodeJson(memory.get(await first)!.data()), "reply")
  assert.equal(reply.ok, true)
  assert.deepEqual(JSON.parse((await readFile(join(root, "calls.jsonl"), "utf8")).trim()), { name: "echo", args: { value: "unchanged 中文" } })

  // A picture the server answered with stands as a Block the receipt names, and its bytes never ride the receipt's words.
  const image = tools.named("image")!
  const pictured = jsonObject(decodeJson(memory.get(await image.execute(memory, invocation({ definition: image.definition, execute: image.execute }, {})))!.data()), "image reply")
  const carried = jsonObject((pictured.media as Json[])[0]!, "carried picture")
  assert.equal(carried.data, undefined)
  assert.deepEqual(memory.get(Address.parse(String(carried.image).slice(7)))!.data(), new Uint8Array([1, 2, 3]))

  assert.deepEqual(jsonObject((mcp.list() as Json[])[0]!, "listing").standing, true)
  const ended = jsonObject(await mcp.disconnect("connect:0"), "disconnect receipt")
  assert.deepEqual(ended.tools, ["echo", "error", "image", "slow", "die", "browser_click", "browser_snapshot", "browser_navigate", "browser_evaluate", "browser_type", "browser_fill_form", "browser_close", "browser_read_pages"])
  assert.equal(processes.running, 0, "disconnect ends the process through the base")
  assert.equal(tools.named("echo"), undefined, "nothing of a closed connection is offered")
  await assert.rejects(echo.execute(memory, invocation({ definition: echo.definition, execute: echo.execute }, {})), /no longer stands/)
  await assert.rejects(mcp.disconnect("connect:0"), /does not stand/)
})

test("a connection whose process ends brings no tools, and the mcp tool itself connects, lists and disconnects", async t => {
  const { mcp, memory, invocation, server, processes } = await fixture(t)
  const connected = await mcp.execute(memory, invocation(mcp, { action: "connect", command: server, name: "fixture" }))
  const receipt = jsonObject(decodeJson(memory.get(connected)!.data()), "connect")
  const id = String(receipt.connection)
  assert.ok(mcp.tools.some(tool => tool.definition.name === "die"))
  const die = mcp.tools.find(tool => tool.definition.name === "die")!
  const killed = jsonObject(decodeJson(memory.get(await die.execute(memory, invocation(die, {})))!.data()), "die reply")
  assert.equal(killed.indeterminate, true, "a server that dies mid-request leaves an indeterminate reply")
  assert.deepEqual(mcp.tools, [], "a connection whose process ended brings no tools")
  const listed = decodeJson(memory.get(await mcp.execute(memory, invocation(mcp, { action: "list" })))!.data()) as Json[]
  assert.equal(listed.length, 0, "an ended connection leaves the list with its reply")
  await assert.rejects(mcp.execute(memory, invocation(mcp, { action: "disconnect", connection: id })), /does not stand/)
  assert.equal(processes.running, 0)
})

test("a connection's first call is the machine's, made before its tools stand; one that fails leaves no connection and no process", async t => {
  const { root, mcp, memory, server, processes } = await fixture(t)
  const receipt = jsonObject(await mcp.connect(memory, "connect:4", server, "fixture", undefined, undefined, { first: { tool: "echo", args: { attach: "page" } } }), "connect receipt")
  assert.equal(receipt.connection, "connect:4")
  assert.deepEqual(JSON.parse((await readFile(join(root, "calls.jsonl"), "utf8")).trim()), { name: "echo", args: { attach: "page" } }, "the server heard it with the connection, before any tool of the model's")
  await mcp.disconnect("connect:4")
  await assert.rejects(mcp.connect(memory, "connect:5", server, "fixture", undefined, undefined, { first: { tool: "error", args: { reason: "no page" } } }), /did not stand: error answered .*Foreign refusal/)
  assert.deepEqual(mcp.list(), [], "a server whose first call failed is no connection")
  assert.equal(processes.running, 0, "and leaves no process behind")
})

test("a frame offers a connection's tools where it offers the connecting tool, and never elsewhere", async t => {
  const { mcp, memory, server } = await fixture(t)
  await mcp.connect(memory, "connect:1", server, "fixture")
  const processor = new Processor(memory, { resultBytes: 10_000, tools: [mcp], connected: () => mcp.tools })
  const gate = toolDefinitionAddress(memory, mcp.definition)
  const text = memory.append(new TextEncoder().encode("instructions"), [])
  // The block's edges are a sorted set: the system's index is found, never assumed.
  const edges = edgeSet([text, gate])
  const connecting = memory.append(contextDescriptorData({ name: "connecting", description: "a frame that may connect", parameters: { type: "object" } }, edges.findIndex(edge => edge.equals(text))), edges)
  const plain = memory.append(contextDescriptorData({ name: "plain", description: "a frame without connections", parameters: { type: "object" } }, 0), [text])
  const offered = (descriptor: ReturnType<typeof memory.append>) => processor.compile(processor.origin(descriptor, appendValue(memory, {}))).tools.map(tool => tool.name)
  const withConnections = offered(connecting)
  assert.ok(withConnections.includes("mcp") && withConnections.includes("echo") && withConnections.includes("die"), `connected tools ride the connecting frame: ${withConnections.join(", ")}`)
  const without = offered(plain)
  assert.ok(!without.includes("mcp") && !without.includes("echo"), `a frame without the connecting tool sees no connection: ${without.join(", ")}`)
  await mcp.disconnect("connect:1")
  assert.ok(!offered(connecting).includes("echo"), "after disconnect the connecting frame offers the connecting tool alone")
})

test("two calls of one generation on one connection are answered in turn, never refused", async t => {
  const { mcp, memory, server, invocation } = await fixture(t)
  await mcp.connect(memory, "connect:3", server, "fixture")
  const echo = mcp.tools.find(tool => tool.definition.name === "echo")!
  const [first, second] = await Promise.all([echo.execute(memory, invocation(echo, { value: 1 })), echo.execute(memory, invocation(echo, { value: 2 }))])
  const read = (address: Address) => jsonObject(decodeJson(memory.get(address)!.data()), "reply")
  assert.equal(read(first)["ok"], true)
  assert.equal(read(second)["ok"], true, "the second call waited for the first instead of failing on an outstanding request")
})

test("a result that lands after its connection ended is named from the record, and the window compiles", async t => {
  const { mcp, memory, server } = await fixture(t)
  await mcp.connect(memory, "connect:2", server, "fixture")
  const processor = new Processor(memory, { resultBytes: 10_000, tools: [mcp], connected: () => mcp.tools })
  const gate = toolDefinitionAddress(memory, mcp.definition)
  const text = memory.append(new TextEncoder().encode("instructions"), [])
  const edges = edgeSet([text, gate])
  const connecting = memory.append(contextDescriptorData({ name: "connecting", description: "a frame that may connect", parameters: { type: "object" } }, edges.findIndex(edge => edge.equals(text))), edges)
  const origin = processor.origin(connecting, appendValue(memory, {}))
  const requested = processor.step(processor.state(origin), ScriptedModel.call("die", {}))
  const pending = processor.state(requested).tools[0]!
  // The server dies under the call: the reply is indeterminate and the connection is gone before the result lands.
  const value = await pending.execute(memory, pending)
  assert.equal(mcp.tools.length, 0, "the connection ended with its process")
  const landed = processor.result(requested, pending.request, pending.slot, value)
  const context = processor.compile(landed)
  const receipt = context.messages.find(message => message.role === "tool")
  assert.ok(receipt, "the result stands in the window")
  const asked = context.messages.find(message => message.role === "assistant")
  assert.equal(asked?.calls?.[0]?.tool, "die", "the call is named from the definition the record holds, not from the connection")
  assert.match(JSON.stringify(receipt), /indeterminate/, "the reply says the dispatch was not answered")
  assert.ok(!context.tools.some(tool => tool.name === "die"), "the gone connection's tools are offered no more")
})
