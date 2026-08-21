import { createReadStream, realpathSync, statSync } from "node:fs"
import { createServer } from "node:http"
import { PassThrough } from "node:stream"
import type { IncomingMessage, Server, ServerResponse } from "node:http"
import { join, sep } from "node:path"
import { WebSocketServer } from "ws"
import type { WebSocket } from "ws"
import type { Block, Body, Draft } from "../tape/block.ts"
import { contentOfBody, draftOf, idOf, plainSegment, recordOfContent } from "../tape/block.ts"
import type { Hash } from "../tape/hash.ts"
import type { BlockReader } from "../tape/closure.ts"
import { reach, rootsOf, tapeEdges } from "../tape/closure.ts"
import type { Json } from "../tape/hash.ts"
import { isCanonicalAddress, isJsonRecord } from "../tape/hash.ts"
import type { Bytes } from "../tape/bytes.ts"
import { TOMBSTONE } from "../tape/bytes.ts"
import type { Processor } from "../processor/processor.ts"
import { projectRegisters } from "../processor/registers.ts"
import type { Port } from "../world/port.ts"
import { isKeyName, signatureOf, verifySignature } from "../tape/sign.ts"
import type { Roster } from "../world/peer.ts"
import { PEERS_REGISTER, rosterTree, speakerOf } from "../world/peer.ts"
import type { Computer } from "../world/computer.ts"
import { DISK_REGISTER, partitionOf, placeAttachments } from "../world/disk.ts"
import type { WatchableTape } from "./watch.ts"
import type { BlobReceipt, MailPage, Notice, StateView, TracePage, WireBlock } from "./wire.ts"
import { BEAT_MS, BUNDLE_TYPE, mediaTypeOfPath } from "./wire.ts"
import { bundleOf, openBundle } from "../tape/bundle.ts"
import { logOf } from "../infra/log.ts"

const log = logOf("door")

/**
 * The door (§8): plain JSON HTTP for every read and write, one WebSocket
 * for notices. Notices carry no data — a write lands and the client
 * re-reads its doors. Nobody steps the machine from here: a port write
 * enqueues, and the tape's own pump settles.
 */

export type ServerDeps = Readonly<{
  processor: Processor
  port: Port
  tape: WatchableTape
  /** The byte plane (§3): payloads beside the tape, served by descriptor. */
  bytes: Bytes
  model: string
  /** The record line (§5.13): the machine's birth identity — the peer
   * key's public face already carries exactly this lifetime. */
  line: string
  /** Extra allowed Origin values beside loopback; native clients send none. */
  origins?: readonly string[]
  /** The roster (world/peer.ts), read LIVE: a signed bundle lands only
   * under a name it holds, and the `peers` partition re-lands as the
   * door places. */
  roster?: () => Roster
  /** The most bytes one poured payload may carry (default 1 GiB). */
  blobCap?: number
  /** The computer's input side: when seated, an input's attached
   * payloads LAND in the workspace as they deliver — an attachment IS a
   * workspace file from the moment it arrives (a live model reached for
   * an attached video by its name on pure instinct and met "No such
   * file": the manual files road asked it to remember a gesture no
   * instinct carries). */
  computer?: Pick<Computer, "place">
  /** The partition's directory: when set, GET /file serves a standing
   * file by its `disk/…` path — the very spelling the model's prose
   * and `load` both walk (a live model drew markdown over workspace
   * paths, and the paths were TRUE — the door grew to serve them). */
  disk?: string
}>

/** The one Range reading (single range): undefined = whole body,
 * "unsatisfiable" = answer 416 — the blob door and the file door pour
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

/** The one pouring of a byte body through the door — the blob door and
 * the file door answer through here: a Range answers 206 (416 when
 * unsatisfiable), no Range answers 200 whole, and the body streams
 * under backpressure. `headers` carries what the two doors spell
 * differently (the media type, the cache law). */
const pourBody = async (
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
 * through symlinks — a program-made link pointing out of the ring must
 * not turn the file door into a window on the host. */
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

/** The mail record's reader: a standing data record whose json part
 * carries { mail: { to, from, bundle } } — a letter a relay holds. */
const mailOf = (body: Body): Readonly<{ to: string; from: string; bundle: Hash }> | undefined => {
  if (body.kind !== "data") return undefined
  const held = recordOfContent(body.content)?.["mail"]
  if (!isJsonRecord(held)) return undefined
  const to = held["to"]
  const from = held["from"]
  const bundle = held["bundle"]
  return typeof to === "string" && typeof from === "string" && isCanonicalAddress(bundle) ? { to, from, bundle } : undefined
}

/** Trace-bearing kinds: what the conversation page shows. Standing data
 * and byte-plane records stay off — the closure door reads them by root. */
const TRACE_KINDS: readonly string[] = ["input", "output", "result"]

/** The one cap over a JSON body — both record doors read it. */
const JSON_CAP = 1_000_000

export const serve = (deps: ServerDeps): Server => {
  const { processor, port, tape, bytes, model } = deps
  const extra = deps.origins ?? []
  const roster: () => Roster = deps.roster ?? (() => ({}))
  const sockets = new Set<WebSocket>()

  const broadcast = (notice: Notice): void => {
    const text = JSON.stringify(notice)
    for (const socket of sockets) if (socket.readyState === socket.OPEN) socket.send(text)
  }

  // the door never steps; one settle runs and reports its faults loudly
  const kick = (): void => {
    processor.settle().catch((error: unknown) => {
      log.fault("settle_failed", { hint: String(error).slice(0, 300) })
      broadcast({ kind: "fault", code: "settle_failed", hint: String(error).slice(0, 300) })
    })
  }
  // THE TAPE ACTIVATES, the wire and the loop alike: every landed write
  // notifies the clients and pumps one settle — no route or program can
  // forget to wake the machine, because waking is the write's own act,
  // never the writer's memory. The microtask lets a multi-record act land
  // whole before the loop looks.
  tape.watch((hash) => {
    broadcast({ kind: "tape", tip: hash as string })
    queueMicrotask(kick)
  })

  /** THE ATTACHMENT LAW at the door (world/disk.ts), and its second
   * half: whoever writes the ring REMOUNTS it. The door places an input's
   * named blocks in the workspace and then re-lands the partition's
   * closure and moves the `disk` register itself — BEFORE the input wakes
   * the machine — so the model's very first gesture resolves the new
   * path (a live model's deliver of a just-attached video read
   * deliver_block_unknown against a stale ring, then load read
   * name_unknown once, and it gave up). An unchanged partition appends
   * nothing; a door without a partition places without remounting. */
  const placeAndRemount = (read: BlockReader, drafts: readonly Draft[]): void => {
    if (deps.computer === undefined) return
    for (const draft of drafts) {
      if (draft.body.kind !== "input") continue
      try {
        placeAttachments(read, bytes, deps.computer, draft.body.content)
      } catch (error) {
        log.warn("attachment_not_placed", { hint: String(error).slice(0, 120) })
      }
    }
    if (deps.disk === undefined) return
    const { root, drafts: partition } = partitionOf(deps.disk, bytes)
    port.land(partition)
    processor.writeRegisters([{ name: DISK_REGISTER, block: root }])
    // …and the roster partition, as the file stands now
    if (deps.roster !== undefined) {
      const known = rosterTree(roster())
      port.land(known.drafts)
      processor.writeRegisters([{ name: PEERS_REGISTER, block: known.root }])
    }
  }

  /** A closed trace takes no input (§8) — the door's one teaching of the
   * port's law, given before anything lands or places. */
  const closed = (res: ServerResponse): boolean => {
    if (processor.state().chain.status === "open") return false
    fault(res, 409, "machine_closed", "the trace stays readable but takes no input")
    return true
  }

  const stateView = (): StateView => {
    const { bindings, pins } = projectRegisters(processor.state().registers)
    return { bindings, config: pins }
  }

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (!originAllowed(req.headers.origin, extra)) {
      log.warn("origin_forbidden", { origin: req.headers.origin }) // a refusal leaves no tape record — only the diary sees it
      fault(res, 403, "origin_forbidden", "the door serves loopback origins and BERRY_ORIGINS; native clients send no Origin")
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
    const url = new URL(req.url ?? "/", "http://door")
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
        line: deps.line,
        status: state.chain.status,
        ...(state.chain.tip === undefined ? {} : { tip: state.chain.tip as string }),
        trace,
        queue: state.chain.inputQueue.map((held) => held as string),
        debt: processor.busy(state),
        state: stateView(),
        descriptors: [...descriptors.values()],
      } satisfies TracePage)
      return
    }

    if (route === "POST /closure") {
      // THE ONE LANDING VERB (§8): the body is a BUNDLE (tape/bundle.ts) —
      // record lines in landing order, leaves before roots, an empty line,
      // then the payloads the sender's plane held, each led by its
      // address — ONE closure, one root (tape/closure.ts rootsOf). The
      // local world lands its standing material (world provenance; its
      // WORDS ride POST /send, where the port spells their moment); a
      // PEER'S bundle is rooted in THE SIGNED ROOT — the one signature
      // value (tape/sign.ts) over the root's address, by a known key — and
      // lands verbatim beneath it: data and descriptors with their own
      // provenance (the same bytes, the same address on every machine),
      // its words wearing `process`. What nobody may land is a trace
      // record: an output or result enters only through its own gesture.
      // The plane writes FIRST (every payload pours, hash-verified), the
      // records land after, whole or not at all.
      let bundle
      try {
        bundle = await openBundle(req as AsyncIterable<Uint8Array>, JSON_CAP)
      } catch (error) {
        fault(res, 400, "bundle_undecodable", `${String(error instanceof Error ? error.message : error).slice(0, 200)} — POST /closure takes a bundle: record lines (leaves before roots), an empty line, then payloads led by their addresses; nothing landed`)
        return
      }
      const drafts: Draft[] = [...bundle.records]
      // ONE closure: one root — the record nothing else in the bundle names
      const roots = rootsOf(drafts)
      if (roots.length !== 1) {
        fault(res, 400, "closure_invalid", `a bundle is one closure with one root — records #${roots.join(", #")} stand apart; nothing landed`)
        return
      }
      const top = drafts[roots[0] as number] as Draft
      const signed = signatureOf(top.body)
      if (signed !== undefined) {
        if (roster()[signed.key] === undefined) {
          log.warn("peer_unknown", { peer: signed.key.slice(0, 24) }) // a refusal leaves no tape record — only the diary sees it
          fault(res, 403, "peer_unknown", "this door knows no such machine — the roster (peers.json beside the tape) lists the names it admits")
          return
        }
        if (!verifySignature(signed)) {
          log.warn("peer_signature_invalid", { peer: signed.key.slice(0, 24) })
          fault(res, 403, "peer_signature_invalid", "the signature does not cover the root's address — sign the root you send")
          return
        }
      }
      // the bundle's own records read beside the tape's: the attachment
      // law reads a tree's leaves that land in this very bundle
      const landing = new Map<string, Block>()
      const readAny: BlockReader = (hash) => landing.get(hash as string) ?? processor.read(hash)
      for (const [index, draft] of drafts.entries()) {
        const kind = draft.body.kind
        if (kind === "output" || kind === "result") {
          fault(res, 400, "closure_forbidden", `record #${index}: a trace record enters only through its own gesture — nothing landed`)
          return
        }
        if (signed === undefined) {
          // the moment is spelled by whoever is NOT here: a peer's word
          // leads with the edge it saw; the local world's causal past IS the
          // tape's edge, so its words enter through the port's composer
          if (kind === "input") {
            fault(res, 400, "closure_forbidden", `record #${index}: the local world's words enter through POST /send — the port spells their moment; a peer's words ride a bundle signed at its root — nothing landed`)
            return
          }
          if (draft.provenance !== "world") {
            fault(res, 400, "closure_forbidden", `record #${index}: the local world lands world provenance — a peer's records ride a bundle signed at its root — nothing landed`)
            return
          }
        } else if (kind === "input") {
          if (draft.provenance !== "process") {
            fault(res, 400, "closure_forbidden", `record #${index}: a peer's words wear process provenance — the trace says an external machine spoke — nothing landed`)
            return
          }
          // a peer's word NAMES ITS SPEAKER (world/peer.ts): the leading
          // json part spells the very key that signed the root — the
          // compile carries content, never provenance, so the name the
          // model and the glass read is the name the door verified
          if (speakerOf(draft.body) !== signed.key) {
            fault(res, 400, "closure_forbidden", `record #${index}: a peer's word names its speaker — its content leads with { peer: <the signing key> } — nothing landed`)
            return
          }
        }
        // leaves before roots, enforced: every tape edge points at what
        // stands — so a word's MOMENT (its lead) is a block that stands,
        // and order rides in the record itself: the second word cannot
        // land before the first it leads with
        for (const parent of tapeEdges(draft)) {
          if (!landing.has(parent as string) && processor.read(parent) === undefined) {
            fault(res, 400, "closure_broken", `record #${index} references ${parent} which neither stands nor lands earlier — nothing landed`)
            return
          }
        }
        landing.set(idOf(draft) as string, { id: idOf(draft), ...draft })
      }
      if (drafts.some((draft) => draft.body.kind === "input") && closed(res)) return
      // THE PLANE WRITES FIRST (§3): every payload the bundle carries pours
      // under the one address law — the descriptor claims, the bytes
      // decide, and they must agree — before any record lands; a payload
      // past the cap or off its address refuses the bundle whole (what
      // poured stands on the plane under its own true address, harmless)
      const cap = deps.blobCap ?? 1_073_741_824
      try {
        for await (const payload of bundle.payloads()) {
          if (payload.size > cap) {
            fault(res, 413, "blob_over_cap", `payload ${payload.blob} claims ${payload.size} bytes; the plane's cap is ${cap} — nothing landed`)
            return
          }
          const minted = await bytes.pour(payload.bytes)
          if (minted !== payload.blob) {
            fault(res, 400, "bundle_undecodable", `payload ${payload.blob} poured as ${minted} — the bytes are not the descriptor's; nothing landed`)
            return
          }
        }
      } catch (error) {
        fault(res, 400, "bundle_undecodable", `${String(error instanceof Error ? error.message : error).slice(0, 200)} — nothing landed`)
        return
      }
      // a peer's word places its named blocks in the workspace and the
      // ring remounts BEFORE the word wakes the machine — the attachment
      // law, whichever door the input came through
      placeAndRemount(readAny, drafts)
      // a repeat of a landed bundle is the same records: the tape collapses
      // identical content, so delivery is idempotent with no ledger at the door
      const landed = port.land(drafts)
      log.info("closure_landed", { records: landed.length, ...(signed === undefined ? {} : { peer: true }) })
      answer(res, 201, { landed: landed.map((block) => block.id as string) })
      return
    }

    if (route === "POST /mail") {
      // THE MAILBOX (§8, the symmetric link): a bundle left for a machine
      // behind a wall. This door is a RELAY: it holds the letter's bytes
      // on its plane and a quiet mail record on its tape — the machine
      // itself never wakes, reads nothing into a context, lands no word
      // — and the recipient pulls it through the socket it opened. The
      // price of a write is a relation: the sender's root is SIGNED by a
      // key this roster knows, and mail is held only for names it knows.
      const to = url.searchParams.get("to") ?? ""
      if (!isKeyName(to)) {
        fault(res, 400, "mail_invalid", "POST /mail?to=<ed25519:…> with a bundle body — a letter for the machine of that name")
        return
      }
      if (roster()[to] === undefined) {
        fault(res, 403, "mail_refused", "this door holds mail only for machines it knows — the roster (peers.json) lists them")
        return
      }
      // the body pours onto the plane as it is parsed: one stream, two
      // readers — the record region decodes (the signed root is the last
      // line of it) while every byte flows to the plane
      const parse = new PassThrough()
      const pour = new PassThrough()
      req.pipe(parse)
      req.pipe(pour)
      let size = 0
      const counted = async function* (): AsyncIterable<Uint8Array> {
        for await (const chunk of pour) {
          size += (chunk as Buffer).length
          yield new Uint8Array(chunk as Buffer)
        }
      }
      const poured = bytes.pour(counted())
      poured.catch(() => undefined) // a torn pour is answered below, never unhandled
      const refuse = async (status: number, code: string, hint: string): Promise<void> => {
        // the request drains to nowhere (the socket stays up to carry the
        // answer), both readers tear, the torn pour leaves no half-payload
        req.unpipe()
        req.resume()
        parse.destroy()
        pour.destroy(new Error(code))
        await poured.catch(() => undefined)
        fault(res, status, code, hint)
      }
      let bundle
      try {
        bundle = await openBundle(parse as AsyncIterable<Uint8Array>, JSON_CAP)
      } catch (error) {
        await refuse(400, "bundle_undecodable", `${String(error instanceof Error ? error.message : error).slice(0, 200)} — a letter is a bundle; nothing held`)
        return
      }
      const roots = rootsOf(bundle.records)
      const top = roots.length === 1 ? bundle.records[roots[0] as number] : undefined
      const signed = top === undefined ? undefined : signatureOf(top.body)
      if (signed === undefined) {
        await refuse(403, "mail_unsigned", "a letter is a bundle signed at its root — sign the root you leave")
        return
      }
      if (roster()[signed.key] === undefined) {
        log.warn("peer_unknown", { peer: signed.key.slice(0, 24) })
        await refuse(403, "peer_unknown", "this door knows no such machine — the roster (peers.json beside the tape) lists the names it admits")
        return
      }
      if (!verifySignature(signed)) {
        log.warn("peer_signature_invalid", { peer: signed.key.slice(0, 24) })
        await refuse(403, "peer_signature_invalid", "the signature does not cover the root's address — sign the root you leave")
        return
      }
      // the rest of the letter flows through: the payloads are the
      // recipient's to verify — this door keeps the bytes as they came
      try {
        for await (const payload of bundle.payloads()) for await (const _chunk of payload.bytes) void _chunk
      } catch (error) {
        await refuse(400, "bundle_undecodable", `${String(error instanceof Error ? error.message : error).slice(0, 200)} — nothing held`)
        return
      }
      let key: Hash
      try {
        key = await poured
      } catch (error) {
        fault(res, 400, "mail_torn", `the letter's bytes did not arrive whole: ${String(error instanceof Error ? error.message : error).slice(0, 120)}`)
        return
      }
      const descriptor = draftOf({ kind: "bytes", blob: key, mediaType: BUNDLE_TYPE, size }, "world")
      const letter = draftOf(
        {
          kind: "data",
          content: [
            { kind: "json", value: { mail: { to, from: signed.key, bundle: idOf(descriptor) as string } } },
            { kind: "block", block: idOf(descriptor) },
          ],
        },
        "world",
      )
      port.land([descriptor, letter]) // quiet: the relay's machine never wakes
      log.info("mail_held", { to: to.slice(0, 24), from: signed.key.slice(0, 24), size })
      answer(res, 201, { mail: idOf(letter) as string, bundle: idOf(descriptor) as string, size })
      return
    }

    if (route === "GET /mail") {
      // the mail held for one machine, in tape order — the recipient
      // pulls each bundle by its descriptor through the blob door; `after`
      // names the last letter it read
      const to = url.searchParams.get("to") ?? ""
      const after = url.searchParams.get("after") ?? undefined
      if (!isKeyName(to)) {
        fault(res, 400, "mail_invalid", "GET /mail?to=<ed25519:…>[&after=<mail id>] — the letters held for that machine")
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
      // the reading verb answers the same form the landing verb takes: the
      // reach of the root in tape order (roots last), then every payload
      // the plane still holds — a closure leaves as it arrives, and lands
      // on a third machine as the very bytes
      const root = url.searchParams.get("root") ?? ""
      if (processor.read(root as never) === undefined) {
        fault(res, 404, "root_unknown", "GET /closure?root=sha256:… — the root must be a landed record")
        return
      }
      const held = reach(processor.read, root as never)
      const records: Draft[] = []
      for (const hash of tape.scan()) {
        if (!held.has(hash)) continue
        const block = processor.read(hash)
        if (block !== undefined) records.push({ parents: block.parents, body: block.body, provenance: block.provenance })
      }
      res.writeHead(200, { "content-type": BUNDLE_TYPE, "cache-control": "no-store", "access-control-allow-origin": "*" })
      for await (const chunk of bundleOf(records, bytes)) {
        if (!res.write(chunk)) await new Promise((drained) => res.once("drain", drained))
      }
      res.end()
      return
    }

    if (route === "POST /send") {
      // THE LOCAL WORLD'S COMPOSER over the one landing: words and the
      // payloads they attach become one input, led by the moment the PORT
      // reads — the local world's causal past is the tape's own edge. A
      // peer composes its own input, spells its own moment, and lands it
      // signed through POST /closure.
      const raw = await readRaw(req, JSON_CAP)
      const body = jsonOf(raw)
      const held = isJsonRecord(body) ? body : {}
      const spoken = held["text"]
      const text = typeof spoken === "string" && spoken !== "" ? spoken : undefined
      // the attached blocks: each an address with the name the bytes wore
      // in the sender's world (the descriptor itself never carries a name:
      // two senders may name one payload differently)
      const spelledBlocks: { address: string; name?: string }[] = []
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
          spelledBlocks.push({ address: row["block"] as string, ...(typeof row["name"] === "string" && row["name"] !== "" ? { name: row["name"] } : {}) })
        }
      }
      if (text === undefined && spelledBlocks.length === 0) {
        fault(res, 400, "send_invalid", "POST /send { text?, attachments? } — words, landed payloads, or both")
        return
      }
      for (const spelled of spelledBlocks) {
        if (processor.read(spelled.address as never) === undefined) {
          fault(res, 404, "block_unknown", "the block must be landed before an input references it — land it through /blob or /closure first")
          return
        }
      }
      if (closed(res)) return
      // the exposure law carries every referenced block as the input's
      // parent; the names ride one json part — readable to the model and
      // the glass alike
      const names = Object.fromEntries(spelledBlocks.filter((spelled) => spelled.name !== undefined).map((spelled) => [spelled.address, spelled.name as string]))
      const content = [
        ...(text === undefined ? [] : [{ kind: "text" as const, text }]),
        ...(Object.keys(names).length === 0 ? [] : [{ kind: "json" as const, value: { attachments: names } }]),
        ...spelledBlocks.map((spelled) => ({ kind: "block" as const, block: spelled.address as never })),
      ]
      // an attachment IS a workspace file from the moment it arrives, and
      // the ring already shows it — placed and remounted BEFORE the
      // delivery wakes the machine
      placeAndRemount(processor.read, [{ parents: [], body: { kind: "input", content }, provenance: "world" }])
      port.deliver(content)
      log.info("send", {})
      answer(res, 202, { enqueued: true })
      return
    }

    if (route === "POST /blob") {
      // the byte plane's door (§3): the plane writes FIRST, the descriptor
      // lands after — bytes are durable before the referencing write, by
      // the order of these two acts. The body POURS: a video never stands
      // whole in this process's memory
      const mediaType = req.headers["content-type"]
      if (typeof mediaType !== "string" || mediaType === "" || mediaType.startsWith("application/json")) {
        fault(res, 400, "blob_invalid", "POST /blob with the payload as the raw body and its media type in content-type")
        return
      }
      const cap = deps.blobCap ?? 1_073_741_824
      let size = 0
      const counted = async function* (): AsyncIterable<Uint8Array> {
        for await (const chunk of req) {
          size += (chunk as Buffer).length
          if (size > cap) throw new Error("blob_over_cap")
          yield new Uint8Array(chunk as Buffer)
        }
      }
      let blob
      try {
        blob = await bytes.pour(counted())
      } catch (error) {
        if (error instanceof Error && error.message === "blob_over_cap") {
          fault(res, 413, "blob_over_cap", `the payload exceeds the plane's cap of ${cap} bytes`)
          return
        }
        throw error
      }
      if (size === 0) {
        fault(res, 400, "blob_invalid", "an empty body is not a payload")
        return
      }
      const descriptor = port.land([draftOf({ kind: "bytes", blob, mediaType, size }, "world")])[0] as Block
      log.info("blob_landed", { mediaType, size })
      answer(res, 201, { descriptor: descriptor.id as string, blob: blob as string, mediaType, size } satisfies BlobReceipt)
      return
    }

    if (route === "GET /blob") {
      const spelled = url.searchParams.get("descriptor") ?? ""
      const block = processor.read(spelled as never)
      if (block === undefined || block.body.kind !== "bytes") {
        fault(res, 404, "blob_unknown", "GET /blob?descriptor=sha256:… — a landed bytes descriptor names the payload")
        return
      }
      if (!bytes.has(block.body.blob)) {
        fault(res, 410, "blob_shredded", TOMBSTONE) // §9: erasure is the death of a key
        return
      }
      // the payload POURS out — a video never stands whole in memory, and
      // a Range answers 206 so a player can seek; an address is a
      // checksum, so every answer is immutable and cacheable forever
      const { blob, mediaType } = block.body
      await pourBody(req, res, block.body.size, { "content-type": mediaType, "cache-control": "public, max-age=31536000, immutable" }, (start, end) =>
        bytes.serve(blob, start, end),
      )
      return
    }

    if (route === "GET /file") {
      // the path road: the model's prose spells disk/… paths on pure
      // instinct, and the paths are TRUE — the door serves the standing
      // file behind one (the priors' road grown into a mechanism). The
      // address road (GET /blob) shows pinned bytes forever; this one
      // shows the file AS IT STANDS — a live answer never caches.
      const spelled = url.searchParams.get("path") ?? ""
      const segments = spelled.split("/")
      const plain = deps.disk !== undefined && segments.length > 1 && segments[0] === DISK_REGISTER && segments.slice(1).every(plainSegment)
      const at = plain ? fileInside(deps.disk as string, segments.slice(1)) : undefined
      if (at === undefined) {
        fault(res, 404, "file_unknown", "GET /file?path=disk/… — a standing file's path, the very spelling load walks")
        return
      }
      await pourBody(req, res, at.size, { "content-type": mediaTypeOfPath(spelled), "cache-control": "no-store" }, (start, end) =>
        createReadStream(at.path, { start, end: end - 1 }) as AsyncIterable<Uint8Array>,
      )
      return
    }

    if (route === "POST /interrupt") {
      if (!port.interrupt()) {
        fault(res, 409, "nothing_to_interrupt", "the machine owes no cycle — an idle machine, a closed trace or an unanswered trap cannot be cut")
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

    if (route === "GET /events") {
      fault(res, 426, "upgrade_required", "GET /events speaks WebSocket — connect with a ws client")
      return
    }

    fault(res, 404, "route_unknown", "GET /trace · GET /closure?root= (a bundle) · POST /closure (a bundle) · POST /mail?to= (a bundle, held) · GET /mail?to= · POST /send · POST /blob · GET /blob?descriptor= · GET /file?path= · POST /interrupt · POST /close · WS /events")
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
    const url = new URL(req.url ?? "/", "http://door")
    if (url.pathname !== "/events" || !originAllowed(req.headers.origin, extra)) {
      socket.destroy()
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      sockets.add(ws)
      const beat = setInterval(() => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ kind: "beat" } satisfies Notice))
      }, BEAT_MS)
      ws.on("close", () => {
        clearInterval(beat)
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
