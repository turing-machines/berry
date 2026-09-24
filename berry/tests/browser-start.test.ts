import assert from "node:assert/strict"
import test, { mock } from "node:test"
import { spawn } from "node:child_process"
import { createServer } from "node:net"
import { createRequire } from "node:module"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { randomUUID } from "node:crypto"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { appendValue } from "../processor/invocation.ts"
import { BROWSER_FAILURE_MS, BROWSER_START_MS, Browsers, type BrowserOptions } from "../world/browser.ts"
import { ProcessBrowserHost } from "../adapters/browser/process-browser.ts"
import { Casts } from "../world/cast.ts"

// Stan staging trace 2026-09-23: four opens of the machine's own page waited a minute each on a navigation the host
// firewall dropped, said only "the host process ran and wrote nothing", and the task installed a browser of its own.

const clock = () => {
  let at = 0, token = 0
  const timers = new Map<() => void, number>()
  const options: BrowserOptions = { door: "http://localhost:8787", limit: 4, clock: () => at, token: () => `token-${++token}`, later: (callback, ms) => { timers.set(callback, at + ms); return () => { timers.delete(callback) } } }
  return { options, advance: (ms: number) => { at += ms; for (const [callback, deadline] of timers) if (deadline <= at) { timers.delete(callback); callback() } } }
}

test("a road whose start failed answers at once with its cause, names what still works for an own page, and is tried afresh after its bound", async () => {
  const time = clock()
  const hosted: string[] = []
  const stalled = "Chromium launched and attached its page, and 172.19.0.1:8799 did not answer its navigation within 55000 ms"
  const browsers = new Browsers({ ...time.options, open: session => { hosted.push(session.url); session.fail(session.url.includes("/workspace/") ? stalled : "web refused") } })
  const memory = volatileMemory()
  let slot = 0
  const open = (url: string): Promise<unknown> => {
    const argument = appendValue(memory, { action: "open", url, title: "Catalog" })
    return browsers.execute(memory, { request: argument, tool: argument, argument, slot: slot++ })
  }
  await assert.rejects(open("/workspace/madrid/index.html"), (error: Error) => {
    assert.match(error.message, /^Chromium launched and attached its page, and 172\.19\.0\.1:8799 did not answer its navigation within 55000 ms\. This machine's own page is out of the browser's reach: read the file itself to check it, and give the person the page by its named Markdown link/)
    assert.match(error.message, /do not install another browser or serve the folder\.$/)
    return true
  })
  assert.equal(hosted.length, 1)
  time.advance(30_000)
  await assert.rejects(open("/workspace/madrid/index.html"), /did not answer its navigation.*This road failed 30 s ago; opening it again before 5 minutes have passed answers the same\.$/s)
  assert.equal(hosted.length, 1, "the remembered cause answers without another start")
  await assert.rejects(open("file:///workspace/madrid/index.html"), /This machine's own page is out of the browser's reach.*This road failed 30 s ago/s, "the workspace's file URL is the own page's road, one admission for both spellings")
  assert.equal(hosted.length, 1)
  await assert.rejects(open("https://example.com"), /^Error: web refused\.$/)
  assert.equal(hosted.length, 2, "the web's road is not the own page's")
  time.advance(BROWSER_FAILURE_MS)
  await assert.rejects(open("/workspace/madrid/index.html"), /^Error: Chromium launched.*within 55000 ms\. This machine's own page/)
  assert.equal(hosted.length, 3, "past its bound the road is tried again")
  assert.match(browsers.definition.description, new RegExp(`within ${BROWSER_START_MS / 1000} seconds fails`), "the description spells the bound the code keeps")
})

const hostOf = (script: string) => {
  const options = { token: randomUUID, clock: () => performance.now(), later: (callback: () => void, ms: number) => { const timer = setTimeout(callback, ms); return () => clearTimeout(timer) }, limit: 2 }
  const casts = new Casts(options)
  const host = new ProcessBrowserHost([process.execPath, "-e", script], casts)
  const browsers = new Browsers({ ...options, door: "http://127.0.0.1", open: session => host.open(session) })
  return { host, browsers }
}
const settle = async (check: () => boolean): Promise<void> => {
  const until = Date.now() + 10_000
  while (!check()) {
    if (Date.now() > until) throw new Error("observation timed out")
    await new Promise(resolve => setImmediate(resolve))
  }
}

test("a host is given its start bound short of the machine's wall, and its own words about a stalled step reach the machine", { timeout: 20_000 }, async () => {
  // The scripted host answers the start it was sent: its bound, then a stall said in its own words.
  const { host, browsers } = hostOf(`process.stdin.once("data", chunk => {
    const start = JSON.parse(String(chunk).split("\\n")[0])
    const say = value => process.stdout.write(JSON.stringify(value) + "\\n")
    say({ kind: "milestone", value: "navigating to 172.19.0.1:8799" })
    say({ kind: "fault", message: "within " + start.within + " for " + start.url })
  }); process.stdin.on("end", () => process.exit(0))`)
  const session = browsers.open("stall", "https://example.com")
  await settle(() => !!session.snapshot().error)
  assert.equal(session.snapshot().error, `The browser did not start: within ${BROWSER_START_MS - 5000} for https://example.com/`)
  browsers.shutdown()
  await host.close()
})

test("the machine's wall names the last step its host reached", { timeout: 20_000 }, async t => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] })
  t.after(() => mock.timers.reset())
  const { host, browsers } = hostOf(`process.stdout.write(JSON.stringify({ kind: "milestone", value: "navigating to 172.19.0.1:8799" }) + "\\n")
    process.stderr.write("milestone written\\n"); process.stdin.resume(); process.stdin.on("end", () => process.exit(0))`)
  const session = browsers.open("wall", "https://example.com")
  // The step and the stderr line travel on separate pipes; wall time passes on the real clock meanwhile.
  const started = Date.now()
  await settle(() => Date.now() - started > 1500)
  mock.timers.tick(BROWSER_START_MS)
  assert.equal(session.snapshot().error, `Browser did not start within ${BROWSER_START_MS} ms: the host process ran, its last step "navigating to 172.19.0.1:8799", and wrote: milestone written`)
  browsers.shutdown()
  mock.timers.tick(5000)
  await host.close()
})

const { chromium } = createRequire(import.meta.url)("playwright")
const executable = process.env.BERRY_TEST_CHROMIUM ?? chromium.executablePath()

test("Chromium's host says each step of its start and names the address a stalled navigation waits on", { skip: !existsSync(executable), timeout: 40_000 }, async t => {
  // A door that takes the connection and never answers: the navigation waits as it did on a dropped SYN.
  const door = createServer(() => {})
  await new Promise<void>(resolve => door.listen(0, "127.0.0.1", resolve))
  const port = (door.address() as { port: number }).port
  const profile = mkdtempSync(join(tmpdir(), "berry-browser-start-"))
  t.after(async () => { door.close(); rmSync(profile, { recursive: true, force: true }) })
  const child = spawn(process.execPath, [join(import.meta.dirname, "../adapters/browser/chromium-host.ts"), executable, "--no-sandbox", "--profile-root", profile], { stdio: ["pipe", "pipe", "pipe"] })
  const said: { kind: string; value?: string; message?: string }[] = []
  let pending = ""
  child.stdout.setEncoding("utf8")
  child.stdout.on("data", (chunk: string) => {
    pending += chunk
    let at: number
    while ((at = pending.indexOf("\n")) >= 0) { said.push(JSON.parse(pending.slice(0, at))); pending = pending.slice(at + 1) }
  })
  const exited = new Promise(resolve => child.once("exit", resolve))
  child.stdin.write(JSON.stringify({ kind: "start", url: `http://127.0.0.1:${port}/workspace/site/index.html`, within: 8000 }) + "\n")
  await exited
  assert.deepEqual(said.filter(line => line.kind === "milestone").map(line => line.value), ["Chromium launched", "page attached", `navigating to 127.0.0.1:${port}`])
  assert.deepEqual(said.filter(line => line.kind === "fault").map(line => line.message), [`Chromium launched and attached its page, and 127.0.0.1:${port} did not answer its navigation within 8000 ms`])
  assert.equal(said.some(line => line.kind === "ready"), false)
})

test("Chromium's host refuses a start without its bound", { skip: !existsSync(executable), timeout: 20_000 }, async t => {
  const profile = mkdtempSync(join(tmpdir(), "berry-browser-start-"))
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const child = spawn(process.execPath, [join(import.meta.dirname, "../adapters/browser/chromium-host.ts"), executable, "--no-sandbox", "--profile-root", profile], { stdio: ["pipe", "pipe", "pipe"] })
  let out = ""
  child.stdout.on("data", chunk => { out += String(chunk) })
  const exited = new Promise(resolve => child.once("exit", resolve))
  child.stdin.write(JSON.stringify({ kind: "start", url: "http://127.0.0.1:9/" }) + "\n")
  await exited
  assert.match(out, /"kind":"fault","message":"Browser start needs its bound in milliseconds"/)
})
