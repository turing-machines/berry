import assert from "node:assert/strict"
import test from "node:test"
import { createServer } from "node:http"
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { MachineClient } from "../scripts/client.ts"
import { exportTrace } from "../scripts/trace.ts"
import { parseJson } from "../utils/parse-json.cjs"

test("trace export uses authenticated read doors and retains raw continuation blocks without touching the machine", async t => {
  const root = mkdtempSync(join(tmpdir(), "berry-trace-"))
  const head = "a".repeat(64), continuation = "b".repeat(64), payload = "c".repeat(64)
  const reads: string[] = []
  let moving = false
  const server = createServer((request, response) => {
    if (request.headers.cookie !== "session=fixture") { response.writeHead(401).end(); return }
    assert.equal(request.method, "GET")
    reads.push(request.url!)
    const value = request.url === "/trace" ? { head, busy: false, events: [{ event: { continuation: { address: continuation } } }] }
      : request.url === "/compile" ? { messages: [] }
      : request.url === "/browsers" ? [{ connected: false, error: "navigation failed" }]
      : request.url === "/state" ? { head: moving ? continuation : head, busy: moving }
      : { address: request.url?.split("=")[1], data: request.url?.endsWith(payload) ? "d".repeat(64) : Buffer.from("original provider bytes").toString("hex"), edges: request.url?.endsWith(continuation) ? [payload] : [] }
    response.setHeader("content-type", "application/json")
    response.end(JSON.stringify(value))
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  t.after(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); rmSync(root, { recursive: true, force: true }) })
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  await assert.rejects(new MachineClient(base).trace(), /HTTP 401/)
  const client = new MachineClient(base, { cookie: "session=fixture" })
  const directory = join(root, "snapshot")
  assert.deepEqual(await exportTrace(client, directory), { events: 1, blocks: 3, stable: true, truncated: false })
  const saved = parseJson(readFileSync(join(directory, `blocks/${continuation}.json`), "utf8")) as { data: string }
  assert.equal(Buffer.from(saved.data, "hex").toString(), "original provider bytes")
  if (process.platform !== "win32") {
    assert.equal(statSync(directory).mode & 0o777, 0o700)
    assert.equal(statSync(join(directory, "trace.json")).mode & 0o777, 0o600)
  }
  assert.ok(reads.includes(`/memory?address=${continuation}`))
  assert.ok(reads.includes(`/memory?address=${payload}`), "follow the envelope's actual graph edges")
  assert.ok(!reads.includes(`/memory?address=${"d".repeat(64)}`), "payload bytes are not addresses")
  await assert.rejects(exportTrace(client, directory), /EEXIST/)
  moving = true
  assert.equal((await exportTrace(client, join(root, "moving"))).stable, false)
})
