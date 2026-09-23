import assert from "node:assert/strict"
import test from "node:test"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Redactor } from "../utils/redact.ts"
import { Secrets, secretUse, type KeyCustody } from "../world/secrets.ts"
import { InMemorySecrets } from "../adapters/secrets/in-memory.ts"
import { composedSecretStore } from "../composition/secret-store.ts"
import { Composition } from "../composition/runtime.ts"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"

const env = (values: Readonly<Record<string, string>>) => ({ get: (name: string) => values[name] })

test("a rotation keeps the old value marked: a key replaced is still a key, wherever an old copy of it turns up", async () => {
  const redactor = new Redactor()
  const secrets = new Secrets(new InMemorySecrets(), redactor, () => "2026-09-24T00:00:00.000Z")
  await secrets.put("API_TOKEN", "old-token-value-0001", ["exec"])
  await secrets.put("API_TOKEN", "new-token-value-0002", ["exec"])
  await secrets.forget("API_TOKEN")
  assert.equal(redactor.text("old-token-value-0001 new-token-value-0002"), "[secret:API_TOKEN] [secret:API_TOKEN]", "neither a rotation nor forgetting unteaches a value")
})

test("a use is an https origin, an MCP server or the command environment, and nothing else", () => {
  assert.equal(secretUse("https://api.github.com/repos/x?y=1"), "https://api.github.com")
  assert.equal(secretUse("http://localhost:8080/x"), "http://localhost:8080")
  assert.equal(secretUse("mcp:github"), "mcp:github")
  assert.equal(secretUse("exec"), "exec")
  for (const bad of ["http://api.github.com", "ftp://x", "mcp:", "shell", "https://"]) assert.throws(() => secretUse(bad), new RegExp("a secret's use"), bad)
})

test("the composition names the vendor; a host's custody or store takes precedence, and a stale secrets-file path is refused with the road", () => {
  const root = mkdtempSync(join(tmpdir(), "berry-vendor-"))
  try {
    assert.equal(composedSecretStore(env({}), root, "machine-a").vendor, "sealed-file")
    assert.equal(composedSecretStore(env({ BERRY_SECRETS: "hashicorp-vault", BERRY_SECRETS_VAULT_ADDR: "https://vault.example.com", BERRY_SECRETS_VAULT_TOKEN: "t" }), root, "machine-a").vendor, "hashicorp-vault")
    assert.equal(composedSecretStore(env({ BERRY_SECRETS: "1password-connect", BERRY_SECRETS_OP_URL: "https://connect.example.com", BERRY_SECRETS_OP_TOKEN: "t", BERRY_SECRETS_OP_VAULT: "v" }), root, "machine-a").vendor, "1password-connect")
    assert.throws(() => composedSecretStore(env({ BERRY_SECRETS: "hashicorp-vault" }), root, "machine-a"), /needs BERRY_SECRETS_VAULT_ADDR/)
    assert.throws(() => composedSecretStore(env({ BERRY_SECRETS: "/home/me/secrets.env" }), root, "machine-a"), /plaintext secrets file is no longer read: put each secret with `npm run secret/)
    assert.throws(() => composedSecretStore(env({ BERRY_SECRETS_CUSTODY: "cloud" }), root, "machine-a"), /composed by its host/)
    const custody: KeyCustody = { kind: "desktop", wrap: async key => key, unwrap: async key => key }
    assert.equal(composedSecretStore(env({}), root, "machine-a", { custody }).vendor, "sealed-file")
    assert.throws(() => composedSecretStore(env({ BERRY_SECRETS_CUSTODY: "key-file" }), root, "machine-a", { custody }), /host composed the desktop custody/)
    const store = new InMemorySecrets()
    assert.equal(composedSecretStore(env({ BERRY_SECRETS: "anything" }), root, "machine-a", { store }), store)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

const catalog = ModelCatalog.fromText(`
providers:
  router: {protocol: openrouter, auth_env: OPENROUTER_API_KEY}
models:
  chat: {provider: router, wire: vendor/chat, max_output: 1024, modalities: {input: [text], output: [text]}, upstream: [Vendor], context: 100000, price: {input: 1, output: 2}}
`)

test("a machine born over a sealed store knows every value before its doors open, and keeps them beside the record, never in it", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "berry-secrets-birth-"))
  const VALUE = "ghp_birth_canary_value_7f3a9c2e"
  try {
    mkdirSync(join(root, "workspace"), { recursive: true })
    const environment = { BERRY_DIR: join(root, "state"), BERRY_WORKSPACE: join(root, "workspace"), BERRY_MODEL: "chat", BERRY_COMPUTER_UNSAFE: "1", OPENROUTER_API_KEY: "fixture-key", SERPER_API_KEY: "", LOG: "off" }
    const boot = () => new Composition({ environment, catalog, models: { create: () => ({ generate: async () => ScriptedModel.say("Ready") }) } })
    const first = boot()
    await first.ready
    await first.secrets.put("GITHUB_TOKEN", VALUE, ["https://api.github.com"])
    await first.shutdown()
    const second = boot()
    await second.ready
    try {
      assert.equal(second.redactor.text(`token ${VALUE}`), "token [secret:GITHUB_TOKEN]", "the second birth learned the stored value")
      assert.deepEqual((await second.secrets.names()).map(entry => entry.name), ["GITHUB_TOKEN"])
      assert.equal(await second.secrets.resolve("GITHUB_TOKEN", "https://api.github.com"), VALUE)
    } finally { await second.shutdown() }
    const stored = readdirSync(join(root, "state", "secrets"))
    assert.ok(stored.includes("GITHUB_TOKEN.sealed") && stored.includes("data-key"))
    for (const entry of readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())) {
      assert.ok(!readFileSync(join(entry.parentPath, entry.name)).includes(VALUE), `${join(entry.parentPath, entry.name)} holds no clear value: not the record's blocks, the logs, the workspace or the store`)
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
})
