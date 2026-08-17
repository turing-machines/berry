import type { HeadName } from "../../core/names.ts"
import type { JsonValue } from "../../core/json.ts"
import type { Log } from "../../ports/log.ts"
import { SILENT } from "../../ports/log.ts"

/**
 * The stream relay (docs/LIVE.md) — the display's sibling: the
 * machine's plumbing for one head's BYTE STREAMS. A client pushes an
 * input stream and receives item-tagged output chunks; the machine
 * side is the head's OWNER (the live manager), in-process, never a
 * socket. Bytes cross here and die; no chunk is ever a block; the
 * record keeps meaning (the owner lands settled transcripts as
 * ordinary blocks elsewhere).
 *
 * Laws:
 *  - THE DOOR FOLLOWS THE MODALITY: a session exists because the
 *    head's resolved model streams — the owner provisions it; no
 *    spawn flag exists, and a second statement of "this head streams"
 *    would drift against the one in `model/config`.
 *  - One client wire per head, latest wins (the display's reconnect
 *    canon); the CLIENT token is minted here and concealed from the
 *    record the moment it exists (§11.16).
 *  - ATTACH AND DEPART ARE ACTS the owner learns — nothing more: a
 *    departed client does not end anything (the head may stream to
 *    nobody and a returning client resumes watching), and no
 *    application verb rides this wire.
 *  - The wire carries only what the record cannot: bytes and time.
 *    One output chunk is `[1 byte item length][item utf8][bytes]`;
 *    the little JSON around it is lifecycle the owner states
 *    (`ready`, `cut`, `end`) — words never ride it.
 *  - Death withdraws: end() closes the wire stating it.
 */

/** WS close codes on the private range — each states its law. */
export const STREAM_REPLACED = 4408
export const STREAM_ENDED = 4499

/** The client side: an input-stream source and an output-chunk sink. */
export type StreamClientSink = Readonly<{
  /** One output chunk, already framed: `[len][item][bytes]`. */
  chunk(bytes: Uint8Array): void
  control(event: string, data: JsonValue): void
  close(code: number, reason: string): void
}>

/** The owner's side — the head's live manager, in-process. */
export type StreamOwnerSink = Readonly<{
  /** A client wire went live. */
  attached(): void
  /** Input-stream bytes, verbatim. */
  input(bytes: Uint8Array): void
  /** The wire dropped — a fact, not an ending. */
  departed(): void
}>

export type StreamFacts = Readonly<{ connected: boolean; label: string }>

/** The item frame's ONE codec (docs/LIVE.md): [1 byte item length]
 * [item utf8][payload bytes]. Encoded here and decoded by every
 * transport through `unframeOf` below — a transport hand-decoding the
 * same bytes was one spelling change away from silent desync. */
export const frameOf = (item: string, bytes: Uint8Array): Uint8Array => {
  const name = new TextEncoder().encode(item).subarray(0, 255)
  const out = new Uint8Array(1 + name.byteLength + bytes.byteLength)
  out[0] = name.byteLength
  out.set(name, 1)
  out.set(bytes, 1 + name.byteLength)
  return out
}

/** The decode half of the one frame codec — the exact inverse of
 * `frameOf`, stated beside it so the pair cannot drift. */
export const unframeOf = (framed: Uint8Array): Readonly<{ item: string; bytes: Uint8Array }> => {
  const n = framed[0] ?? 0
  return { item: new TextDecoder().decode(framed.subarray(1, 1 + n)), bytes: framed.subarray(1 + n) }
}

export class StreamSession {
  readonly head: HeadName
  readonly label: string
  readonly token: string

  private client: StreamClientSink | undefined
  private owner: StreamOwnerSink | undefined
  private readyData: JsonValue | undefined
  private closed = false
  private readonly log: Log
  private readonly changed: () => void

  constructor(head: HeadName, label: string, token: string, log: Log, changed: () => void = () => undefined) {
    this.head = head
    this.label = label
    this.token = token
    this.log = log
    this.changed = changed
  }

  /** §12.12: the one snapshot every projection derives from. */
  facts(): StreamFacts {
    return { connected: this.client !== undefined, label: this.label }
  }

  /** The owner subscribes once — the session's owner, in-process. */
  bind(owner: StreamOwnerSink): void {
    this.owner = owner
  }

  /** The owner states the wire's physics (rates, formats — whatever
   * its modality needs). Stated to a standing client at once; a later
   * client learns it at attach — the client streams only after
   * `ready`. */
  ready(data: JsonValue): void {
    this.readyData = data
    this.client?.control("ready", data)
  }

  /** A client attaches its streams. Latest wins; the attach fact
   * reaches the owner AFTER the wire stands whole. */
  attachClient(sink: StreamClientSink): (() => void) | undefined {
    if (this.closed) {
      sink.close(STREAM_ENDED, "stream ended")
      return undefined
    }
    this.client?.close(STREAM_REPLACED, "stream client replaced")
    this.client = sink
    if (this.readyData !== undefined) sink.control("ready", this.readyData)
    this.changed()
    this.owner?.attached()
    return () => {
      if (this.client !== sink) return
      this.client = undefined
      this.changed()
      this.owner?.departed()
    }
  }

  /** Input bytes cross verbatim to the owner and die there. */
  fromClient(bytes: Uint8Array): void {
    this.owner?.input(bytes)
  }

  /** One output chunk to the client, framed with its item. */
  chunk(item: string, bytes: Uint8Array): void {
    this.client?.chunk(frameOf(item, bytes))
  }

  /** Lifecycle words the client's clock needs: `cut` and its kin. */
  control(event: string, data: JsonValue): void {
    this.client?.control(event, data)
  }

  end(): void {
    if (this.closed) return
    this.closed = true
    this.client?.control("end", {})
    this.client?.close(STREAM_ENDED, "stream ended")
    this.client = undefined
    this.owner = undefined
    this.log.info("stream ended", { head: this.head })
  }
}

export type StreamParts = Readonly<{
  /** Capability minting is composition's randomness, handed in. */
  mint: () => string
  /** §11.16: the record-plane redactor learns every live token. */
  conceal?: (name: string, token: string) => void
  /** §12.12: lifecycle is evidence the glass may watch. */
  changed?: (head: HeadName) => void
  log?: Log
}>

export class StreamRegister {
  private readonly byHead = new Map<HeadName, StreamSession>()
  private readonly byToken = new Map<string, StreamSession>()
  private readonly parts: StreamParts

  constructor(parts: StreamParts) {
    this.parts = parts
  }

  /** THE ONE ENTRANCE: the owner provisions the one stream of a head
   * — because the head's resolved model streams, never because a flag
   * asked. The path is RELATIVE; the caller absolutizes from the
   * composition-stated door. */
  provision(head: HeadName, label: string): Readonly<{ path: string; session: StreamSession }> {
    this.close(head)
    let token = this.parts.mint()
    while (this.byToken.has(token)) token = this.parts.mint()
    this.parts.conceal?.("stream client token", token)
    const session = new StreamSession(head, label, token, this.parts.log ?? SILENT, () => this.parts.changed?.(head))
    this.byHead.set(head, session)
    this.byToken.set(token, session)
    // §12.12: PROVISIONING IS EVIDENCE — the glass learns the door
    // the moment it exists (a provisioned-but-unannounced door once
    // left a shell staring at nothing while the wire stood ready).
    this.parts.changed?.(head)
    return { path: `/stream/${token}`, session }
  }

  close(head: HeadName): boolean {
    const session = this.byHead.get(head)
    if (session === undefined) return false
    this.byHead.delete(head)
    this.byToken.delete(session.token)
    session.end()
    // §12.12: withdrawal is evidence too — every glass drops the door.
    this.parts.changed?.(head)
    return true
  }

  sessionOf(head: HeadName): StreamSession | undefined {
    return this.byHead.get(head)
  }

  clientSession(token: string): StreamSession | undefined {
    return this.byToken.get(token)
  }
}
