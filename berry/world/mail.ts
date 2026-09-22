import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { ToolDefinition } from "../model.ts"
import { appendValue, argumentObject, type Tool, type ToolInvocation } from "../processor/invocation.ts"
import type { InputContent } from "../processor/processor.ts"
import { requestId } from "../processor/record.ts"
import { encodeJson, type Json } from "../utils/json.ts"
import { fileMediaType } from "../utils/media.ts"
import type { Files } from "./files.ts"
import type { World } from "./world.ts"

/** The source a letter's input names: the sender stands in `from`. The words are the outside's, never the person's. */
export const MAIL_VIA = "mail"
/** How long one inbox poll may hold before it returns empty, and how long a refused poll rests before the next. */
export const INBOX_WAIT_SECONDS = 55
const REST_MS = 5_000
const REST_BOUND_MS = 60_000
/** Files a letter may carry, together, as the host bounds them. */
export const ATTACHMENT_BYTES = 4 * 1024 * 1024

export type Attachment = Readonly<{ name: string; mediaType: string; data: Uint8Array }>
export type Letter = Readonly<{ to: readonly string[]; cc?: readonly string[]; subject: string; text: string; inReplyTo?: string; attachments?: readonly Attachment[] }>
/** A letter that reached the machine's address, as its host hands it over: files come with their bytes while they fit. */
export type Arrival = Readonly<{
  id: string; from: string; to: readonly string[]; cc: readonly string[]; subject: string; text: string; messageId: string; inReplyTo?: string; receivedAt: string
  attachments: readonly Readonly<{ name: string; mediaType: string; size: number; data?: Uint8Array }>[]
}>

/** The machine's own mail, at the host: its address, its outbox, its inbox and the acknowledgement that retires a letter. */
export interface MailPort {
  address(signal?: AbortSignal): Promise<string>
  /** `identity` is the invocation's: a retried call sends one letter. The receipt names the address it left from. */
  send(letter: Letter, identity: string, signal?: AbortSignal): Promise<Readonly<{ from: string }>>
  inbox(waitSeconds: number, signal?: AbortSignal): Promise<readonly Arrival[]>
  ack(ids: readonly string[], signal?: AbortSignal): Promise<void>
}

/** The host offers no address: the port is asked nothing more, and the inbox loop ends. */
export class MailNotOffered extends Error {
  constructor() { super("mail is not offered on this machine: it has no address") }
}

const ADDRESS = "^[^\\s@<>,]+@[^\\s@<>,]+\\.[^\\s@<>,]+$"
const RECIPIENTS: Json = { type: "array", minItems: 1, maxItems: 10, items: { type: "string", pattern: ADDRESS, maxLength: 320 } }
const FIELDS = {
  to: { ...RECIPIENTS, description: "send: the recipients, one to ten addresses" },
  cc: { ...RECIPIENTS, description: "send: addresses that receive a copy" },
  subject: { type: "string", maxLength: 500, description: "send: the subject line" },
  text: { type: "string", maxLength: 262144, description: "send: the letter, plain text in the recipient's language" },
  inReplyTo: { type: "string", pattern: "^<[^\\s<>]{1,900}>$", description: "send: the messageId of the letter this answers, so the thread holds" },
  attachments: { type: "array", maxItems: 10, description: "send: files of the workspace to attach, 4 MiB together", items: { type: "object", additionalProperties: false, required: ["path"], properties: { path: { type: "string", minLength: 1, maxLength: 1024, description: "the file's workspace path" }, name: { type: "string", minLength: 1, maxLength: 200, description: "the name the recipient sees; the path's own by default" } } } },
} as const satisfies Readonly<Record<string, Json>>
type Field = keyof typeof FIELDS
const variant = (op: string, required: readonly Field[], optional: readonly Field[] = []): Json => ({
  type: "object", additionalProperties: false, required: ["op", ...required],
  properties: { op: { const: op }, ...Object.fromEntries([...required, ...optional].map(field => [field, FIELDS[field]])) },
})

export const MAIL_DEFINITION: ToolDefinition = Object.freeze({
  name: "mail",
  description: "This machine's own email address. {op:\"address\"} tells it: give it wherever a sign-up, a booking or a person needs an address that reaches this machine, never the person's own address. {op:\"send\", to:[\"shop@example.com\"], subject:\"Re: Order 4321\", text:\"...\"} sends a plain-text letter from that address, with cc, inReplyTo (the messageId of the letter answered) and attachments (files of the workspace by path) when needed; the receipt names the address the letter left from and is not its delivery. A letter that arrives at the address reaches the chat as a message whose origin is mail, and the chat brings it to the work it concerns; nothing here reads the inbox.",
  parameters: {
    type: "object", required: ["op"], additionalProperties: false,
    properties: { op: { enum: ["address", "send"] }, ...FIELDS },
    oneOf: [variant("address", []), variant("send", ["to", "subject", "text"], ["cc", "inReplyTo", "attachments"])],
  },
})

/** The tool stands on every machine, so the seed compiles everywhere; without a port it refuses, and the seed program
 * that names it is withheld, so the model is not offered a road that ends at once. */
export class MailTool implements Tool {
  readonly definition = MAIL_DEFINITION
  readonly #port: MailPort | undefined
  readonly #files: Pick<Files, "read"> | undefined
  constructor(port: MailPort | undefined, files?: Pick<Files, "read">) { this.#port = port; this.#files = files }

  async execute(memory: Memory, invocation: ToolInvocation, signal?: AbortSignal): Promise<Address> {
    signal?.throwIfAborted()
    const args = argumentObject(memory, invocation.argument, this.definition)
    if (this.#port === undefined) throw new MailNotOffered()
    if (args["op"] === "address") return appendValue(memory, { address: await this.#port.address(signal) })
    const strings = (value: Json | undefined): readonly string[] | undefined => Array.isArray(value) ? value.map(String) : undefined
    const attachments: Attachment[] = []
    let bytes = 0
    for (const item of Array.isArray(args["attachments"]) ? args["attachments"] : []) {
      const { path, name } = item as Readonly<{ path: string; name?: string }>
      const value = this.#files === undefined ? undefined : await this.#files.read(path)
      if (value === undefined || value.kind !== "file") throw new Error(`mail attachment is not a file of the workspace: ${path}`)
      bytes += value.size
      if (bytes > ATTACHMENT_BYTES) throw new Error(`mail attachments exceed ${ATTACHMENT_BYTES} bytes together`)
      const data = await value.read()
      attachments.push({ name: name ?? path.split("/").at(-1)!, mediaType: fileMediaType(data, path), data })
    }
    const letter: Letter = { to: strings(args["to"])!, subject: String(args["subject"]), text: String(args["text"]),
      ...(strings(args["cc"]) === undefined ? {} : { cc: strings(args["cc"])! }), ...(typeof args["inReplyTo"] === "string" ? { inReplyTo: args["inReplyTo"] } : {}), ...(attachments.length ? { attachments } : {}) }
    const receipt = await this.#port.send(letter, requestId(invocation.request, invocation.slot), signal)
    return appendValue(memory, { sent: true, from: receipt.from, to: letter.to, subject: letter.subject, ...(attachments.length ? { attachments: attachments.map(attachment => attachment.name) } : {}) })
  }
}

/** A letter as the record holds it: one JSON part the model reads, and each attachment's bytes as a named data part. */
export const arrivalContent = (arrival: Arrival): InputContent => [
  { kind: "data", mediaType: "application/json", name: "mail.json", data: encodeJson({ mail: {
    id: arrival.id, from: arrival.from, to: arrival.to, cc: arrival.cc, subject: arrival.subject, text: arrival.text, messageId: arrival.messageId,
    ...(arrival.inReplyTo === undefined ? {} : { inReplyTo: arrival.inReplyTo }), receivedAt: arrival.receivedAt,
    attachments: arrival.attachments.map(attachment => ({ name: attachment.name, mediaType: attachment.mediaType, size: attachment.size, attached: attachment.data !== undefined })),
  } }) },
  ...arrival.attachments.flatMap((attachment): InputContent[number][] => attachment.data === undefined ? [] : [{ kind: "data", data: attachment.data, mediaType: attachment.mediaType, name: attachment.name }]),
]

/** The machine's subscription to its inbox: one bounded poll at a time, each letter accepted as input of the root
 * line with the sender as its origin, then acknowledged, so a letter lands at least once and rests with the host
 * until it has. A refused poll rests and asks again; a host that offers no address ends the subscription. */
export class MailInbox {
  readonly #world: () => World
  readonly #port: MailPort
  readonly #log: Readonly<{ info(message: string, data?: unknown): void; warn(message: string, data?: unknown): void }>
  readonly #stop = new AbortController()
  #loop: Promise<void> | undefined

  constructor(world: () => World, port: MailPort, log: Readonly<{ info(message: string, data?: unknown): void; warn(message: string, data?: unknown): void }>) {
    this.#world = world; this.#port = port; this.#log = log
  }

  get active(): boolean { return this.#loop !== undefined && !this.#stop.signal.aborted }

  start(): void {
    if (this.#loop !== undefined || this.#stop.signal.aborted) throw new Error("mail inbox already started or closed")
    this.#loop = this.#run()
  }

  async close(): Promise<void> { this.#stop.abort(); await this.#loop }

  async #run(): Promise<void> {
    const signal = this.#stop.signal
    let rest = REST_MS
    while (!signal.aborted) {
      try {
        const arrivals = await this.#port.inbox(INBOX_WAIT_SECONDS, signal)
        rest = REST_MS
        for (const arrival of arrivals) {
          if (signal.aborted) return
          await this.#world().accept(arrivalContent(arrival), { origin: { via: MAIL_VIA, from: arrival.from } })
          await this.#port.ack([arrival.id], signal)
          this.#log.info("mail.arrived", { id: arrival.id, from: arrival.from, subject: arrival.subject.slice(0, 120), attachments: arrival.attachments.length })
        }
      } catch (error) {
        if (signal.aborted) return
        if (error instanceof MailNotOffered) { this.#log.info("mail.unoffered"); return }
        this.#log.warn("mail.inbox.failed", { said: (error instanceof Error ? error.message : String(error)).slice(0, 300), rest })
        await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, rest)
          timer.unref()
          signal.addEventListener("abort", () => { clearTimeout(timer); resolve() }, { once: true })
        })
        rest = Math.min(REST_BOUND_MS, rest * 2)
      }
    }
  }
}
