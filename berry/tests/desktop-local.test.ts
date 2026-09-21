import assert from "node:assert/strict"
import test from "node:test"
import { createRequire } from "node:module"
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"

const { LocalDesktop } = createRequire(import.meta.url)("../clients/desktop/local-desktop.cjs")

test("Desktop signs in inside its own app and pairs a local runtime after human admission", async t => {
  const directory = mkdtempSync(join(tmpdir(), "berry-local-account-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const origin = "https://accounts.example"
  const id = "12345678-1234-1234-1234-123456789abc"
  const credential = `berry_i_${id}.${"x".repeat(43)}`
  const runtime = { model: "fixture", catalog: JSON.stringify({ providers: { cloud: { protocol: "openrouter", auth_env: "BERRY_CLOUD_TOKEN", base_url: origin + "/api/inference" } },
    models: { fixture: { provider: "cloud", wire: "fixture/model", context: 32768, max_output: 128 } } }) }
  const frame = { url: "about:blank" }
  const contents = { mainFrame: frame }
  const window = { webContents: contents, isDestroyed: () => false, loadURL: async (url: string) => { frame.url = url } }
  const starts: { directory: string; credentials: Record<string, string>; catalog: string }[] = []
  let stops = 0, issues = 0, requests = 0
  let healthy = true, exportReady = false, ended = false
  const doors = new Set<ReadableStreamDefaultController<Uint8Array>>()
  const updates: string[] = []
  const options = { window, directory, resources: directory, environment: {}, accountOrigin: origin,
    storage: { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => "fixture", encryptString: (value: string) => Buffer.from(value), decryptString: (value: Buffer) => value.toString() },
    open: () => { throw new Error("email admission requires no external browser") },
    runtimeFactory: () => ({ origin: "http://127.0.0.1:45678", healthy: async () => healthy, start: async (value: typeof starts[number]) => { starts.push(value); healthy = true }, stop: async () => { stops++; healthy = false },
      update: async (action: string) => { updates.push(action); return { ready: action === "cancel" || exportReady, reason: "Finish active work before exporting." } } }),
    fetch: async (url: string, init: RequestInit) => {
      requests++
      assert.equal(new URL(url).origin, origin)
      const path = new URL(url).pathname
      if (path === "/api/auth/get-session") return Response.json({ user: { id: "owner" } })
      if (path === "/api/auth/one-time-token/generate") return Response.json({ token: "one-use" })
      if (path === "/api/auth/one-time-token/verify") return Response.json({ user: { id: "owner", email: "fixture@example.com" } }, { headers: { "set-auth-token": "human-session" } })
      if (path === "/api/account/trial") return Response.json({})
      const installation = { id, expiresAt: new Date(Date.now() + 86400000).toISOString() }
      if (path === "/api/installations") { issues++; return Response.json({ installation, token: credential }) }
      if (ended) return Response.json({}, { status: 401 })
      if (path === "/api/installations/lifetime") {
        assert.equal(new Headers(init.headers).get("authorization"), `Bearer ${credential}`)
        let held: ReadableStreamDefaultController<Uint8Array>
        return new Response(new ReadableStream<Uint8Array>({
          start(controller) { held = controller; doors.add(controller); init.signal?.addEventListener("abort", () => { doors.delete(controller); try { controller.error(init.signal!.reason) } catch { /* already closed */ } }, { once: true }) },
          cancel() { doors.delete(held) },
        }), { headers: { "content-type": "text/event-stream" } })
      }
      assert.equal(path, "/api/installations/renew")
      assert.equal(new Headers(init.headers).get("authorization"), `Bearer ${credential}`)
      return Response.json({ accountId: "owner", installation, runtime })
    } }
  let desktop = new LocalDesktop(options)
  t.after(() => desktop.stop())
  writeFileSync(join(directory, "machine", "retained.txt"), "local data")
  await desktop.restore()
  assert.equal(frame.url, "berry://app/index.html?account", "sign-in is a page of the app itself")
  assert.equal(starts.length, 0, "opening the login page does not start compute")
  const event = { sender: contents, senderFrame: frame }
  assert.deepEqual(await desktop.workspace(event), { ok: true })
  assert.equal(frame.url, "berry://app/index.html")
  assert.equal(starts[0]!.directory, join(directory, "machine"))
  assert.deepEqual(starts[0]!.credentials, { BERRY_CLOUD_TOKEN: credential })
  assert.ok(!readFileSync(join(directory, "local-credentials.bin"), "utf8").includes("human-session"))
  await desktop.ensure()
  assert.equal(starts.length, 1, "reopening a healthy runtime does not restart it")
  healthy = false
  await Promise.all([desktop.ensure(), desktop.ensure()])
  assert.equal(starts.length, 2, "concurrent recovery has one owner")
  const stoppedBeforeExport = stops
  await assert.rejects(desktop.exportData(join(directory, "export.tar.gz")), /Finish active work/)
  assert.equal(stops, stoppedBeforeExport, "busy export cannot stop the machine")
  exportReady = true
  await assert.rejects(desktop.exportData(join(directory, "export.tar.gz")), /export could not finish/)
  assert.equal(healthy, true, "a failed export restarts the local runtime")
  assert.deepEqual(updates, ["prepare", "prepare", "cancel"])
  await desktop.stop()
  const expanded = JSON.parse(runtime.catalog)
  expanded.providers.live = { protocol: "berry", auth_env: "BERRY_CLOUD_TOKEN", base_url: origin + "/api/inference" }
  expanded.models.voice = { provider: "live", wire: "voice", class: "live", max_output: 1024 }
  runtime.catalog = JSON.stringify(expanded)
  desktop = new LocalDesktop(options)
  await desktop.restore()
  assert.equal(frame.url, "berry://app/index.html", "retained installation starts without depending on a visible account page")
  assert.equal(issues, 1, "a retained installation is renewed instead of reissued")
  assert.equal(JSON.parse(starts.at(-1)!.catalog).models.voice.class, "live", "a restored installation receives new call capabilities")
  await desktop.stop()
  expanded.providers.live.base_url = "https://untrusted.example/api/inference"
  runtime.catalog = JSON.stringify(expanded)
  desktop = new LocalDesktop(options)
  await desktop.restore()
  const admitted = starts.length
  assert.match((await desktop.workspace(event)).error, /unsupported installation configuration/)
  assert.equal(starts.length, admitted, "an invalid renewal is not treated as offline permission to boot a stale catalog")
  await desktop.openProfile()
  assert.equal(frame.url, "berry://app/index.html?profile", "the account is a page of the app itself")
  frame.url = "https://other.example/profile"
  const before = requests
  assert.deepEqual(await desktop.workspace(event), { ok: false, error: "refused" })
  assert.equal(requests, before)
  await desktop.openProfile()
  assert.deepEqual(await desktop.signOut(event), { ok: true })
  assert.equal(frame.url, "berry://app/index.html?account")
  assert.equal(readFileSync(join(directory, "machine", "retained.txt"), "utf8"), "local data")
  assert.ok(stops > 0)
  assert.equal(doors.size, 0, "a computer that left the account watches no key")
  // The sign-in is ended from another client while this computer works: the account server closes the key's door, the
  // key's renewal is refused, and the computer leaves the workspace at once, not at its next renewal hours later.
  runtime.catalog = JSON.stringify(JSON.parse(runtime.catalog, (key, value) => key === "live" || key === "voice" ? undefined : value))
  assert.deepEqual(await desktop.workspace(event), { ok: true })
  assert.equal(frame.url, "berry://app/index.html")
  while (doors.size === 0) await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(doors.size, 1, "one door per key")
  // A door that merely closes (a Cloud restart) signs nobody out: the key still renews, and the door is opened again.
  const stopsBefore = stops
  for (const door of doors) { doors.delete(door); door.close() }
  while (doors.size === 0) await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(frame.url, "berry://app/index.html")
  assert.equal(stops, stopsBefore)
  ended = true
  for (const door of doors) { doors.delete(door); door.close() }
  for (let tries = 0; frame.url !== "berry://app/index.html?account"; tries++) {
    if (tries > 200) throw new Error("a sign-in ended elsewhere did not sign this computer out")
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.equal(healthy, false, "the local runtime stops with the key")
  assert.equal(existsSync(join(directory, "local-credentials.bin")), false, "the ended key is erased from this computer")
  assert.equal(readFileSync(join(directory, "machine", "retained.txt"), "utf8"), "local data", "the machine's history and files stay")
})

test("the dev Cloud switch pairs the same machine with another account server; each server keeps its own credentials", async t => {
  const directory = mkdtempSync(join(tmpdir(), "berry-local-retarget-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const distribution = "https://accounts.example", dev = "http://127.0.0.1:8788"
  const id = "12345678-1234-1234-1234-123456789abc"
  const credential = (origin: string) => `berry_i_${id}.${(origin === dev ? "d" : "x").repeat(43)}`
  const runtimeOf = (origin: string) => ({ model: "fixture", catalog: JSON.stringify({ providers: { cloud: { protocol: "openrouter", auth_env: "BERRY_CLOUD_TOKEN", base_url: origin + "/api/inference" } },
    models: { fixture: { provider: "cloud", wire: "fixture/model", context: 32768, max_output: 128 } } }) })
  const frame = { url: "about:blank" }
  const contents = { mainFrame: frame }
  const window = { webContents: contents, isDestroyed: () => false, loadURL: async (url: string) => { frame.url = url } }
  const starts: { directory: string; gateway: string; credentials: Record<string, string> }[] = []
  const issued: string[] = []
  let healthy = false
  const desktop = new LocalDesktop({ window, directory, resources: directory, environment: {}, accountOrigin: distribution, distributionOrigin: distribution,
    storage: { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => "fixture", encryptString: (value: string) => Buffer.from(value), decryptString: (value: Buffer) => value.toString() },
    open: () => { throw new Error("email admission requires no external browser") },
    runtimeFactory: () => ({ origin: "http://127.0.0.1:45678", healthy: async () => healthy, start: async (value: typeof starts[number]) => { starts.push(value); healthy = true }, stop: async () => { healthy = false },
      update: async () => ({ ready: true }) }),
    fetch: async (url: string, init: RequestInit) => {
      const { origin, pathname: path } = new URL(url)
      assert.ok([distribution, dev].includes(origin), "requests go only to the account server currently paired")
      if (path === "/api/auth/get-session") return Response.json({ user: { id: "owner" } })
      if (path === "/api/auth/one-time-token/generate") return Response.json({ token: "one-use" })
      if (path === "/api/auth/one-time-token/verify") return Response.json({ user: { id: "owner", email: "fixture@example.com" } }, { headers: { "set-auth-token": "human-session" } })
      if (path === "/api/account/trial") return Response.json({})
      const installation = { id, expiresAt: new Date(Date.now() + 86400000).toISOString() }
      if (path === "/api/installations") { issued.push(origin); return Response.json({ installation, token: credential(origin) }) }
      assert.equal(path, "/api/installations/renew")
      assert.equal(new Headers(init.headers).get("authorization"), `Bearer ${credential(origin)}`)
      return Response.json({ accountId: "owner", installation, runtime: runtimeOf(origin) })
    } })
  t.after(() => desktop.stop())
  const event = { sender: contents, senderFrame: frame }
  await desktop.restore()
  assert.deepEqual(await desktop.workspace(event), { ok: true })
  assert.equal(starts.at(-1)!.gateway, `${distribution}/api/inference`)
  await desktop.retarget(dev)
  assert.equal(desktop.accountOrigin, dev)
  assert.equal(frame.url, "berry://app/index.html?account", "the other server has its own sign-in")
  assert.equal(healthy, false, "the machine stops while it has no Cloud to pair with")
  assert.deepEqual(await desktop.workspace(event), { ok: true })
  assert.deepEqual(starts.at(-1)!.credentials, { BERRY_CLOUD_TOKEN: credential(dev) })
  assert.equal(starts.at(-1)!.gateway, `${dev}/api/inference`)
  assert.equal(starts.at(-1)!.directory, join(directory, "machine"), "the same local machine, files and history")
  assert.equal(readdirSync(directory).filter(name => name.startsWith("local-credentials.")).length, 2, "each account server keeps its own installation credentials")
  await desktop.retarget(distribution)
  assert.equal(frame.url, "berry://app/index.html", "returning finds the installation still paired")
  assert.deepEqual(starts.at(-1)!.credentials, { BERRY_CLOUD_TOKEN: credential(distribution) })
  assert.deepEqual(issued, [distribution, dev], "switching back reissues nothing")
  await desktop.retarget(distribution)
  await assert.rejects(desktop.retarget("http://evil.example"), /HTTPS/, "only HTTPS or this computer's loopback may hold the installation")
  assert.equal(desktop.accountOrigin, distribution)
})
