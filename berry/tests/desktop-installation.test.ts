import assert from "node:assert/strict"
import test from "node:test"
import { createRequire } from "node:module"

const { InstallationClient, installationLabel } = createRequire(import.meta.url)("../clients/desktop/installation-client.cjs")
const origin = "https://accounts.example"
const id = "12345678-1234-1234-1234-123456789abc"
const credential = `berry_i_${id}.${"x".repeat(43)}`
const runtime = { model: "fixture", catalog: JSON.stringify({ providers: { cloud: { protocol: "openrouter", auth_env: "BERRY_CLOUD_TOKEN", base_url: origin + "/api/inference" } },
  models: { fixture: { provider: "cloud", wire: "fixture/model", context: 32768, max_output: 128 } } }) }

test("installation names distinguish OS architecture from platform and an emulated application", () => {
  const system = (platform: string, machine: string) => ({ platform: () => platform, machine: () => machine, hostname: () => "My computer", type: () => "Other OS" })
  assert.equal(installationLabel(system("win32", "AMD64"), "x64"), "My computer · Windows · x64")
  assert.equal(installationLabel(system("win32", "ARM64"), "x64"), "My computer · Windows · arm64 (app x64)")
  assert.equal(installationLabel(system("darwin", "arm64"), "arm64"), "My computer · macOS · arm64")
  assert.equal(installationLabel(system("linux", "aarch64"), "arm64"), "My computer · Linux · arm64")
  assert.equal(installationLabel(system("freebsd", "riscv64"), "riscv64"), "My computer · Other OS · riscv64")
})

test("installed account handoff stores only inference authority, renews without rotating, and refuses origin or identity changes", async () => {
  const requests: { path: string; bearer: string | null; credentials: RequestInit["credentials"] }[] = []
  let revoked = false
  let door: ReadableStreamDefaultController<Uint8Array> | undefined
  let account = "owner"
  const transport = async (url: string, options: RequestInit) => {
    assert.equal(new URL(url).origin, origin)
    assert.equal(options.redirect, "error")
    const path = new URL(url).pathname
    const bearer = new Headers(options.headers).get("authorization")
    requests.push({ path, bearer, credentials: options.credentials })
    const installation = { id, expiresAt: new Date(Date.now() + 86400000).toISOString() }
    if (path === "/api/auth/one-time-token/verify") {
      assert.equal(options.credentials, "include")
      return Response.json({ user: { id: "owner", email: "owner@example.com" } }, { headers: { "set-auth-token": "human-session" } })
    }
    if (path === "/api/installations" || path === "/api/account/trial") {
      assert.equal(bearer, "Bearer human-session")
      assert.equal(options.credentials, "omit")
      return Response.json({ installation, token: credential })
    }
    assert.equal(bearer, `Bearer ${credential}`)
    assert.equal(options.credentials, "omit", "inference renewal does not inherit browser cookies")
    if (revoked) return Response.json({}, { status: 401 })
    if (path === "/api/installations/lifetime") {
      assert.equal(options.method, "GET")
      return new Response(new ReadableStream<Uint8Array>({ start(controller) { door = controller; controller.enqueue(Buffer.from(": standing\n\n")) } }), { headers: { "content-type": "text/event-stream" } })
    }
    assert.equal(JSON.parse(String(options.body)).label, installationLabel(), "renewal refreshes the same installation's observed device label")
    return Response.json({ accountId: account, installation, runtime })
  }
  const client = new InstallationClient(origin, transport)
  const paired = await client.pair("one-time-secret", undefined, new AbortController().signal)
  assert.ok(InstallationClient.valid(paired))
  assert.ok(!JSON.stringify(paired).includes("human-session"))
  assert.ok(!JSON.stringify(paired).includes("one-time-secret"))
  assert.equal((await client.renew(paired)).token, paired.token)
  const count = requests.length
  await assert.rejects(new InstallationClient("https://other.example", transport).renew(paired), /another account server/)
  assert.equal(requests.length, count)
  const catalog = JSON.parse(runtime.catalog)
  catalog.providers.cloud.base_url = "https://evil.example"
  assert.equal(InstallationClient.valid({ ...paired, runtime: { ...runtime, catalog: JSON.stringify(catalog) } }), false)
  account = "other"
  await assert.rejects(client.renew(paired), /identity changed/)
  account = "owner"
  // The key's lifetime door: held open under the key alone, it returns when the account server closes it, and a key
  // that no longer stands is refused at it as it is at renewal.
  const watching = client.watch(paired, new AbortController().signal)
  while (!door) await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(requests.at(-1)!.path, "/api/installations/lifetime")
  assert.equal(requests.at(-1)!.credentials, "omit", "the door is watched under the key, never under browser cookies")
  revoked = true
  door.close()
  await watching
  await assert.rejects(client.watch(paired, new AbortController().signal), (error: Error & { status?: number }) => error.status === 401)
  await assert.rejects(client.renew(paired), (error: Error & { status?: number }) => error.status === 401)
  assert.throws(() => new InstallationClient("http://accounts.example", transport), /HTTPS/)
})
