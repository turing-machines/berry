import type { AwayNotice, NoticeDelivery } from "../../world/attention.ts"

/** Tells the Cloud of words nobody saw, so it can reach a phone whose app is not running. The token is confined to the
 * selected endpoint; redirects cannot forward it. A Cloud that does not offer the door, or refuses this machine at it,
 * is asked once: a refusal of the door is no fault of one notice, so nothing more is sent for the life of the process. */
export class RemoteNotices implements NoticeDelivery {
  readonly #endpoint: string
  readonly #token: string
  readonly #fetch: typeof globalThis.fetch
  #refused = false
  constructor(endpoint: string, token: string, fetch: typeof globalThis.fetch = globalThis.fetch) {
    const url = new URL(endpoint)
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash) throw new Error("invalid_notices_endpoint")
    this.#endpoint = endpoint
    this.#token = token
    this.#fetch = fetch
  }
  async deliver(notice: AwayNotice, signal?: AbortSignal): Promise<void> {
    if (this.#refused) return
    const timeout = AbortSignal.timeout(15_000)
    const response = await this.#fetch(this.#endpoint, {
      method: "POST", redirect: "error",
      headers: { authorization: `Bearer ${this.#token}`, "content-type": "application/json", "idempotency-key": notice.id },
      body: JSON.stringify({ id: notice.id, title: notice.title, body: notice.body, ...(notice.session === undefined ? {} : { session: notice.session }), ...(notice.interrupt === undefined ? {} : { interrupt: notice.interrupt }) }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    await response.body?.cancel()
    if ([401, 403, 404].includes(response.status)) this.#refused = true
    if (!response.ok) throw new Error(`cloud_notices_http_${response.status}`)
  }
}
