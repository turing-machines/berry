import { SECRET_NAME, type SecretEntry, type SecretStore } from "../../world/secrets.ts"
import { parseJson } from "../../utils/parse-json.cjs"

export type HashiCorpVaultOptions = Readonly<{
  /** The server's origin, `https://vault.example.com:8200`. */
  address: string
  token: string
  /** The KV version 2 engine's mount, `secret` by default. */
  mount?: string
  /** The path under the mount this machine's secrets stand at, `berry/<machine>/`. */
  prefix?: string
  /** A namespace (Vault Enterprise / HCP), sent as X-Vault-Namespace. */
  namespace?: string
  fetch?: typeof fetch
  timeoutMs?: number
}>

/** An operator's HashiCorp Vault as the machine's store, over the KV version 2 HTTP API: each secret a path under the
 * machine's prefix, its value in the version's data and its entry (uses, hint, times) in the path's custom metadata, so
 * listing never reads a value. A rotation is a new version; removing deletes every version and the metadata. */
export class HashiCorpVaultSecrets implements SecretStore {
  readonly vendor = "hashicorp-vault"
  readonly #address: string
  readonly #token: string
  readonly #mount: string
  readonly #prefix: string
  readonly #namespace: string | undefined
  readonly #fetch: typeof fetch
  readonly #timeoutMs: number

  constructor(options: HashiCorpVaultOptions) {
    const address = new URL(options.address)
    if (address.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(address.hostname)) throw new Error("a Vault address is https, or http on this host only")
    this.#address = address.origin
    this.#token = options.token
    this.#mount = (options.mount ?? "secret").replace(/^\/+|\/+$/g, "")
    this.#prefix = (options.prefix ?? "berry/").replace(/^\/+/, "")
    this.#namespace = options.namespace
    this.#fetch = options.fetch ?? fetch
    this.#timeoutMs = options.timeoutMs ?? 10_000
  }

  async #call(method: string, path: string, body?: unknown): Promise<Readonly<{ status: number; json: Record<string, unknown> | undefined }>> {
    const response = await this.#fetch(`${this.#address}/v1/${this.#mount}/${path}`, {
      method,
      headers: { "x-vault-token": this.#token, ...(this.#namespace === undefined ? {} : { "x-vault-namespace": this.#namespace }), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(this.#timeoutMs),
    })
    const text = await response.text()
    if (response.status === 404) return { status: 404, json: undefined }
    // The server's own words name what refused; the token is never echoed, and no value was sent in a URL.
    if (!response.ok) throw new Error(`Vault answered ${method} ${this.#mount}/${path} with HTTP ${response.status}${text === "" ? "" : `: ${text.slice(0, 300)}`}`)
    return { status: response.status, json: text === "" ? undefined : parseJson(text, { repair: false }) as Record<string, unknown> }
  }

  #path(name: string): string {
    if (!SECRET_NAME.test(name)) throw new Error(`a secret's name is upper snake case: ${JSON.stringify(name)}`)
    return `${this.#prefix}${name}`
  }

  async #entry(name: string): Promise<SecretEntry | undefined> {
    const { json } = await this.#call("GET", `metadata/${this.#path(name)}`)
    const custom = (json?.["data"] as { custom_metadata?: Record<string, string> } | undefined)?.custom_metadata
    if (custom?.["berry"] === undefined) return undefined
    return parseJson(custom["berry"], { repair: false }) as SecretEntry
  }

  async list(): Promise<readonly SecretEntry[]> {
    const { json } = await this.#call("LIST", `metadata/${this.#prefix}`)
    const keys = ((json?.["data"] as { keys?: readonly string[] } | undefined)?.keys ?? []).filter(key => SECRET_NAME.test(key)).sort()
    const entries: SecretEntry[] = []
    for (const key of keys) { const entry = await this.#entry(key); if (entry !== undefined) entries.push(entry) }
    return entries
  }

  async read(name: string): Promise<string | undefined> {
    const { json } = await this.#call("GET", `data/${this.#path(name)}`)
    const value = ((json?.["data"] as { data?: Record<string, unknown> } | undefined)?.data)?.["value"]
    return typeof value === "string" ? value : undefined
  }

  async write(entry: SecretEntry, value: string): Promise<void> {
    await this.#call("POST", `data/${this.#path(entry.name)}`, { data: { value } })
    await this.#call("POST", `metadata/${this.#path(entry.name)}`, { custom_metadata: { berry: JSON.stringify(entry) } })
  }

  async remove(name: string): Promise<void> { await this.#call("DELETE", `metadata/${this.#path(name)}`) }

  async touch(name: string, at: string): Promise<void> {
    const entry = await this.#entry(name)
    if (entry !== undefined) await this.#call("POST", `metadata/${this.#path(name)}`, { custom_metadata: { berry: JSON.stringify({ ...entry, used: at }) } })
  }
}
