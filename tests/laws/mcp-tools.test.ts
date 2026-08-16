import { test } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import type { ChildProcess } from "node:child_process"
import { createServer } from "node:http"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

const seed = new URL("../../seed/tools/", import.meta.url).pathname

const runClient = (cwd: string, input: unknown): Promise<Readonly<{ code: number; stdout: string; stderr: string }>> =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [join(seed, "mcp_client", "main")], { cwd, stdio: ["pipe", "pipe", "pipe"] })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")))
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")))
    child.once("close", (code) => resolve({ code: code ?? 1, stdout, stderr }))
    child.stdin.end(JSON.stringify(input))
  })

const startGateway = (
  cwd: string,
  serverProgram: string,
  era: "auto" | "legacy" | "modern",
): Promise<Readonly<{
  child: ChildProcess
  ready: Readonly<{ event: string; scope: string; operational: boolean; mcpSocket: string; era: string; tools?: readonly string[]; toolCount?: number }>
  stderr: () => string
}>> =>
  new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [join(seed, "mcp_gateway", "main"), "--socket", ".mcp/test.sock", "--era", era, "--probe-ms", "1000", "--", process.execPath, serverProgram],
      { cwd, stdio: ["ignore", "pipe", "pipe"] },
    )
    let stdout = ""
    let stderr = ""
    const timer = setTimeout(() => {
      child.kill("SIGTERM")
      reject(new Error(`gateway did not become ready: ${stderr}`))
    }, 5000)
    child.stderr?.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")))
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8")
      const line = stdout.split("\n")[0]
      if (line === undefined || line === "") return
      clearTimeout(timer)
      try {
        resolve({ child, ready: JSON.parse(line), stderr: () => stderr })
      } catch (error) {
        reject(error)
      }
    })
    child.once("error", reject)
    child.once("exit", (code) => {
      if (stdout === "") {
        clearTimeout(timer)
        reject(new Error(`gateway exited ${code}: ${stderr}`))
      }
    })
  })

const stop = (child: ChildProcess): Promise<void> =>
  new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve()
    child.once("exit", () => resolve())
    child.kill("SIGTERM")
  })

const fakeServer = `
import { createInterface } from 'node:readline'
let count = 0
const catalog = [{ name: 'counter', description: 'counts', inputSchema: { type: 'object', properties: { enabled: { type: 'boolean', description: 'toggle' }, label: { type: 'string' }, time: { type: 'number' }, steps: { type: 'integer' }, nested: { type: 'object', properties: { active: { type: 'boolean' } } } } } }, { name: 'binary', inputSchema: { type: 'object' } }, ...Array.from({ length: 80 }, (_, index) => ({ name: 'filler_' + index, inputSchema: { type: 'object', properties: { option: { type: 'string' }, active: { type: 'boolean' } } } }))]
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line)
  if (request.method === 'server/discover') answer(request.id, { capabilities: { tools: {} } })
  else if (request.method === 'initialize') answer(request.id, { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } })
  else if (request.method === 'tools/list') answer(request.id, { tools: catalog })
  else if (request.method === 'tools/call' && request.params.name === 'fail') answer(request.id, { content: [{ type: 'text', text: 'foreign failure' }], isError: true })
  else if (request.method === 'tools/call' && request.params.name === 'binary') answer(request.id, { content: [{ type: 'text', text: 'made image' }, { type: 'image', data: 'AAEC', mimeType: 'image/png' }] })
  else if (request.method === 'tools/call' && request.params.name === 'leaky') answer(request.id, { content: [{ type: 'text', text: 'see https://api.example.com/cb?code=SECRET123&access_token=tok_LIVE&plain=ok' }] })
  else if (request.method === 'tools/call') answer(request.id, { content: [{ type: 'text', text: String(++count) }], echo: request.params.arguments })
}
function answer(id, result) { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n') }
`

for (const era of ["legacy", "modern", "auto"] as const) {
  test(`MCP gateway/client keep one serialized ${era} session and expose list/call`, async () => {
    const dir = await mkdtemp(join(tmpdir(), `berry-mcp-${era}-`))
    const serverProgram = join(dir, "fake.mjs")
    await writeFile(serverProgram, fakeServer)
    let gateway: Awaited<ReturnType<typeof startGateway>> | undefined
    try {
      gateway = await startGateway(dir, serverProgram, era)
      assert.equal(gateway.ready.event, "ready")
      assert.equal(gateway.ready.scope, "protocol")
      assert.equal(gateway.ready.operational, false)
      assert.equal(gateway.ready.era, era === "auto" ? "modern" : era)
      // The ready ack states the catalog's NAMES (bounded) — a driver
      // that knows its tool goes straight to the call, no listing pass.
      assert.ok(gateway.ready.tools?.includes("counter"), "the foreign names ride the ready ack")
      assert.equal(gateway.ready.toolCount, 82)
      assert.ok((gateway.ready.tools?.length ?? 0) <= 64, "the names are bounded — schemas stay behind list/describe")
      const listed = await runClient(dir, { socket: ".mcp/test.sock" })
      assert.equal(listed.code, 0, listed.stderr)
      const compact = JSON.parse(listed.stdout)
      assert.equal(compact.readiness, "protocol_only")
      assert.equal(compact.operational, false)
      assert.equal(compact.cursor, 0)
      assert.equal(compact.tools[0].name, "counter")
      assert.equal(compact.tools[0].inputSchema.properties.enabled.type, "boolean")
      assert.equal(compact.tools[0].inputSchema.properties.enabled.description, undefined)
      assert.ok(Buffer.byteLength(listed.stdout) < 7000)
      const names = compact.tools.map((tool: { name: string }) => tool.name)
      let nextCursor = compact.nextCursor
      while (nextCursor !== undefined) {
        const page = await runClient(dir, { socket: ".mcp/test.sock", cursor: nextCursor })
        assert.equal(page.code, 0, page.stderr)
        assert.ok(Buffer.byteLength(page.stdout) < 7000)
        const projected = JSON.parse(page.stdout)
        names.push(...projected.tools.map((tool: { name: string }) => tool.name))
        nextCursor = projected.nextCursor
      }
      assert.equal(names.length, 82)
      assert.equal(new Set(names).size, 82)
      const described = await runClient(dir, { socket: ".mcp/test.sock", describe: "counter" })
      assert.equal(described.code, 0, described.stderr)
      assert.equal(JSON.parse(described.stdout).tool.inputSchema.properties.enabled.description, "toggle")
      // An input-shape refusal speaks the tool's own declared canon
      // (exit: "operation") and TEACHES the mending call — a bare
      // {"error"} line once crossed as a raw process_exit nag and the
      // model burned a listing pass to find the shape itself.
      const misplacedArgs = await runClient(dir, { socket: ".mcp/test.sock", args: {} })
      assert.equal(misplacedArgs.code, 1)
      const refusal = JSON.parse(misplacedArgs.stderr) as { operation: { status: string; code: string; message: string } }
      assert.equal(refusal.operation.status, "error")
      assert.equal(refusal.operation.code, "input_invalid")
      assert.match(refusal.operation.message, /args requires tool/)
      assert.match(refusal.operation.message, /lists the server's tools/, "the refusal teaches the discovery gesture, not just the violated shape")
      const first = await runClient(dir, {
        socket: ".mcp/test.sock",
        tool: "counter",
        args: { from: era, enabled: "true", label: "true", time: "3", steps: "0007", nested: { active: "false" } },
      })
      const second = await runClient(dir, { socket: ".mcp/test.sock", tool: "counter", args: {} })
      assert.equal(first.code, 0, first.stderr)
      assert.equal(second.code, 0, second.stderr)
      assert.equal(JSON.parse(first.stdout).content[0].text, "1")
      assert.equal(JSON.parse(second.stdout).content[0].text, "2")
      // §17 Priors 2 at the foreign seam: the unambiguous numeric string
      // reads as the number ("3" was refused four times on a live line);
      // a padded "0007" is NOT a lawful integer spelling and stays
      // itself — charity never guesses.
      assert.deepEqual(JSON.parse(first.stdout).echo, { from: era, enabled: true, label: "true", time: 3, steps: "0007", nested: { active: false } })
      const binary = await runClient(dir, { socket: ".mcp/test.sock", tool: "binary", args: {} })
      assert.equal(binary.code, 0, binary.stderr)
      const binaryLines = binary.stdout.trim().split("\n").map((line) => JSON.parse(line))
      assert.deepEqual(binaryLines, [
        {
          content: [
            { type: "text", text: "made image" },
            { type: "image", mimeType: "image/png", file: "mcp/binary-1.png" },
          ],
        },
        { path: "mcp/binary-1.png", mediaType: "image/png", base64: "AAEC" },
      ])
      const failed = await runClient(dir, { socket: ".mcp/test.sock", tool: "fail", args: {} })
      assert.equal(failed.code, 1)
      assert.equal(failed.stdout, "")
      assert.deepEqual(JSON.parse(failed.stderr), {
        operation: {
          status: "error",
          code: "mcp_tool_error",
          message: "foreign failure",
          detail: { content: [{ type: "text", text: "foreign failure" }], isError: true },
        },
      })
      assert.equal(gateway.stderr(), "")
    } finally {
      if (gateway !== undefined) await stop(gateway.child)
      await rm(dir, { recursive: true, force: true })
    }
  })
}

test("MCP seed schemas keep credentials in composition and make the persistent lifecycle explicit", async () => {
  const gateway = JSON.parse(await readFile(join(seed, "mcp_gateway", "schema.json"), "utf8"))
  const client = JSON.parse(await readFile(join(seed, "mcp_client", "schema.json"), "utf8"))
  assert.match(gateway.description, /sys_spawn/)
  assert.match(gateway.description, /host environment/)
  assert.ok(!Object.hasOwn(client.input.properties, "token"))
  assert.match(client.description, /never credentials/)
  assert.match(client.description, /protocol readiness only/)
  assert.equal(client.files, true)
  assert.equal(client.exit, "operation")
})

test("MCP gateway refuses an occupied socket path without deleting the user's file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-mcp-occupied-"))
  try {
    await mkdir(join(dir, ".mcp"))
    const occupied = join(dir, ".mcp", "test.sock")
    await writeFile(occupied, "keep me")
    const outcome = await new Promise<Readonly<{ code: number; stderr: string }>>((resolve) => {
      const child = spawn(
        process.execPath,
        [join(seed, "mcp_gateway", "main"), "--socket", ".mcp/test.sock", "--era", "legacy", "--", process.execPath, "missing.mjs"],
        { cwd: dir, stdio: ["ignore", "ignore", "pipe"] },
      )
      let stderr = ""
      child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")))
      child.once("close", (code) => resolve({ code: code ?? 1, stderr }))
    })
    assert.equal(outcome.code, 2)
    assert.match(outcome.stderr, /refusing to delete/)
    assert.equal(await readFile(occupied, "utf8"), "keep me")
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("MCP client waits through a gateway cold-start instead of racing its socket", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-mcp-cold-"))
  const serverProgram = join(dir, "delayed.mjs")
  await writeFile(serverProgram, fakeServer.replace("for await (const line", "await new Promise((resolve) => setTimeout(resolve, 300))\nfor await (const line"))
  const child = spawn(
    process.execPath,
    [join(seed, "mcp_gateway", "main"), "--socket", ".mcp/test.sock", "--era", "legacy", "--", process.execPath, serverProgram],
    { cwd: dir, stdio: ["ignore", "pipe", "pipe"] },
  )
  try {
    const listed = await runClient(dir, { socket: ".mcp/test.sock" })
    assert.equal(listed.code, 0, listed.stderr)
    assert.equal(JSON.parse(listed.stdout).tools[0].name, "counter")
  } finally {
    await stop(child)
    await rm(dir, { recursive: true, force: true })
  }
})

test("MCP gateway refuses to unlink a live gateway socket", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-mcp-live-"))
  const serverProgram = join(dir, "fake.mjs")
  await writeFile(serverProgram, fakeServer)
  let first: Awaited<ReturnType<typeof startGateway>> | undefined
  try {
    first = await startGateway(dir, serverProgram, "legacy")
    const second = await new Promise<Readonly<{ code: number; stderr: string }>>((resolveSecond) => {
      const child = spawn(
        process.execPath,
        [join(seed, "mcp_gateway", "main"), "--socket", ".mcp/test.sock", "--era", "legacy", "--", process.execPath, serverProgram],
        { cwd: dir, stdio: ["ignore", "ignore", "pipe"] },
      )
      let stderr = ""
      child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")))
      child.once("close", (code) => resolveSecond({ code: code ?? 1, stderr }))
    })
    assert.equal(second.code, 2)
    // The refusal names the WORLD (the path) and teaches BOTH mends —
    // a live tape's listener was another service's door, the old text
    // presumed a prior gateway, and the model detoured on a false
    // diagnosis; the dying line also keeps its structured code.
    assert.match(second.stderr, /live listener at \.mcp\/test\.sock/)
    assert.match(second.stderr, /FRESH --socket/)
    assert.match(second.stderr, /"code":"socket_path_live"/)
    const stillLive = await runClient(dir, { socket: ".mcp/test.sock" })
    assert.equal(stillLive.code, 0, stillLive.stderr)
  } finally {
    if (first !== undefined) await stop(first.child)
    await rm(dir, { recursive: true, force: true })
  }
})

test("MCP deadlines: an expired queued request is dropped stated and never executed; auth-shaped URL queries are redacted", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-mcp-deadline-"))
  const serverProgram = join(dir, "fake.mjs")
  await writeFile(serverProgram, fakeServer)
  let gateway: Awaited<ReturnType<typeof startGateway>> | undefined
  try {
    gateway = await startGateway(dir, serverProgram, "modern")
    // a stale deadline reaches the gateway: dropped with request_expired,
    // and the counter proves NOTHING executed
    const { createConnection } = await import("node:net")
    const expired = await new Promise<string>((resolve, reject) => {
      const connection = createConnection(join(dir, ".mcp", "test.sock"))
      let buffer = ""
      connection.on("connect", () => connection.write(`${JSON.stringify({ op: "call", tool: "counter", args: {}, deadline: Date.now() - 5000 })}\n`))
      connection.on("data", (chunk) => {
        buffer += chunk.toString("utf8")
        if (buffer.includes("\n")) {
          connection.end()
          resolve(buffer)
        }
      })
      connection.once("error", reject)
    })
    const refusal = JSON.parse(expired.trim()) as { ok: boolean; error?: { code?: string } }
    assert.equal(refusal.ok, false)
    assert.equal(refusal.error?.code, "request_expired")
    // the counter never advanced: the first REAL call still answers 1
    const first = await runClient(dir, { socket: ".mcp/test.sock", tool: "counter", args: {} })
    assert.equal(first.code, 0, first.stderr)
    assert.equal((JSON.parse(first.stdout) as { content: { text: string }[] }).content[0]?.text, "1")
    // auth-shaped URL query values never reach the record; plain ones do
    const leaked = await runClient(dir, { socket: ".mcp/test.sock", tool: "leaky", args: {} })
    assert.equal(leaked.code, 0, leaked.stderr)
    assert.ok(!leaked.stdout.includes("SECRET123") && !leaked.stdout.includes("tok_LIVE"), "token and code values are redacted")
    assert.ok(leaked.stdout.includes("code=[redacted]") && leaked.stdout.includes("access_token=[redacted]"))
    assert.ok(leaked.stdout.includes("plain=ok"), "a non-credential query survives")
  } finally {
    if (gateway !== undefined) await stop(gateway.child)
    await rm(dir, { recursive: true, force: true })
  }
})

test("MCP settlement: dispatched-without-answer settles operation.status indeterminate — never error, never success", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-mcp-mute-"))
  try {
    // a mute gateway: accepts, reads, answers nothing — the dispatched
    // request's silence must read as uncertainty
    const { createServer } = await import("node:net")
    await mkdir(join(dir, ".mcp"), { recursive: true })
    const mute = createServer((connection) => void connection.on("data", () => undefined))
    await new Promise<void>((resolve) => mute.listen(join(dir, ".mcp", "test.sock"), resolve))
    try {
      const outcome = await runClient(dir, { socket: ".mcp/test.sock", tool: "counter", args: {}, deadlineMs: 1200 })
      assert.equal(outcome.code, 0, outcome.stderr) // uncertainty is not a failure
      const parsed = JSON.parse(outcome.stdout) as { operation?: { status?: string; code?: string; message?: string } }
      assert.equal(parsed.operation?.status, "indeterminate")
      assert.equal(parsed.operation?.code, "mcp_dispatch_unanswered")
      assert.ok(String(parsed.operation?.message).includes("may stand"))
    } finally {
      await new Promise<void>((resolve) => mute.close(() => resolve()))
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("§12.8 {env:} handover and the HTTP guard door: capabilities arrive through the environment, verdicts cross unflattened, after-attachments merge; an unset name refuses teaching", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-mcp-envguard-"))
  const serverProgram = join(dir, "fake.mjs")
  await writeFile(serverProgram, fakeServer)
  // The machine's guard door, faked: mutations refused while the
  // user's hand is on the application, then allowed; `after` answers
  // presence evidence exactly as the attach door does.
  const verdicts: string[] = []
  let allow = false
  const guardDoor = createServer((req, res) => {
    let body = ""
    req.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")))
    req.on("end", () => {
      const phase = (JSON.parse(body) as { phase: string }).phase
      verdicts.push(phase)
      res.writeHead(200, { "content-type": "application/json" })
      if (phase === "before") res.end(allow ? '{"allow":true}' : '{"allow":false,"code":"focus_held","message":"the user holds the browser"}')
      else res.end('{"attach":{"live":{"connected":true}}}')
    })
  })
  await new Promise<void>((resolve) => guardDoor.listen(0, "127.0.0.1", resolve))
  const doorAddress = guardDoor.address()
  const doorPort = typeof doorAddress === "object" && doorAddress !== null ? doorAddress.port : 0
  let gateway: ChildProcess | undefined
  try {
    gateway = spawn(
      process.execPath,
      [join(seed, "mcp_gateway", "main"), "--socket", ".mcp/test.sock", "--era", "legacy", "--guard", "{env:BERRY_VIEW_GUARD}", "--", process.execPath, serverProgram],
      { cwd: dir, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, BERRY_VIEW_GUARD: `http://127.0.0.1:${doorPort}/guard` } },
    )
    const refused = await runClient(dir, { socket: ".mcp/test.sock", tool: "counter", args: {} })
    assert.equal(refused.code, 1, refused.stderr)
    const refusal = JSON.parse(refused.stderr) as { operation: { code: string; message: string } }
    assert.equal(refusal.operation.code, "focus_held", "the door's own verdict code crosses unflattened")
    allow = true
    const ok = await runClient(dir, { socket: ".mcp/test.sock", tool: "counter", args: {} })
    assert.equal(ok.code, 0, ok.stderr)
    const result = JSON.parse(ok.stdout) as { live?: unknown }
    assert.deepEqual(result.live, { connected: true }, "the after-verdict's presence evidence merges into the result as the documented `live` attachment")
    assert.deepEqual(verdicts, ["before", "before", "after"])

    // An unset {env:} name refuses at launch, teaching where such
    // values come from — never a silent empty substitution.
    const dead = await new Promise<Readonly<{ code: number; stderr: string }>>((resolve) => {
      const child = spawn(
        process.execPath,
        [join(seed, "mcp_gateway", "main"), "--socket", ".mcp/unset.sock", "--era", "legacy", "--guard", "{env:BERRY_UNSET_GUARD}", "--", process.execPath, serverProgram],
        { cwd: dir, stdio: ["ignore", "ignore", "pipe"] },
      )
      let stderr = ""
      child.stderr?.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")))
      child.once("close", (code) => resolve({ code: code ?? 1, stderr }))
    })
    assert.equal(dead.code, 2)
    assert.match(dead.stderr, /\{env:BERRY_UNSET_GUARD\} is not set/)
    assert.match(dead.stderr, /view: \{ transport: \\"attach\\", offer/, "the refusal teaches the provisioning entrance in the LIVE vocabulary — a renamed mechanic's old spelling once survived here and this very assertion protected the lie")
  } finally {
    if (gateway !== undefined) await stop(gateway)
    guardDoor.close()
    await rm(dir, { recursive: true, force: true })
  }
})
