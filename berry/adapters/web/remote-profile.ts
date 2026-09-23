import { accountProfile, type AccountProfileSource } from "../../world/account-profile.ts"
import { parseJson } from "../../utils/parse-json.cjs"
import { readResponseBytes } from "../../utils/http.ts"

/** Only the service's authenticated account is requested; no client-supplied identity travels in the body. */
export class RemoteProfile implements AccountProfileSource {
  readonly #endpoint: string
  readonly #token: string
  readonly #fetch: typeof globalThis.fetch
  constructor(endpoint: string, token: string, fetch: typeof globalThis.fetch = globalThis.fetch) {
    this.#endpoint = endpoint
    this.#token = token
    this.#fetch = fetch
  }
  async read(signal: AbortSignal) {
    const response = await this.#fetch(this.#endpoint, {
      method: "POST", redirect: "error", body: "{}",
      headers: { authorization: `Bearer ${this.#token}`, "content-type": "application/json", "idempotency-key": "account-profile-read" },
      signal,
    })
    if (!response.ok) { await response.body?.cancel(); throw new Error(`cloud_profile_http_${response.status}`) }
    return accountProfile(parseJson(new TextDecoder("utf-8", { fatal: true }).decode(await readResponseBytes(response, 8192)), { repair: false }))
  }
}
