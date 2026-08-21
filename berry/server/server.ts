import { createReadStream, realpathSync, statSync } from "node:fs"
import { createServer } from "node:http"
import { PassThrough } from "node:stream"
import type { IncomingMessage, Server, ServerResponse } from "node:http"
import { join, sep } from "node:path"
import { WebSocketServer } from "ws"
import type { WebSocket } from "ws"
import type { Block, Body, Content, Draft } from "../tape/block.ts"
import { TRACE_KINDS, contentOfBody, draftOf, idOf, plainSegment, recordOfContent } from "../tape/block.ts"
import type { Hash } from "../tape/hash.ts"
import type { BlockReader } from "../tape/closure.ts"
import { reach, rootsOf, tapeEdges } from "../tape/closure.ts"
import type { Json } from "../tape/hash.ts"
import { isCanonicalAddress, isJsonRecord } from "../tape/hash.ts"
import type { BlobStore } from "../tape/blob-store.ts"
import { TOMBSTONE } from "../tape/blob-store.ts"
import type { Processor } from "../processor/processor.ts"
import type { StreamEvent } from "../model/model.ts"
import { messageOf } from "../processor/handler.ts"
import { projectRegisters } from "../processor/registers.ts"
import { namesOf } from "../processor/resolve.ts"
import type { Port } from "../world/port.ts"
import type { Signature } from "../tape/sign.ts"
import { isKeyName, signatureOf, verifySignature } from "../tape/sign.ts"
import type { Roster } from "../world/peer.ts"
import { mountRoster, senderOf } from "../world/peer.ts"
import type { Computer } from "../world/computer.ts"
import { DISK_REGISTER, partitionOf, checkoutAttachments } from "../world/disk.ts"
import { attachedThreads, boundariesOf, contextRecords, imageContent, processOf, processTable, spawnOf } from "../monitor/monitor.ts"
import { compile } from "../processor/compile.ts"
import { resolve } from "../processor/resolve.ts"
import type { WatchableTape } from "../tape/watch.ts"
import type { BlobReceipt, MailPage, Notification, StateView, TracePage, WireStreamEvent, WireBlock } from "./wire.ts"
import { HEARTBEAT_MS, BUNDLE_TYPE, mediaTypeOfPath } from "./wire.ts"
import { bundleOf, openBundle } from "../tape/bundle.ts"
import { logOf } from "../infra/log.ts"

const log = logOf("server")

/**
 * The endpoint (§8): plain JSON HTTP for every read and write, one WebSocket
 * for notifications. Notifications carry no data — a write commits and the client
 * re-reads its endpoints. Nobody steps the machine from here: a port write
 * enqueues, and the tape's own activation drains the processor.
 */

export type ServerDeps = Readonly<{
  /** The machine, read: state, busyness, the decoded reader. The endpoint
   * never steps and never wakes — the processor takes its look from the
   * tape's own append by construction; the endpoint writes through the port. */
  processor: Processor
  port: Port
  tape: WatchableTape
  /** The blob store (§3): payloads beside the tape, served by descriptor. */
  bytes: BlobStore
  model: string
  /** The record line (§5.13): the machine's identity, assigned at first
   * power-on — the peer key's public half already carries exactly this
   * lifetime. */
  machineId: string
  /** Extra allowed Origin values beside loopback; native clients send none. */
  origins?: readonly string[]
  /** The roster (world/peer.ts), read LIVE: a signed bundle commits only
   * under a name it holds, and the `peers` partition re-commits as the
   * endpoint places. */
  roster?: () => Roster
  /** The most bytes one streamed payload may carry (default 1 GiB). */
  blobCap?: number
  /** The computer's input side: when configured, an input's attached
   * payloads COMMIT in the workspace as they deliver — an attachment IS a
   * workspace file from the moment it arrives (a live model reached for
   * an attached video by its name on pure instinct and met "No such
   * file": the manual files road asked it to remember a tool call no
   * instinct carries). */
  computer?: Pick<Computer, "writeFile">
  /** The partition's directory: when set, GET /file serves a workspace
   * file by its `disk/…` path — the very notation the model's prose
   * and `load` both walk (a live model drew markdown over workspace
   * paths, and the paths were TRUE — the endpoint grew to serve them). */
  disk?: string
  /** THE TRANSIENT (model/model.ts): the models' watch fanned out — the
   * endpoint forwards a pass in flight to whoever reads GET /stream,
   * timestamped with the tip the cycle stands on; unconfigured, the endpoint has
   * nothing transient to show. */
  stream?: Readonly<{ subscribe: (listener: (event: StreamEvent) => void) => () => void }>
}>

/** The one Range reading (single range): undefined = whole body,
 * "unsatisfiable" = answer 416 — the blob endpoint and the file endpoint stream
 * through the same law. */
const rangeOf = (header: string | undefined, size: number): Readonly<{ start: number; end: number }> | "unsatisfiable" | undefined => {
  const asked = /^bytes=(\d*)-(\d*)$/.exec(header ?? "")
  if (asked === null) return undefined
  const [, fromRaw, toRaw] = asked
  let start = 0
  let end = size
  if (fromRaw === "" && toRaw !== "") start = Math.max(0, size - Number(toRaw))
  else {
    start = Number(fromRaw === "" ? 0 : fromRaw)
    end = toRaw === "" ? size : Math.min(size, Number(toRaw) + 1)
  }
  return start >= size || start >= end ? "unsatisfiable" : { start, end }
}

/** The one streaming of a byte body through the endpoint — the blob endpoint and
 * the file endpoint answer through here: a Range answers 206 (416 when
 * unsatisfiable), no Range answers 200 whole, and the body streams
 * under backpressure. `headers` carries what the two endpoints write
 * differently (the media type, the cache law). */
const streamBody = async (
  req: IncomingMessage,
  res: ServerResponse,
  size: number,
  headers: Readonly<{ [name: string]: string }>,
  chunksOf: (start: number, end: number) => AsyncIterable<Uint8Array>,
): Promise<void> => {
  const shared = { ...headers, "accept-ranges": "bytes", "access-control-allow-origin": "*" }
  const asked = rangeOf(req.headers["range"], size)
  if (asked === "unsatisfiable") {
    res.writeHead(416, { ...shared, "content-range": `bytes */${size}` })
    res.end()
    return
  }
  const { start, end } = asked ?? { start: 0, end: size }
  if (asked === undefined) res.writeHead(200, { ...shared, "content-length": size })
  else res.writeHead(206, { ...shared, "content-length": end - start, "content-range": `bytes ${start}-${end - 1}/${size}` })
  for await (const chunk of chunksOf(start, end)) {
    if (!res.write(chunk)) await new Promise((drained) => res.once("drain", drained))
  }
  res.end()
}

/** A served file must BE a file and STAND inside the partition even
 * through symlinks — a program-made link pointing out of the workspace must
 * not turn the file endpoint into a window on the host. */
const fileInside = (disk: string, segments: readonly string[]): Readonly<{ path: string; size: number }> | undefined => {
  try {
    const real = realpathSync(join(disk, ...segments))
    if (!real.startsWith(realpathSync(disk) + sep)) return undefined
    const held = statSync(real)
    return held.isFile() ? { path: real, size: held.size } : undefined
  } catch {
    return undefined
  }
}

const loopback = (origin: string): boolean => {
  try {
    const url = new URL(origin)
    return url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]" || url.hostname === "::1"
  } catch {
    return false
  }
}

// berry://app passes structurally: no web page can bear a custom-scheme
// origin — only the desktop shell speaks it (§8: the port is the trust boundary)
const originAllowed = (origin: string | undefined, extra: readonly string[]): boolean =>
  origin === undefined || origin === "berry://app" || loopback(origin) || extra.includes(origin)

const answer = (res: ServerResponse, status: number, body: unknown): void => {
  const text = JSON.stringify(body)
  res.writeHead(status, { "content-type": "application/json", "access-control-allow-origin": "*" })
  res.end(text)
}

const fault = (res: ServerResponse, status: number, code: string, hint?: string): void =>
  answer(res, status, { fault: { code, ...(hint === undefined ? {} : { hint }) } })

const readRaw = (req: IncomingMessage, cap: number): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on("data", (chunk: Buffer) => {
      size += chunk.length
      if (size > cap) reject(new Error(`body over ${cap} bytes`))
      else chunks.push(chunk)
    })
    req.on("end", () => resolve(Buffer.concat(chunks)))
    req.on("error", reject)
  })

const jsonOf = (raw: Buffer): Json => {
  try {
    return JSON.parse(raw.toString("utf8") || "{}") as Json
  } catch {
    throw new Error("body is not JSON")
  }
}

/** The mail record's reader: a stored data record whose json part
 * carries { mail: { to, from, bundle } } — a message a relay holds. */
const mailOf = (body: Body): Readonly<{ to: string; from: string; bundle: Hash }> | undefined => {
  if (body.kind !== "data") return undefined
  const held = recordOfContent(body.content)?.["mail"]
  if (!isJsonRecord(held)) return undefined
  const to = held["to"]
  const from = held["from"]
  const bundle = held["bundle"]
  return typeof to === "string" && typeof from === "string" && isCanonicalAddress(bundle) ? { to, from, bundle } : undefined
}

/** The one cap over a JSON body — both record endpoints read it. */
const JSON_CAP = 1_000_000

export const serve = (deps: ServerDeps): Server => {
  const { processor, port, tape, bytes, model } = deps
  const extra = deps.origins ?? []
  const roster: () => Roster = deps.roster ?? (() => ({}))
  /** The most bytes one streamed payload may carry — the blob endpoint and the
   * commit verb read one cap. */
  const blobCap = deps.blobCap ?? 1_073_741_824
  const sockets = new Set<WebSocket>()

  const broadcast = (notification: Notification): void => {
    const text = JSON.stringify(notification)
    for (const socket of sockets) if (socket.readyState === socket.OPEN) socket.send(text)
  }

  // THE TAPE ACTIVATES the wire too: every committed write notifies the
  // clients off the append itself — the processor takes its look from the
  // same write by construction; the endpoint never steps and never wakes
  tape.watch((hash) => broadcast({ kind: "tape", tip: hash as string }))

  /** THE ATTACHMENT LAW at the endpoint (world/disk.ts), and its second
   * half: whoever writes the workspace REMOUNTS it. The endpoint places an input's
   * named blocks in the workspace and then re-commits the partition's
   * closure and moves the `disk` register itself — BEFORE the input wakes
   * the machine — so the model's very first tool call resolves the new
   * path (a live model's deliver of a just-attached video read
   * deliver_block_unknown against a stale workspace, then load read
   * name_unknown once, and it gave up). An unchanged partition appends
   * nothing; an endpoint without a partition places without remounting. */
  const checkoutAndRemount = (read: BlockReader, inputs: readonly Content[]): void => {
    if (deps.computer === undefined) return
    for (const content of inputs) {
      try {
        checkoutAttachments(read, bytes, deps.computer, content)
      } catch (error) {
        log.warn("attachment_not_placed", { hint: String(error).slice(0, 120) })
      }
    }
    if (deps.disk === undefined) return
    const { root, drafts: partition } = partitionOf(deps.disk, bytes)
    port.commit(partition)
    processor.writeRegisters([{ name: DISK_REGISTER, block: root }])
    // …and the roster partition, as the file stands now
    if (deps.roster !== undefined) mountRoster(processor, port, roster())
  }

  /** THE PRICE OF A WRITE IS A RELATION (§8), one statement for the commit
   * verb and the mailbox: a signed root is admitted under a name the
   * roster holds and a signature that verifies over the root's address —
   * anything else is the refusal, and only the log sees it (a refusal
   * leaves no tape record). */
  const refusalOf = (signed: Signature): Readonly<{ code: string; hint: string }> | undefined => {
    if (roster()[signed.key] === undefined) {
      log.warn("peer_unknown", { peer: signed.key.slice(0, 24) })
      return { code: "peer_unknown", hint: "this endpoint knows no such machine — the roster (peers.json beside the tape) lists the names it admits" }
    }
    if (!verifySignature(signed)) {
      log.warn("peer_signature_invalid", { peer: signed.key.slice(0, 24) })
      return { code: "peer_signature_invalid", hint: "the signature does not cover the root's address — sign the root you send" }
    }
    return undefined
  }

  /** A closed trace takes no input (§8) — the endpoint's one diagnostic of the
   * port's law, given before anything commits or places. */
  const closed = (res: ServerResponse): boolean => {
    if (processor.state().chain.status === "open") return false
    fault(res, 409, "machine_closed", "the trace stays readable but takes no input")
    return true
  }

  const stateView = (): StateView => {
    const { bindings, control, mask } = projectRegisters(processor.state().registers)
    return { bindings, config: { ...control, ...(mask === undefined ? {} : { tools: mask }) } }
  }

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (!originAllowed(req.headers.origin, extra)) {
      log.warn("origin_forbidden", { origin: req.headers.origin }) // a refusal leaves no tape record — only the log sees it
      fault(res, 403, "origin_forbidden", "the endpoint serves loopback origins and BERRY_ORIGINS; native clients send no Origin")
      return
    }
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET, POST, OPTIONS",
        "access-control-allow-headers": "content-type",
      })
      res.end()
      return
    }
    const url = new URL(req.url ?? "/", "http://endpoint")
    const route = `${req.method} ${url.pathname}`
    log.trace(route)

    if (route === "GET /trace") {
      const state = processor.state()
      const trace: WireBlock[] = []
      // the descriptors the trace references ride the page (§3): the feed
      // draws an attachment's kind and size with no second fetch, while
      // the payloads stay behind GET /blob
      const descriptors = new Map<string, WireBlock>()
      for (const hash of tape.scan()) {
        const block = processor.read(hash)
        if (block === undefined || !TRACE_KINDS.includes(block.body.kind)) continue
        trace.push(block)
        for (const part of contentOfBody(block.body)) {
          if (part.kind !== "block" || descriptors.has(part.block as string)) continue
          const referenced = processor.read(part.block)
          if (referenced !== undefined && referenced.body.kind === "bytes") descriptors.set(part.block as string, referenced)
        }
      }
      answer(res, 200, {
        model,
        machineId: deps.machineId,
        status: state.chain.status,
        ...(state.chain.tip === undefined ? {} : { tip: state.chain.tip as string }),
        trace,
        queue: state.chain.inputQueue.map((held) => held as string),
        busy: processor.busy(state),
        state: stateView(),
        // the process table rides the same fold moment as the page — one
        // coherent frame at one tip (§13: the DSD repainted its whole screen)
        processes: processTable(processor.read, tape.scan(), state.registers),
        names: Object.fromEntries(namesOf(processor.read, state.registers)),
        boundaries: Object.fromEntries([...boundariesOf(processor.read, tape.scan())].map(([id, held]) => [id as string, held])),
        descriptors: [...descriptors.values()],
      } satisfies TracePage)
      return
    }

    if (route === "GET /compile") {
      // THE SIGHT: what a context sees when it next runs — served by the
      // one compiler (§12.3: compilation is byte-identical), never
      // approximated by a client (a glass approximation would be a second
      // truth). Bare, the register file's own context; ?process=, a saved
      // image's — the same chain projected by that image's stable spawn,
      // with its system and after plus the shared bindings and mask (§13).
      const state = processor.state()
      const written = url.searchParams.get("process")
      let registers = state.registers
      let selected: ReadonlySet<Hash>
      if (written !== null) {
        const target = resolve(processor.read, state.registers, written, () => tape.scan())
        const held = target === undefined ? undefined : processor.read(target)
        const image = held === undefined ? undefined : processOf(held.body)
        if (image === undefined) {
          fault(res, 404, "process_invalid", "a process record is stored data with { process: { system, after, spawn? } }")
          return
        }
        registers = {
          ...(image.system === undefined ? {} : { system: image.system }),
          ...(state.registers.model === undefined ? {} : { model: state.registers.model }),
          ...(image.after === undefined ? {} : { after: image.after }),
          ...(state.registers.tools === undefined ? {} : { tools: state.registers.tools }),
          bindings: state.registers.bindings,
        }
        const spawn = spawnOf(processor.read, image.after, image.spawn)
        selected = contextRecords(processor.read, state.chain, spawn === undefined ? {} : { spawn }, registers.after)
      } else {
        selected = contextRecords(processor.read, state.chain, undefined, registers.after)
      }
      answer(res, 200, compile(processor.read, state.chain, registers, selected) as unknown as Json)
      return
    }

    if (route === "POST /post") {
      // THE OPERATOR'S POST (§13): mail a note into a suspended image —
      // the port's twin of the monitor's send, from the operator's hand.
      // The successor commits quiet (stored data, world provenance), then
      // ONE input names the act ({ posted, process }): the chain names
      // the supersession, the table follows it, and the machine wakes —
      // an input and an interrupt are one thing (§1), no exceptions.
      // Delivery stays the switch-in's act, exactly as for the model's send.
      if (closed(res)) return
      const body = jsonOf(await readRaw(req, JSON_CAP))
      const held = isJsonRecord(body) ? body : {}
      const to = typeof held["to"] === "string" ? held["to"] : undefined
      const note = typeof held["input"] === "string" ? held["input"] : undefined
      if (to === undefined || note === undefined || note === "") {
        fault(res, 400, "post_invalid", 'POST /post takes { to: "process address or name", input: "the note" }')
        return
      }
      const state = processor.state()
      const target = resolve(processor.read, state.registers, to, () => tape.scan())
      const block = target === undefined ? undefined : processor.read(target)
      const image = block === undefined ? undefined : processOf(block.body)
      if (target === undefined || image === undefined) {
        fault(res, 404, "process_invalid", "a process record is stored data with { process: { system, after, spawn? } }")
        return
      }
      // A RUNNING target takes delivery NOW (§13): an attached thread
      // never switches in, so its mailbox would be a dead letter — the
      // note enters its queue as a tagged input, drawn on its next turn
      const running = spawnOf(processor.read, image.after, image.spawn)
      if (running !== undefined && attachedThreads(processor.read, tape.scan()).some((held) => held.spawn === running && !held.ended)) {
        port.deliver(note, "world", running)
        answer(res, 202, { delivered: running as string })
        return
      }
      const successor = port.put(imageContent({ ...image, mail: [...(image.mail ?? []), note] }))
      port.deliver([{ kind: "json", value: { posted: target as string, process: successor as string } }])
      answer(res, 202, { posted: target as string, process: successor as string, mail: (image.mail?.length ?? 0) + 1 })
      return
    }

    if (route === "POST /closure") {
      // THE ONE COMMITTING VERB (§8): the body is a BUNDLE (tape/bundle.ts) —
      // record lines in commit order, leaves before roots, an empty line,
      // then the payloads the sender's blob store held, each led by its
      // address — ONE closure, one root (tape/closure.ts rootsOf). The
      // local world commits its stored material (world provenance; its
      // WORDS ride POST /send, where the port writes their predecessor); a
      // PEER'S bundle is rooted in THE SIGNED ROOT — the one signature
      // value (tape/sign.ts) over the root's address, by a known key — and
      // commits verbatim beneath it: data and descriptors with their own
      // provenance (the same bytes, the same address on every machine),
      // its words wearing `process`. What nobody may commit is a trace
      // record: an output or result enters only through its own tool call.
      // The blob store writes FIRST (every payload streams, hash-verified), the
      // records commit after, whole or not at all.
      let bundle
      try {
        bundle = await openBundle(req as AsyncIterable<Uint8Array>, JSON_CAP)
      } catch (error) {
        fault(res, 400, "bundle_undecodable", `${messageOf(error).slice(0, 200)} — POST /closure takes a bundle: record lines (leaves before roots), an empty line, then payloads led by their addresses; nothing committed`)
        return
      }
      const drafts: Draft[] = [...bundle.records]
      // ONE closure: one root — the record nothing else in the bundle names
      const roots = rootsOf(drafts)
      if (roots.length !== 1) {
        fault(res, 400, "closure_invalid", `a bundle is one closure with one root — records #${roots.join(", #")} stand apart; nothing committed`)
        return
      }
      const top = drafts[roots[0] as number] as Draft
      const signed = signatureOf(top.body)
      const refused = signed === undefined ? undefined : refusalOf(signed)
      if (refused !== undefined) {
        fault(res, 403, refused.code, refused.hint)
        return
      }
      // the bundle's own records read beside the tape's: the attachment
      // law reads a tree's leaves that commit in this very bundle
      const committing = new Map<string, Block>()
      const readAny: BlockReader = (hash) => committing.get(hash as string) ?? processor.read(hash)
      for (const [index, draft] of drafts.entries()) {
        const kind = draft.body.kind
        if (kind === "output" || kind === "result") {
          fault(res, 400, "closure_forbidden", `record #${index}: a trace record enters only through its own tool call — nothing committed`)
          return
        }
        if (signed === undefined) {
          // the predecessor is written by whoever is NOT here: a peer's message
          // leads with the tip it saw; the local world's causal past IS the
          // tape's tip, so its words enter through the port's composer
          if (kind === "input") {
            fault(res, 400, "closure_forbidden", `record #${index}: the local world's words enter through POST /send — the port writes their predecessor; a peer's messages ride a bundle signed at its root — nothing committed`)
            return
          }
          if (draft.provenance !== "world") {
            fault(res, 400, "closure_forbidden", `record #${index}: the local world commits world provenance — a peer's records ride a bundle signed at its root — nothing committed`)
            return
          }
        } else if (kind === "input") {
          if (draft.provenance !== "process") {
            fault(res, 400, "closure_forbidden", `record #${index}: a peer's messages wear process provenance — the trace says an external machine spoke — nothing committed`)
            return
          }
          // a peer's message NAMES ITS SENDER (world/peer.ts): the leading
          // json part writes the very key that signed the root — the
          // compile carries content, never provenance, so the name the
          // model and the client read is the name the endpoint verified
          if (senderOf(draft.body) !== signed.key) {
            fault(res, 400, "closure_forbidden", `record #${index}: a peer's message names its sender — its content leads with { peer: <the signing key> } — nothing committed`)
            return
          }
        }
        // leaves before roots, enforced: every tape edge points at what
        // stands — so a message's PREDECESSOR (its lead) is a block that stands,
        // and order rides in the record itself: the second word cannot
        // commit before the first it leads with
        for (const parent of tapeEdges(draft)) {
          if (!committing.has(parent as string) && processor.read(parent) === undefined) {
            fault(res, 400, "closure_broken", `record #${index} references ${parent} which neither stands nor commits earlier — nothing committed`)
            return
          }
        }
        committing.set(idOf(draft) as string, { id: idOf(draft), ...draft })
      }
      if (drafts.some((draft) => draft.body.kind === "input") && closed(res)) return
      // THE BLOB STORE WRITES FIRST (§3): every payload the bundle carries streams
      // under the one address law — the descriptor claims, the bytes
      // decide, and they must agree — before any record commits; a payload
      // past the cap or off its address refuses the bundle whole (what
      // streamed stands on the blob store under its own true address, harmless)
      try {
        for await (const payload of bundle.payloads()) {
          if (payload.size > blobCap) {
            fault(res, 413, "blob_over_cap", `payload ${payload.blob} claims ${payload.size} bytes; the blob store's cap is ${blobCap} — nothing committed`)
            return
          }
          const hashed = await bytes.writeStream(payload.bytes)
          if (hashed !== payload.blob) {
            fault(res, 400, "bundle_undecodable", `payload ${payload.blob} streamed as ${hashed} — the bytes are not the descriptor's; nothing committed`)
            return
          }
        }
      } catch (error) {
        fault(res, 400, "bundle_undecodable", `${messageOf(error).slice(0, 200)} — nothing committed`)
        return
      }
      // a peer's message places its named blocks in the workspace and the
      // workspace remounts BEFORE the message wakes the machine — the attachment
      // law, whichever endpoint the input came through
      checkoutAndRemount(readAny, drafts.flatMap((draft) => (draft.body.kind === "input" ? [draft.body.content] : [])))
      // a repeat of a committed bundle is the same records: the tape collapses
      // identical content, so delivery is idempotent with no ledger at the endpoint
      const committed = port.commit(drafts)
      log.info("closure_committed", { records: committed.length, ...(signed === undefined ? {} : { peer: true }) })
      answer(res, 201, { committed: committed.map((block) => block.id as string) })
      return
    }

    if (route === "POST /mail") {
      // THE MAILBOX (§8, the symmetric link): a bundle left for a machine
      // behind a wall. This endpoint is a RELAY: it holds the message's bytes
      // on its blob store and a quiet mail record on its tape — the machine
      // itself never wakes, reads nothing into a context, commits no word
      // — and the recipient pulls it through the socket it opened. The
      // price of a write is a relation: the sender's root is SIGNED by a
      // key this roster knows, and mail is held only for names it knows.
      const to = url.searchParams.get("to") ?? ""
      if (!isKeyName(to)) {
        fault(res, 400, "mail_invalid", "POST /mail?to=<ed25519:…> with a bundle body — a message for the machine of that name")
        return
      }
      if (roster()[to] === undefined) {
        fault(res, 403, "mail_refused", "this endpoint holds mail only for machines it knows — the roster (peers.json) lists them")
        return
      }
      // the body streams onto the blob store as it is parsed: one stream, two
      // readers — the record region decodes (the signed root is the last
      // line of it) while every byte flows to the blob store
      const parse = new PassThrough()
      const pipe = new PassThrough()
      req.pipe(parse)
      req.pipe(pipe)
      let size = 0
      const counted = async function* (): AsyncIterable<Uint8Array> {
        for await (const chunk of pipe) {
          size += (chunk as Buffer).length
          yield new Uint8Array(chunk as Buffer)
        }
      }
      const streamed = bytes.writeStream(counted())
      streamed.catch(() => undefined) // a torn stream is answered below, never unhandled
      const refuse = async (status: number, code: string, hint: string): Promise<void> => {
        // the request drains to nowhere (the socket stays up to carry the
        // answer), both readers tear, the torn stream leaves no half-payload
        req.unpipe()
        req.resume()
        parse.destroy()
        pipe.destroy(new Error(code))
        await streamed.catch(() => undefined)
        fault(res, status, code, hint)
      }
      let bundle
      try {
        bundle = await openBundle(parse as AsyncIterable<Uint8Array>, JSON_CAP)
      } catch (error) {
        await refuse(400, "bundle_undecodable", `${messageOf(error).slice(0, 200)} — a message is a bundle; nothing held`)
        return
      }
      const roots = rootsOf(bundle.records)
      const top = roots.length === 1 ? bundle.records[roots[0] as number] : undefined
      const signed = top === undefined ? undefined : signatureOf(top.body)
      if (signed === undefined) {
        await refuse(403, "mail_unsigned", "a message is a bundle signed at its root — sign the root you leave")
        return
      }
      const refused = refusalOf(signed)
      if (refused !== undefined) {
        await refuse(403, refused.code, refused.hint)
        return
      }
      // the rest of the message flows through: the payloads are the
      // recipient's to verify — this endpoint keeps the bytes as they came
      try {
        for await (const payload of bundle.payloads()) for await (const _chunk of payload.bytes) void _chunk
      } catch (error) {
        await refuse(400, "bundle_undecodable", `${messageOf(error).slice(0, 200)} — nothing held`)
        return
      }
      let key: Hash
      try {
        key = await streamed
      } catch (error) {
        fault(res, 400, "mail_torn", `the message's bytes did not arrive whole: ${messageOf(error).slice(0, 120)}`)
        return
      }
      const descriptor = draftOf({ kind: "bytes", blob: key, mediaType: BUNDLE_TYPE, size }, "world")
      const message = draftOf(
        {
          kind: "data",
          content: [
            { kind: "json", value: { mail: { to, from: signed.key, bundle: idOf(descriptor) as string } } },
            { kind: "block", block: idOf(descriptor) },
          ],
        },
        "world",
      )
      port.commit([descriptor, message]) // quiet: the relay's machine never wakes
      log.info("mail_held", { to: to.slice(0, 24), from: signed.key.slice(0, 24), size })
      answer(res, 201, { mail: idOf(message) as string, bundle: idOf(descriptor) as string, size })
      return
    }

    if (route === "GET /mail") {
      // the mail held for one machine, in tape order — the recipient
      // pulls each bundle by its descriptor through the blob endpoint; `after`
      // names the last message it read
      const to = url.searchParams.get("to") ?? ""
      const after = url.searchParams.get("after") ?? undefined
      if (!isKeyName(to)) {
        fault(res, 400, "mail_invalid", "GET /mail?to=<ed25519:…>[&after=<mail id>] — the messages held for that machine")
        return
      }
      const mail: { id: string; from: string; bundle: string; size: number }[] = []
      let past = after === undefined
      for (const hash of tape.scan()) {
        if (!past) {
          if ((hash as string) === after) past = true
          continue
        }
        const block = processor.read(hash)
        if (block === undefined) continue
        const held = mailOf(block.body)
        if (held === undefined || held.to !== to) continue
        const descriptor = processor.read(held.bundle)
        mail.push({ id: block.id as string, from: held.from, bundle: held.bundle as string, size: descriptor?.body.kind === "bytes" ? descriptor.body.size : 0 })
      }
      answer(res, 200, { to, mail } satisfies MailPage)
      return
    }

    if (route === "GET /closure") {
      // the reading verb answers the same form the commit verb takes: the
      // reach of the root in tape order (roots last), then every payload
      // the blob store still holds — a closure leaves as it arrives, and commits
      // on a third machine as the very bytes
      // The root operand uses the processor's address resolution: full address,
      // unique digest prefix, bound name, or path.
      const rootOperand = url.searchParams.get("root") ?? ""
      const root = resolve(processor.read, processor.state().registers, rootOperand, () => tape.scan())
      if (root === undefined || processor.read(root) === undefined) {
        fault(res, 404, "root_unknown", "GET /closure?root=sha256:… — the root must be a committed record (a short prefix resolves while unique)")
        return
      }
      const held = reach(processor.read, root as never)
      const records: Draft[] = []
      for (const hash of tape.scan()) {
        const block = held.has(hash) ? processor.read(hash) : undefined
        if (block !== undefined) records.push(block) // a block is its draft plus the assigned id; the serializer reads the draft alone
      }
      res.writeHead(200, { "content-type": BUNDLE_TYPE, "cache-control": "no-store", "access-control-allow-origin": "*" })
      for await (const chunk of bundleOf(records, bytes)) {
        if (!res.write(chunk)) await new Promise((drained) => res.once("drain", drained))
      }
      res.end()
      return
    }

    if (route === "POST /send") {
      // THE LOCAL WORLD'S COMPOSER over the one commit: words and the
      // payloads they attach become one input, led by the predecessor the PORT
      // reads — the local world's causal past is the tape's own tip. A
      // peer composes its own input, writes its own predecessor, and commits it
      // signed through POST /closure.
      const raw = await readRaw(req, JSON_CAP)
      const body = jsonOf(raw)
      const held = isJsonRecord(body) ? body : {}
      const spoken = held["text"]
      const text = typeof spoken === "string" && spoken !== "" ? spoken : undefined
      // the attached blocks: each an address with the name the bytes wore
      // in the sender's world (the descriptor itself never carries a name:
      // two senders may name one payload differently)
      const writtenBlocks: { address: string; name?: string }[] = []
      const attached = held["attachments"]
      if (attached !== undefined) {
        if (!Array.isArray(attached)) {
          fault(res, 400, "send_invalid", 'attachments: [{ block: "sha256:…", name?: "file.ext" }]')
          return
        }
        for (const item of attached) {
          const row = isJsonRecord(item) ? item : {}
          if (!isCanonicalAddress(row["block"])) {
            fault(res, 400, "send_invalid", 'attachments: [{ block: "sha256:…", name?: "file.ext" }] — every block canonical')
            return
          }
          writtenBlocks.push({ address: row["block"] as string, ...(typeof row["name"] === "string" && row["name"] !== "" ? { name: row["name"] } : {}) })
        }
      }
      if (text === undefined && writtenBlocks.length === 0) {
        fault(res, 400, "send_invalid", "POST /send { text?, attachments? } — words, committed payloads, or both")
        return
      }
      for (const written of writtenBlocks) {
        if (processor.read(written.address as never) === undefined) {
          fault(res, 404, "block_unknown", "the block must be committed before an input references it — commit it through /blob or /closure first")
          return
        }
      }
      if (closed(res)) return
      // the referential closure law carries every referenced block as the input's
      // parent; the names ride one LEADING json part — the message leads
      // with its record (what it carries; the port's timestamp joins it:
      // when it was spoken) — readable to the model and the client alike
      const names = Object.fromEntries(writtenBlocks.filter((written) => written.name !== undefined).map((written) => [written.address, written.name as string]))
      const content = [
        ...(Object.keys(names).length === 0 ? [] : [{ kind: "json" as const, value: { attachments: names } }]),
        ...(text === undefined ? [] : [{ kind: "text" as const, text }]),
        ...writtenBlocks.map((written) => ({ kind: "block" as const, block: written.address as never })),
      ]
      // an attachment IS a workspace file from the moment it arrives, and
      // the workspace already shows it — placed and remounted BEFORE the
      // delivery wakes the machine
      checkoutAndRemount(processor.read, [content])
      port.deliver(content)
      log.info("send", {})
      answer(res, 202, { enqueued: true })
      return
    }

    if (route === "POST /blob") {
      // the blob store's endpoint (§3): the blob store writes FIRST, the descriptor
      // commits after — bytes are durable before the referencing write, by
      // the order of these two acts. The body STREAMS: a video never stands
      // whole in this process's memory
      const mediaType = req.headers["content-type"]
      if (typeof mediaType !== "string" || mediaType === "" || mediaType.startsWith("application/json")) {
        fault(res, 400, "blob_invalid", "POST /blob with the payload as the raw body and its media type in content-type")
        return
      }
      let size = 0
      const counted = async function* (): AsyncIterable<Uint8Array> {
        for await (const chunk of req) {
          size += (chunk as Buffer).length
          if (size > blobCap) throw new Error("blob_over_cap")
          yield new Uint8Array(chunk as Buffer)
        }
      }
      let blob
      try {
        blob = await bytes.writeStream(counted())
      } catch (error) {
        if (error instanceof Error && error.message === "blob_over_cap") {
          fault(res, 413, "blob_over_cap", `the payload exceeds the blob store's cap of ${blobCap} bytes`)
          return
        }
        throw error
      }
      if (size === 0) {
        fault(res, 400, "blob_invalid", "an empty body is not a payload")
        return
      }
      const descriptor = port.commit([draftOf({ kind: "bytes", blob, mediaType, size }, "world")])[0] as Block
      log.info("blob_committed", { mediaType, size })
      answer(res, 201, { descriptor: descriptor.id as string, blob: blob as string, mediaType, size } satisfies BlobReceipt)
      return
    }

    if (route === "GET /blob") {
      const written = url.searchParams.get("descriptor") ?? ""
      const block = processor.read(written as never)
      if (block === undefined || block.body.kind !== "bytes") {
        fault(res, 404, "blob_unknown", "GET /blob?descriptor=sha256:… — a committed bytes descriptor names the payload")
        return
      }
      if (!bytes.has(block.body.blob)) {
        fault(res, 410, "blob_shredded", TOMBSTONE) // §9: erasure is the death of a key
        return
      }
      // the payload STREAMS out — a video never stands whole in memory, and
      // a Range answers 206 so a player can seek; an address is a
      // checksum, so every answer is immutable and cacheable forever
      const { blob, mediaType } = block.body
      await streamBody(req, res, block.body.size, { "content-type": mediaType, "cache-control": "public, max-age=31536000, immutable" }, (start, end) =>
        bytes.readRange(blob, start, end),
      )
      return
    }

    if (route === "GET /file") {
      // the path road: the model's prose writes disk/… paths on pure
      // instinct, and the paths are TRUE — the endpoint serves the stored
      // file behind one (the priors' road grown into a mechanism). The
      // address road (GET /blob) shows pinned bytes forever; this one
      // shows the file AS IT STANDS — a live answer never caches.
      const written = url.searchParams.get("path") ?? ""
      const segments = written.split("/")
      const plain = deps.disk !== undefined && segments.length > 1 && segments[0] === DISK_REGISTER && segments.slice(1).every(plainSegment)
      const at = plain ? fileInside(deps.disk as string, segments.slice(1)) : undefined
      if (at === undefined) {
        fault(res, 404, "file_unknown", "GET /file?path=disk/… — a stored file's path, the very notation load walks")
        return
      }
      await streamBody(req, res, at.size, { "content-type": mediaTypeOfPath(written), "cache-control": "no-store" }, (start, end) =>
        createReadStream(at.path, { start, end: end - 1 }) as AsyncIterable<Uint8Array>,
      )
      return
    }

    if (route === "POST /interrupt") {
      if (!port.interrupt()) {
        fault(res, 409, "nothing_to_interrupt", "the machine has no runnable cycle — an idle machine, a closed trace or an unanswered trap cannot be cut")
        return
      }
      answer(res, 200, { interrupted: true })
      return
    }

    if (route === "POST /close") {
      if (processor.state().chain.status !== "open") {
        answer(res, 200, { status: "already-closed" })
        return
      }
      port.close()
      log.info("close", {})
      answer(res, 200, { status: "closed" })
      return
    }

    if (route === "GET /stream") {
      // THE STREAM ENDPOINT (research/streaming.md): a pass watched in
      // flight — provisional by definition, never a commit path: the
      // reader draws it under the turn's tip and replaces it with the
      // record the tape notification brings. Server-sent events, the one
      // direction this endpoint has; the notification wire stays data-free.
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-store",
        connection: "keep-alive",
        "access-control-allow-origin": "*",
      })
      res.write(": watching\n\n")
      const forward = (event: StreamEvent): void => {
        const turn = processor.state().chain.tip
        const notification: WireStreamEvent = { ...event, ...(turn === undefined ? {} : { turn: turn as string }) }
        res.write(`data: ${JSON.stringify(notification)}\n\n`)
      }
      const unsubscribe = deps.stream?.subscribe(forward) ?? (() => undefined)
      const heartbeat = setInterval(() => res.write(": heartbeat\n\n"), HEARTBEAT_MS)
      req.on("close", () => {
        clearInterval(heartbeat)
        unsubscribe()
      })
      return
    }

    if (route === "GET /events") {
      fault(res, 426, "upgrade_required", "GET /events speaks WebSocket — connect with a ws client")
      return
    }

    fault(res, 404, "route_unknown", "GET /trace · GET /closure?root= (a bundle) · POST /closure (a bundle) · POST /mail?to= (a bundle, held) · GET /mail?to= · POST /send · POST /blob · GET /blob?descriptor= · GET /file?path= · POST /interrupt · POST /close · GET /stream (SSE) · WS /events")
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      log.fault("request_failed", { hint: String(error).slice(0, 200) })
      if (!res.headersSent) fault(res, 400, "request_failed", String(error).slice(0, 200))
      else res.end()
    })
  })

  const wss = new WebSocketServer({ noServer: true })
  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://endpoint")
    if (url.pathname !== "/events" || !originAllowed(req.headers.origin, extra)) {
      socket.destroy()
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      sockets.add(ws)
      const heartbeat = setInterval(() => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ kind: "heartbeat" } satisfies Notification))
      }, HEARTBEAT_MS)
      ws.on("close", () => {
        clearInterval(heartbeat)
        sockets.delete(ws)
      })
    })
  })

  server.on("close", () => {
    for (const socket of sockets) socket.close()
    wss.close()
  })
  return server
}
