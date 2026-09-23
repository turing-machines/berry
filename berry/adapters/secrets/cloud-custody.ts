import type { KeyCustody } from "../../world/secrets.ts"
import { parseJson } from "../../utils/parse-json.cjs"

type Fetch = (url: string, init: RequestInit) => Promise<Response>
export type CloudCustodyOptions = Readonly<{ gateway: string; token: string; fetch?: Fetch; timeoutMs?: number }>

/** Custody by the Cloud, for a hosted machine: the data key its sealed secrets are encrypted with rests on the machine's
 * own disk wrapped by the Cloud's door (`/api/services/secrets/wrap|unwrap`), which binds it to this machine by the
 * placement credential that asks. The Cloud keeps nothing; deleting the machine's disk shreds its secrets. The token
 * is never part of a refusal's words. */
export class CloudKeyCustody implements KeyCustody {
  readonly kind = "cloud"
  readonly #gateway: string
  readonly #token: string
  readonly #fetch: Fetch
  readonly #timeoutMs: number

  constructor(options: CloudCustodyOptions) {
    const url = new URL(options.gateway)
    if (url.username || url.password || url.search || url.hash || url.pathname !== "/api/services" || !options.token ||
      !(url.protocol === "https:" || url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) throw new Error("the Cloud's key custody needs its services door (https, /api/services) and the machine's credential")
    this.#gateway = options.gateway
    this.#token = options.token
    this.#fetch = options.fetch ?? ((url, init) => fetch(url, init))
    this.#timeoutMs = options.timeoutMs ?? 20_000
  }

  async #ask(route: "wrap" | "unwrap", body: Readonly<Record<string, string>>, field: "wrapped" | "key"): Promise<Uint8Array> {
    let response: Response
    try {
      response = await this.#fetch(`${this.#gateway}/secrets/${route}`, { method: "POST", headers: { authorization: `Bearer ${this.#token}`, "content-type": "application/json" },
        body: JSON.stringify(body), signal: AbortSignal.timeout(this.#timeoutMs) })
    } catch { throw new Error("the Cloud's key custody could not be reached: this machine's secrets stay closed until it answers") }
    const text = await response.text()
    let value: unknown
    try { value = parseJson(text) } catch { value = undefined }
    const held = value as { error?: { code?: unknown }; wrapped?: unknown; key?: unknown } | undefined
    if (!response.ok) {
      const code = typeof held?.error?.code === "string" ? held.error.code.slice(0, 64) : `HTTP ${response.status}`
      throw new Error(code === "wrapped_key_foreign" ? "the Cloud's key custody does not open this data key: another machine wrapped it" : `the Cloud's key custody refused: ${code}`)
    }
    const bytes = held?.[field]
    if (typeof bytes !== "string") throw new Error("the Cloud's key custody answered without a key")
    return new Uint8Array(Buffer.from(bytes, "base64"))
  }

  wrap(key: Uint8Array, context: string): Promise<Uint8Array> { return this.#ask("wrap", { key: Buffer.from(key).toString("base64"), context }, "wrapped") }
  unwrap(wrapped: Uint8Array, context: string): Promise<Uint8Array> { return this.#ask("unwrap", { wrapped: Buffer.from(wrapped).toString("base64"), context }, "key") }
}
