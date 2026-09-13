import assert from "node:assert/strict"
import test from "node:test"
import { createRequire } from "node:module"

const { InstallationClient } = createRequire(import.meta.url)("../clients/desktop/installation-client.cjs")
const origin = "https://accounts.example"
const id = "12345678-1234-1234-1234-123456789abc"
const credential = `berry_i_${id}.${"x".repeat(43)}`
const runtime = { model: "fixture", catalog: JSON.stringify({ providers: { cloud: { protocol: "openrouter", auth_env: "BERRY_CLOUD_TOKEN", base_url: origin + "/api/inference" } },
  models: { fixture: { provider: "cloud", wire: "fixture/model", context: 32768, max_output: 128 } } }) }

test("installed account handoff stores only inference authority, renews without rotating, and refuses origin or identity changes", async () => {
  const requests: { path: string; bearer: string | null; credentials: RequestInit["credentials"] }[] = []
  let revoked = false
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
    if (path === "/api/installations/disconnect") { revoked = true; return new Response(null, { status: 204 }) }
    if (revoked) return Response.json({}, { status: 401 })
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
  await client.disconnect(paired)
  await assert.rejects(client.renew(paired), (error: Error & { status?: number }) => error.status === 401)
  assert.throws(() => new InstallationClient("http://accounts.example", transport), /HTTPS/)
})
