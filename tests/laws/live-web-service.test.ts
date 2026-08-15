import { test } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import type { ChildProcess } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleepMs } from "node:timers/promises"
import { createServer } from "node:net"

/**
 * live_web_service (§12.8): the embed transport's readiness-gated
 * wrapper — the ONE lawful road for putting a FOREIGN self-hosted web
 * application beside the conversation. The wrapper launches the
 * child, WAITS for a real loopback HTTP answer (any status — a 302 to
 * /login proves a listening server), then declares the embed view;
 * the trajectory this kills reached an iframe crutch, a cast
 * misassembly and an attach dead end because no such road existed,
 * and its wrapped services were held only by ambient pkill patterns.
 */

const seed = new URL("../../seed/tools/live_web_service/", import.meta.url).pathname

const freePort = async (): Promise<number> => {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  const port = typeof address === "object" && address !== null ? address.port : 0
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}

// A slow-booting web "service": listens only after 400ms, answers 302
// — the readiness gate must wait through the boot and accept the
// redirect as a real answer (a login wall is a listening server).
const SLOW_SERVER = (port: number): string => `
setTimeout(() => {
  require('node:http').createServer((req, res) => {
    res.writeHead(302, { location: '/login' })
    res.end()
  }).listen(${port}, '127.0.0.1', () => console.log('listening'))
}, 400)
process.on('SIGTERM', () => process.exit(0))
setInterval(() => {}, 1000)
`

type Run = Readonly<{ child: ChildProcess; lines: () => readonly string[]; stderrText: () => string }>

const start = (dir: string, args: readonly string[]): Run => {
  const child = spawn(process.execPath, [join(seed, "main"), ...args], { cwd: dir, stdio: ["ignore", "pipe", "pipe"] })
  let stdout = ""
  let stderr = ""
  child.stdout?.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")))
  child.stderr?.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")))
  return { child, lines: () => stdout.split("\n").filter((line) => line !== ""), stderrText: () => stderr }
}

const until = async (condition: () => boolean, ms = 10_000): Promise<void> => {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (condition()) return
    await sleepMs(25)
  }
  assert.fail("condition never held")
}

test("the declaration FOLLOWS readiness: no view line before the server answers, the view line after — any HTTP status is an answer; SIGTERM ends wrapper and child together", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-lws-"))
  const port = await freePort()
  const run = start(dir, ["--title", "Editor", "--url", `http://127.0.0.1:${port}/`, "--", process.execPath, "-e", SLOW_SERVER(port)])
  try {
    await sleepMs(150)
    assert.ok(!run.lines().some((line) => line.includes('"view"')), "no declaration before the first HTTP answer — the glass must never frame a dead address")
    await until(() => run.lines().some((line) => line.includes('"view"')))
    const declaration = JSON.parse(run.lines().find((line) => line.trim().startsWith('{"view"')) as string) as { view: { url: string; title: string; raise?: boolean } }
    assert.equal(declaration.view.url, `http://127.0.0.1:${port}/`)
    assert.equal(declaration.view.title, "Editor")
    assert.equal(declaration.view.raise, true)
    assert.ok(run.lines().some((line) => line.includes("listening")), "the child's own stdout flows through as evidence")
    // One stop gesture ends the pair — no ambient pkill patterns.
    const gone = new Promise<number | null>((resolve) => run.child.once("exit", (code) => resolve(code)))
    run.child.kill("SIGTERM")
    assert.equal(await gone, 0)
  } finally {
    run.child.kill("SIGKILL")
    await rm(dir, { recursive: true, force: true })
  }
})

test("no answer within the deadline: the view is never declared, the fault teaches, the child is ended — a dead URL has no representation", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-lws-dead-"))
  const port = await freePort()
  const run = start(dir, ["--title", "Dead", "--url", `http://127.0.0.1:${port}/`, "--ready-timeout-ms", "500", "--", process.execPath, "-e", "setInterval(() => {}, 1000); process.on('SIGTERM', () => process.exit(0))"])
  try {
    const gone = new Promise<void>((resolve) => run.child.once("exit", () => resolve()))
    await gone
    assert.ok(!run.lines().some((line) => line.includes('"view"')), "no declaration ever left")
    assert.match(run.stderrText(), /no HTTP answer at/, "the fault names the silence")
    assert.match(run.stderrText(), /never declared/, "and states the consequence")
  } finally {
    run.child.kill("SIGKILL")
    await rm(dir, { recursive: true, force: true })
  }
})

test("the URL law holds at the wrapper too: a remote address refuses at once — a live view is a local capability", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-lws-remote-"))
  const run = start(dir, ["--title", "X", "--url", "http://example.com/", "--", "true"])
  try {
    const code = await new Promise<number | null>((resolve) => run.child.once("exit", (held) => resolve(held)))
    assert.equal(code, 2)
    assert.match(run.stderrText(), /loopback/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
