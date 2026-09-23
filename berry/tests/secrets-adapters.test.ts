import assert from "node:assert/strict"
import test from "node:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { InMemorySecrets } from "../adapters/secrets/in-memory.ts"
import { SealedFileSecrets } from "../adapters/secrets/sealed-file.ts"
import { KeyFileCustody } from "../adapters/secrets/key-file-custody.ts"
import { HashiCorpVaultSecrets } from "../adapters/secrets/hashicorp-vault.ts"
import { OnePasswordConnectSecrets } from "../adapters/secrets/onepassword-connect.ts"
import { secretsConformance } from "./secrets-conformance.ts"

/** HashiCorp Vault's KV version 2 HTTP API as far as the adapter speaks it: data and metadata paths, LIST, versions
 * replaced by a newer one, metadata deleted with every version. It refuses a request without the token. */
export const fakeVault = (token: string): typeof fetch => {
  const data = new Map<string, Record<string, unknown>>(), metadata = new Map<string, Record<string, string>>()
  return async (input, init) => {
    const url = new URL(String(input)), method = init?.method ?? "GET"
    if (new Headers(init?.headers).get("x-vault-token") !== token) return new Response(JSON.stringify({ errors: ["permission denied"] }), { status: 403 })
    const match = /^\/v1\/secret\/(data|metadata)\/(.*)$/.exec(url.pathname)
    if (match === null) return new Response("", { status: 404 })
    const [, kind, path] = match as unknown as [string, string, string]
    const body = init?.body === undefined ? undefined : JSON.parse(String(init.body)) as Record<string, unknown>
    if (kind === "data" && method === "POST") { data.set(path, body!["data"] as Record<string, unknown>); if (!metadata.has(path)) metadata.set(path, {}); return new Response(JSON.stringify({ data: { version: 1 } }), { status: 200 }) }
    if (kind === "data" && method === "GET") return data.has(path) ? new Response(JSON.stringify({ data: { data: data.get(path), metadata: { version: 1 } } }), { status: 200 }) : new Response("", { status: 404 })
    if (kind === "metadata" && method === "LIST") {
      const keys = [...metadata.keys()].filter(key => key.startsWith(path)).map(key => key.slice(path.length)).filter(key => !key.includes("/"))
      return keys.length === 0 ? new Response("", { status: 404 }) : new Response(JSON.stringify({ data: { keys } }), { status: 200 })
    }
    if (kind === "metadata" && method === "GET") return metadata.has(path) ? new Response(JSON.stringify({ data: { custom_metadata: metadata.get(path) } }), { status: 200 }) : new Response("", { status: 404 })
    if (kind === "metadata" && method === "POST") { metadata.set(path, body!["custom_metadata"] as Record<string, string>); return new Response(null, { status: 204 }) }
    if (kind === "metadata" && method === "DELETE") { data.delete(path); metadata.delete(path); return new Response(null, { status: 204 }) }
    return new Response("", { status: 405 })
  }
}

/** 1Password Connect's items API as far as the adapter speaks it: a tag filter on the listing, items by id, whole-item
 * replacement. It refuses a request without the bearer token. */
export const fakeConnect = (token: string, vault: string): typeof fetch => {
  const items = new Map<string, Record<string, unknown>>()
  let next = 0
  return async (input, init) => {
    const url = new URL(String(input)), method = init?.method ?? "GET"
    if (new Headers(init?.headers).get("authorization") !== `Bearer ${token}`) return new Response(JSON.stringify({ message: "Invalid token" }), { status: 401 })
    const match = /^\/v1\/vaults\/([^/]+)\/items(?:\/([^/]+))?$/.exec(url.pathname)
    if (match === null || decodeURIComponent(match[1]!) !== vault) return new Response("", { status: 404 })
    const id = match[2] === undefined ? undefined : decodeURIComponent(match[2])
    const body = init?.body === undefined ? undefined : JSON.parse(String(init.body)) as Record<string, unknown>
    if (id === undefined && method === "GET") {
      const tag = /^tag eq "(.*)"$/.exec(url.searchParams.get("filter") ?? "")?.[1]
      return new Response(JSON.stringify([...items.values()].filter(item => tag === undefined || (item["tags"] as string[]).includes(tag)).map(({ fields: _, ...overview }) => overview)), { status: 200 })
    }
    if (id === undefined && method === "POST") { const held = { ...body!, id: `item${next++}` }; items.set(held.id, held); return new Response(JSON.stringify(held), { status: 200 }) }
    if (id !== undefined && !items.has(id)) return new Response("", { status: 404 })
    if (method === "GET") return new Response(JSON.stringify(items.get(id!)), { status: 200 })
    if (method === "PUT") { items.set(id!, { ...body!, id }); return new Response(JSON.stringify(items.get(id!)), { status: 200 }) }
    if (method === "DELETE") { items.delete(id!); return new Response(null, { status: 204 }) }
    return new Response("", { status: 405 })
  }
}

const directory = (): string => mkdtempSync(join(tmpdir(), "berry-secrets-"))

secretsConformance("in-memory", () => new InMemorySecrets())
secretsConformance("sealed-file", () => { const root = directory(); return new SealedFileSecrets(join(root, "secrets"), new KeyFileCustody(join(root, "secrets.key")), "machine-a") })
secretsConformance("hashicorp-vault", () => new HashiCorpVaultSecrets({ address: "https://vault.example.com:8200", token: "vault-token-000", prefix: "berry/machine-a/", fetch: fakeVault("vault-token-000") }))
secretsConformance("1password-connect", () => new OnePasswordConnectSecrets({ url: "https://connect.example.com", token: "connect-token-000", vault: "vault-a", prefix: "berry-machine-a-", fetch: fakeConnect("connect-token-000", "vault-a") }))

test("a vendor's refusal names the vendor and its status, never the token", async () => {
  const vault = new HashiCorpVaultSecrets({ address: "https://vault.example.com", token: "wrong-token-0000", fetch: fakeVault("vault-token-000") })
  await assert.rejects(vault.list(), (error: Error) => /Vault answered LIST .* HTTP 403/.test(error.message) && !error.message.includes("wrong-token-0000"))
  const connect = new OnePasswordConnectSecrets({ url: "https://connect.example.com", token: "wrong-token-0000", vault: "vault-a", fetch: fakeConnect("connect-token-000", "vault-a") })
  await assert.rejects(connect.list(), (error: Error) => /1Password Connect answered GET items with HTTP 401/.test(error.message) && !error.message.includes("wrong-token-0000"))
  assert.throws(() => new HashiCorpVaultSecrets({ address: "http://vault.example.com", token: "t" }), /https/)
})
