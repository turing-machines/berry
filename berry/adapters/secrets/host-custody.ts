import { randomUUID } from "node:crypto"
import type { KeyCustody } from "../../world/secrets.ts"

/** One question to the host that keeps the data key's custody: wrap or unwrap these bytes for this context. */
export type CustodyRequest = Readonly<{ op: "wrap" | "unwrap"; bytes: string; context: string }>
/** The host's answer: the bytes, or the words of its refusal, which name no key. */
export type CustodyAnswer = Readonly<{ bytes: string } | { refused: string }>
export type CustodyChannel = (request: CustodyRequest) => Promise<CustodyAnswer>

/** How long a host has to answer: the keychain may ask the person to unlock it once. */
const ANSWER_MS = 60_000

/** A process's IPC to the host that launched it, as a custody channel: each question carries a nonce, and only the answer
 * with that nonce settles it. The data key crosses this private channel alone, never an environment, an argument or a
 * file. */
type Ipc = Readonly<{ send?: (message: unknown) => boolean; connected?: boolean; on(event: "message", listener: (message: unknown) => void): unknown; off(event: "message", listener: (message: unknown) => void): unknown }>

export const processChannel = (ipc: Ipc, answerMs: number = ANSWER_MS): CustodyChannel => request => new Promise((resolve, reject) => {
  if (ipc.send === undefined || ipc.connected === false) { reject(new Error("the host that keeps this machine's key custody is not connected")); return }
  const nonce = randomUUID()
  const finish = (settle: () => void): void => { clearTimeout(timer); ipc.off("message", receive); settle() }
  const receive = (message: unknown): void => {
    const held = message as { kind?: unknown; nonce?: unknown; bytes?: unknown; refused?: unknown } | null
    if (held === null || typeof held !== "object" || held.kind !== "custody" || held.nonce !== nonce) return
    if (typeof held.bytes === "string") finish(() => resolve({ bytes: held.bytes as string }))
    else finish(() => resolve({ refused: typeof held.refused === "string" ? held.refused.slice(0, 300) : "the host refused" }))
  }
  const timer = setTimeout(() => finish(() => reject(new Error(`the host kept no answer about this machine's key within ${answerMs / 1000} s`))), answerMs)
  timer.unref?.()
  ipc.on("message", receive)
  if (!ipc.send({ kind: "custody", nonce, ...request })) finish(() => reject(new Error("the host that keeps this machine's key custody did not take the question")))
})

/** Custody by the host the runtime runs under: on Desktop the Electron shell, which seals the data key with the
 * platform keychain (DPAPI, the macOS Keychain, libsecret) and never hands the runtime its own key. A host without a
 * keychain refuses, and the refusal's words are shown where keys are managed: no weaker store stands in for it. */
export class HostKeyCustody implements KeyCustody {
  readonly kind: string
  readonly #channel: CustodyChannel

  constructor(channel: CustodyChannel, kind = "desktop") {
    this.#channel = channel
    this.kind = kind
  }

  /** The custody over this process's IPC to its host. */
  static overProcess(ipc: Ipc, kind = "desktop"): HostKeyCustody { return new HostKeyCustody(processChannel(ipc), kind) }

  async #ask(op: CustodyRequest["op"], bytes: Uint8Array, context: string): Promise<Uint8Array> {
    const answer = await this.#channel({ op, bytes: Buffer.from(bytes).toString("base64"), context })
    if ("refused" in answer) throw new Error(answer.refused)
    return new Uint8Array(Buffer.from(answer.bytes, "base64"))
  }

  wrap(key: Uint8Array, context: string): Promise<Uint8Array> { return this.#ask("wrap", key, context) }
  unwrap(wrapped: Uint8Array, context: string): Promise<Uint8Array> { return this.#ask("unwrap", wrapped, context) }
}
