import { SECRET_NAME, type SecretEntry, type SecretStore } from "../../world/secrets.ts"
import { parseJson } from "../../utils/parse-json.cjs"

export type OnePasswordConnectOptions = Readonly<{
  /** The Connect server's origin, `https://op-connect.example.com`. */
  url: string
  token: string
  /** The vault's id the machine's secrets stand in. */
  vault: string
  /** A title prefix, so several machines can share a vault: `berry-<machine>-`. */
  prefix?: string
  fetch?: typeof fetch
  timeoutMs?: number
}>

const TAG = "berry"
type Field = Readonly<{ id?: string; label?: string; value?: string; type?: string; purpose?: string }>
type Item = Readonly<{ id: string; title: string; tags?: readonly string[]; fields?: readonly Field[] }>

/** A 1Password vault served by 1Password Connect as the machine's store: each secret an API Credential item titled by
 * its name and tagged `berry`, its value a concealed field and its entry (uses, hint, times) a text field beside it.
 * The person sees and revokes the machine's keys in 1Password itself. */
export class OnePasswordConnectSecrets implements SecretStore {
  readonly vendor = "1password-connect"
  readonly #url: string
  readonly #token: string
  readonly #vault: string
  readonly #prefix: string
  readonly #fetch: typeof fetch
  readonly #timeoutMs: number

  constructor(options: OnePasswordConnectOptions) {
    const url = new URL(options.url)
    if (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) throw new Error("a Connect server is https, or http on this host only")
    this.#url = url.origin
    this.#token = options.token
    this.#vault = encodeURIComponent(options.vault)
    this.#prefix = options.prefix ?? ""
    this.#fetch = options.fetch ?? fetch
    this.#timeoutMs = options.timeoutMs ?? 10_000
  }

  async #call(method: string, path: string, body?: unknown): Promise<unknown> {
    const response = await this.#fetch(`${this.#url}/v1/vaults/${this.#vault}/${path}`, {
      method,
      headers: { authorization: `Bearer ${this.#token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(this.#timeoutMs),
    })
    const text = await response.text()
    if (response.status === 404) return undefined
    if (!response.ok) throw new Error(`1Password Connect answered ${method} ${path.split("?")[0]} with HTTP ${response.status}${text === "" ? "" : `: ${text.slice(0, 300)}`}`)
    return text === "" ? undefined : parseJson(text, { repair: false })
  }

  #title(name: string): string {
    if (!SECRET_NAME.test(name)) throw new Error(`a secret's name is upper snake case: ${JSON.stringify(name)}`)
    return `${this.#prefix}${name}`
  }

  async #items(): Promise<readonly Item[]> {
    const listed = await this.#call("GET", `items?filter=${encodeURIComponent(`tag eq "${TAG}"`)}`) as readonly Item[] | undefined
    return (listed ?? []).filter(item => item.tags?.includes(TAG) && item.title.startsWith(this.#prefix) && SECRET_NAME.test(item.title.slice(this.#prefix.length)))
  }

  async #item(name: string): Promise<Item | undefined> {
    const title = this.#title(name)
    const overview = (await this.#items()).find(item => item.title === title)
    return overview === undefined ? undefined : await this.#call("GET", `items/${encodeURIComponent(overview.id)}`) as Item | undefined
  }

  static #entry(item: Item): SecretEntry | undefined {
    const held = item.fields?.find(field => field.id === "berry")?.value
    return held === undefined ? undefined : parseJson(held, { repair: false }) as SecretEntry
  }

  #body(entry: SecretEntry, value: string, id?: string): unknown {
    return { ...(id === undefined ? {} : { id }), vault: { id: decodeURIComponent(this.#vault) }, title: this.#title(entry.name), category: "API_CREDENTIAL", tags: [TAG],
      fields: [{ id: "credential", label: "credential", type: "CONCEALED", value }, { id: "berry", label: "berry", type: "STRING", value: JSON.stringify(entry) }] }
  }

  async list(): Promise<readonly SecretEntry[]> {
    const entries: SecretEntry[] = []
    for (const overview of await this.#items()) {
      const item = await this.#call("GET", `items/${encodeURIComponent(overview.id)}`) as Item | undefined
      const entry = item === undefined ? undefined : OnePasswordConnectSecrets.#entry(item)
      if (entry !== undefined) entries.push(entry)
    }
    return entries.sort((a, b) => a.name < b.name ? -1 : 1)
  }

  async read(name: string): Promise<string | undefined> {
    return (await this.#item(name))?.fields?.find(field => field.id === "credential")?.value
  }

  async write(entry: SecretEntry, value: string): Promise<void> {
    const item = await this.#item(entry.name)
    if (item === undefined) await this.#call("POST", "items", this.#body(entry, value))
    else await this.#call("PUT", `items/${encodeURIComponent(item.id)}`, this.#body(entry, value, item.id))
  }

  async remove(name: string): Promise<void> {
    const item = await this.#item(name)
    if (item !== undefined) await this.#call("DELETE", `items/${encodeURIComponent(item.id)}`)
  }

  async touch(name: string, at: string): Promise<void> {
    const item = await this.#item(name)
    const entry = item === undefined ? undefined : OnePasswordConnectSecrets.#entry(item)
    const value = item?.fields?.find(field => field.id === "credential")?.value
    if (item !== undefined && entry !== undefined && value !== undefined) await this.#call("PUT", `items/${encodeURIComponent(item.id)}`, this.#body({ ...entry, used: at }, value, item.id))
  }
}
