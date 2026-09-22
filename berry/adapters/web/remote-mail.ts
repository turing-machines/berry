import { convert } from "html-to-text"
import { readResponseBytes } from "../../utils/http.ts"
import { parseJson } from "../../utils/parse-json.cjs"
import { INBOX_WAIT_SECONDS, MailNotOffered, type Arrival, type Letter, type MailPort } from "../../world/mail.ts"

const INBOX_BYTES = 12 * 1024 * 1024
const RECEIPT_BYTES = 65_536
const ADDRESS = /^[^\s@<>,]+@[^\s@<>,]+\.[^\s@<>,]+$/

/** The machine's mail doors at its Cloud, `/api/services/mail/…`, under the service token confined to that endpoint;
 * redirects cannot forward it. A Cloud that offers no address says so once, and nothing more is asked of it. */
export class RemoteMail implements MailPort {
  readonly #gateway: string
  readonly #token: string
  readonly #fetch: typeof globalThis.fetch
  #unoffered = false

  constructor(gateway: string, token: string, fetch: typeof globalThis.fetch = globalThis.fetch) {
    const url = new URL(gateway)
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || !token) throw new Error("invalid_mail_endpoint")
    this.#gateway = gateway.replace(/\/$/, "")
    this.#token = token
    this.#fetch = fetch
  }

  async address(signal?: AbortSignal): Promise<string> {
    const value = await this.#call("GET", "/mail/address", undefined, signal, 15_000, RECEIPT_BYTES) as { address?: unknown }
    if (typeof value.address !== "string" || !ADDRESS.test(value.address)) throw new Error("cloud_mail_address_invalid")
    return value.address
  }

  async send(letter: Letter, identity: string, signal?: AbortSignal): Promise<Readonly<{ from: string }>> {
    const body = { to: letter.to, subject: letter.subject, text: letter.text, ...(letter.cc ? { cc: letter.cc } : {}), ...(letter.inReplyTo === undefined ? {} : { inReplyTo: letter.inReplyTo }),
      ...(letter.attachments?.length ? { attachments: letter.attachments.map(attachment => ({ filename: attachment.name, contentType: attachment.mediaType, content: Buffer.from(attachment.data).toString("base64") })) } : {}) }
    const value = await this.#call("POST", "/mail/send", body, signal, 30_000, RECEIPT_BYTES, identity) as { from?: unknown }
    if (typeof value.from !== "string") throw new Error("cloud_mail_receipt_invalid")
    return { from: value.from }
  }

  async inbox(waitSeconds: number, signal?: AbortSignal): Promise<readonly Arrival[]> {
    const wait = Math.max(0, Math.min(INBOX_WAIT_SECONDS, Math.floor(waitSeconds)))
    const value = await this.#call("GET", `/mail/inbox?wait=${wait}`, undefined, signal, wait * 1000 + 15_000, INBOX_BYTES) as { letters?: unknown }
    if (!Array.isArray(value.letters)) throw new Error("cloud_mail_inbox_invalid")
    return value.letters.map(arrival)
  }

  async ack(ids: readonly string[], signal?: AbortSignal): Promise<void> {
    await this.#call("POST", "/mail/ack", { ids }, signal, 15_000, RECEIPT_BYTES)
  }

  async #call(method: "GET" | "POST", path: string, body: unknown, signal: AbortSignal | undefined, timeoutMs: number, maxBytes: number, identity?: string): Promise<Record<string, unknown>> {
    if (this.#unoffered) throw new MailNotOffered()
    const timeout = AbortSignal.timeout(timeoutMs)
    const response = await this.#fetch(this.#gateway + path, {
      method, redirect: "error",
      headers: { authorization: `Bearer ${this.#token}`, ...(body === undefined ? {} : { "content-type": "application/json" }), ...(identity === undefined ? {} : { "idempotency-key": identity }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    if (response.status === 404) { await response.body?.cancel(); this.#unoffered = true; throw new MailNotOffered() }
    const bytes = await readResponseBytes(response, maxBytes)
    if (!response.ok) {
      let code = `cloud_mail_http_${response.status}`
      try { const said = parseJson(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as { error?: { code?: unknown } }; if (typeof said.error?.code === "string") code = `cloud_mail_${said.error.code}` } catch {}
      throw new Error(code)
    }
    const value = parseJson(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("cloud_mail_receipt_invalid")
    return value as Record<string, unknown>
  }
}

const strings = (value: unknown): readonly string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []

/** A letter as the Cloud hands it: words from its text part, or from its html rendered as text where it has none. */
const arrival = (value: unknown): Arrival => {
  const letter = (value ?? {}) as Record<string, unknown>
  if (typeof letter.id !== "string" || typeof letter.from !== "string") throw new Error("cloud_mail_letter_invalid")
  const text = typeof letter.text === "string" && letter.text.trim() !== "" ? letter.text
    : typeof letter.html === "string" ? convert(letter.html, { wordwrap: false, selectors: [{ selector: "a", options: { ignoreHref: false } }, { selector: "img", format: "skip" }] }).slice(0, 262_144) : ""
  const attachments = Array.isArray(letter.attachments) ? letter.attachments.flatMap((item: Record<string, unknown>): Arrival["attachments"][number][] =>
    typeof item?.name === "string" && typeof item.type === "string" && Number.isSafeInteger(item.size)
      ? [{ name: item.name, mediaType: item.type, size: item.size as number, ...(typeof item.content === "string" ? { data: new Uint8Array(Buffer.from(item.content, "base64")) } : {}) }] : []) : []
  return { id: letter.id, from: letter.from, to: strings(letter.to), cc: strings(letter.cc), subject: typeof letter.subject === "string" ? letter.subject : "", text,
    messageId: typeof letter.messageId === "string" ? letter.messageId : "", ...(typeof letter.inReplyTo === "string" ? { inReplyTo: letter.inReplyTo } : {}),
    receivedAt: typeof letter.receivedAt === "string" ? letter.receivedAt : new Date().toISOString(), attachments }
}
