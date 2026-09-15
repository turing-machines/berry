import assert from "node:assert/strict"
import test from "node:test"
import { McpConnection } from "../world/mcp.ts"
import type { Observation } from "../world/receipt.ts"
import { Mcp } from "../world/mcp.ts"
import { ComputerTools } from "../world/computer-tools.ts"
import { HostComputer } from "../adapters/computer/host-computer.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { appendValue, type Tool, type ToolInvocation } from "../processor/invocation.ts"
import { toolDefinitionAddress } from "../processor/context-descriptor.ts"
import { decodeJson, jsonObject, type Json } from "../utils/json.ts"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

const output = (text: string): Observation => ({ state: "running", events: [{ kind: "stdout", bytes: new TextEncoder().encode(text) }], truncated: false, delivered: { stdout: text.length, stderr: 0 } })

test("MCP aggregates process atoms and waits through partial and unrelated output without resending", async () => {
  const written: unknown[] = []
  const replies = [output('{"ready":true}\n{"id":999,"ok":true}\n{"id":'), output('"request:0","ok":true,"result":"answer"}\n')]
  let stops = 0
  const connection = new McpConnection({ write: async bytes => { written.push(JSON.parse(new TextDecoder().decode(bytes))); return bytes.length }, observe: async () => replies.shift()!, stop: async () => { stops++; return output("") } }, () => 0)
  assert.deepEqual(await connection.request("request:0", { tool: "echo", args: { text: "value" } }, 1000), { id: "request:0", ok: true, result: "answer" })
  assert.equal(written.length, 1)
  assert.equal(stops, 0)
  await connection.close()
  assert.equal(stops, 1)
})

test("MCP uncertainty stops the same attachment and never replays a mutation", async () => {
  let writes = 0, stops = 0
  const connection = new McpConnection({ write: async bytes => { writes++; return bytes.length }, observe: async () => { throw new Error("lost response") }, stop: async () => { stops++; return output("") } }, () => 0)
  const result = await connection.request("request:0", { tool: "mutate", args: {} }, 1000)
  assert.equal((result as { indeterminate: boolean }).indeterminate, true)
  assert.equal(writes, 1)
  assert.equal(stops, 1)
  await assert.rejects(connection.request("request:1", { tool: "mutate" }, 1000), /closed/)
})

test("the MCP tool borrows the spawned attachment, excludes competing stdio and records each effect once", async t => {
  const root = await mkdtemp(join(tmpdir(), "berry-mcp-aggregation-"))
  const computer = new HostComputer({ root, isolated: process.platform === "linux", environment: {
    PATH: process.env.PATH, HOME: root, SystemRoot: process.env.SystemRoot,
    BERRY_NODE: process.execPath,
    BERRY_MCP_CLIENT: join(import.meta.dirname, "../seed/mcp/client.ts"),
    BERRY_MCP_SERVER: join(import.meta.dirname, "fixtures/mcp-server.mjs"),
  } })
  const processes = new ComputerTools(computer, 1024 * 1024, undefined, false)
  t.after(async () => { await processes.shutdown(true); await rm(root, { recursive: true, force: true }) })
  const mcp = new Mcp(processes, () => performance.now())
  const memory = volatileMemory()
  let serial = 0
  const invocation = (tool: Tool, args: Json): ToolInvocation => ({
    tool: toolDefinitionAddress(memory, tool.definition), argument: appendValue(memory, args),
    request: appendValue(memory, { serial: ++serial }), slot: 0,
  })
  const spawn = processes.tools.find(tool => tool.definition.name === "spawn")!
  const command = process.platform === "win32" ? '& $env:BERRY_NODE $env:BERRY_MCP_CLIENT $env:BERRY_NODE $env:BERRY_MCP_SERVER' : '"$BERRY_NODE" "$BERRY_MCP_CLIENT" "$BERRY_NODE" "$BERRY_MCP_SERVER"'
  const started = await spawn.execute(memory, invocation(spawn, { command, waitMs: 1000 }))
  const processId = jsonObject(decodeJson(memory.get(started)!.data()), "spawn").process as string
  const request = invocation(mcp, { process: processId, tool: "echo", args: { value: "unchanged 中文" } })
  const first = mcp.execute(memory, request)
  const second = mcp.execute(memory, request)
  assert.equal(first, second, "same graph request shares its effect")
  const address = await first
  const result = jsonObject(decodeJson(memory.get(address)!.data()), "MCP reply")
  assert.equal(result.ok, true)
  assert.deepEqual(JSON.parse((await readFile(join(root, "calls.jsonl"), "utf8")).trim()), { name: "echo", args: { value: "unchanged 中文" } })
  assert.equal(processes.running, 1, "the base owns and counts the process")
  await processes.withProcess(processId, async () => {
    await assert.rejects(processes.withProcess(processId, async () => {}), /process is in use/)
    const stdin = processes.tools.find(tool => tool.definition.name === "stdin")!
    await assert.rejects(stdin.execute(memory, invocation(stdin, { process: processId, text: "must not be written" })), /process is in use/)
  })
  const stop = processes.tools.find(tool => tool.definition.name === "stop")!
  await stop.execute(memory, invocation(stop, { process: processId }))
  assert.equal(processes.running, 0, "ordinary stop closes the same process")
})
