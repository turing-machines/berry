import { createReadStream, realpathSync, statSync } from "node:fs"
import { createServer } from "node:http"
import type { IncomingMessage, Server, ServerResponse } from "node:http"
import { join, sep } from "node:path"
import { WebSocketServer } from "ws"
import type { WebSocket } from "ws"
import type { Draft } from "../tape/block.ts"
import { contentOfBody, decodeBlock, draftOf, encodeDraft } from "../tape/block.ts"
import type { Json } from "../tape/hash.ts"
import { isCanonicalAddress, isJsonRecord, mintHash } from "../tape/hash.ts"
import type { Bytes } from "../tape/bytes.ts"
import { reach } from "../processor/fold.ts"
import type { Processor } from "../processor/processor.ts"
import type { Port } from "../world/port.ts"
import { verifyPeer } from "../world/peer.ts"
import type { Computer } from "../world/computer.ts"
import { DISK_REGISTER, UPLOADS_DIR } from "../world/disk.ts"
import type { WatchableTape } from "./watch.ts"
import type { BlobReceipt, ClosurePage, Notice, StateView, TracePage, WireBlock } from "./wire.ts"
import { BEAT_MS, mediaTypeOfPath } from "./wire.ts"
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
  /** Trusted peer machines, each named by its public key (base64 SPKI). */
  peers?: readonly string[]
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

/** Trace-bearing kinds: what the conversation page shows. Standing data
 * and byte-plane records stay off — the closure door reads them by root. */
const TRACE_KINDS: readonly string[] = ["input", "output", "result"]

/** The one cap over a JSON body — both record doors read it. */
const JSON_CAP = 1_000_000

export const serve = (deps: ServerDeps): Server => {
  const { processor, port, tape, bytes, model } = deps
  const extra = deps.origins ?? []
  const peers = deps.peers ?? []
  const sockets = new Set<WebSocket>()

  /** The peer gate, one spelling for every door that takes a body: no
   * headers — the local world; both headers, a known key, a signature
   * over the exact bytes — a peer, whose words wear `process`. Anything
   * between refuses with the mending act, and the refusal leaves no tape
   * record — only the diary sees it. */
  const admit = (req: IncomingMessage, raw: Buffer, res: ServerResponse): "world" | "process" | undefined => {
    const spelled = req.headers["x-berry-peer"]
    const signature = req.headers["x-berry-signature"]
    if (spelled === undefined && signature === undefined) return "world"
    if (typeof spelled !== "string" || typeof signature !== "string") {
      fault(res, 400, "peer_invalid", "a peer request carries both x-berry-peer (public key) and x-berry-signature (over the exact body bytes)")
      return undefined
    }
    if (!peers.includes(spelled)) {
      log.warn("peer_unknown", { peer: spelled.slice(0, 16) })
      fault(res, 403, "peer_unknown", "this door holds no such peer key — BERRY_PEERS lists the machines it trusts")
      return undefined
    }
    if (!verifyPeer(spelled, signature, raw)) {
      log.warn("peer_signature_invalid", { peer: spelled.slice(0, 16) })
      fault(res, 403, "peer_signature_invalid", "the signature does not cover these exact bytes — sign the body you send")
      return undefined
    }
    return "process"
  }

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

  const stateView = (): StateView => {
    const registers = processor.state().registers
    return {
      bindings: Object.fromEntries([...registers.bindings].map(([bound, pin]) => [bound, pin as string])),
      config: {
        ...(registers.system === undefined ? {} : { system: registers.system as string }),
        ...(registers.model === undefined ? {} : { model: registers.model as string }),
        ...(registers.after === undefined ? {} : { after: registers.after as string }),
        ...(registers.tools === undefined ? {} : { tools: [...registers.tools] }),
      },
    }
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
      const raw = await readRaw(req, JSON_CAP)
      const author = admit(req, raw, res)
      if (author === undefined) return
      const body = jsonOf(raw)
      const records = isJsonRecord(body) ? body["records"] : undefined
      if (!Array.isArray(records) || records.length === 0) {
        fault(res, 400, "closure_invalid", "POST /closure { records: [...] } — leaves before roots, 1MB per bundle")
        return
      }
      // the bundle lands whole or not at all: every record must read back
      // as itself before the first append
      const drafts: Draft[] = []
      const landing = new Set<string>()
      const provenances: readonly string[] = author === "process" ? ["world", "process"] : ["world"]
      for (const [index, held] of records.entries()) {
        const draft = held as unknown as Draft
        // decodeBlock validates the record's shape; the id is carried, not
        // checked, so a placeholder address serves the validation
        const bytes = encodeDraft(draft)
        if (decodeBlock(("sha256:" + "0".repeat(64)) as never, bytes) === undefined) {
          fault(res, 400, "closure_invalid", `record #${index} is not a record — nothing landed`)
          return
        }
        // the closure door lands STANDING DATA only: a trace record forged
        // here would fold as truth — inputs enter through /send (§8: the
        // port is the trust boundary). A verified peer lands its records
        // verbatim, provenance and all — the same bytes, the same address
        // on every machine
        if (draft.body.kind !== "data" || !provenances.includes(draft.provenance)) {
          fault(
            res,
            400,
            "closure_forbidden",
            `record #${index}: this door lands standing data only — world provenance from the local world; world or process from a signed peer — nothing landed`,
          )
          return
        }
        // leaves before roots, enforced: every edge points at what stands
        for (const parent of draft.parents) {
          if (!landing.has(parent as string) && processor.read(parent) === undefined) {
            fault(res, 400, "closure_broken", `record #${index} references ${parent} which neither stands nor lands earlier — nothing landed`)
            return
          }
        }
        landing.add(mintHash(bytes) as string)
        drafts.push(draft)
      }
      const landed = port.land(drafts)
      log.info("closure_landed", { records: landed.length })
      answer(res, 201, { landed: landed.map((block) => block.id as string) })
      return
    }

    if (route === "GET /closure") {
      const root = url.searchParams.get("root") ?? ""
      if (processor.read(root as never) === undefined) {
        fault(res, 404, "root_unknown", "GET /closure?root=sha256:… — the root must be a landed record")
        return
      }
      const held = reach(processor.read, root as never)
      const records: WireBlock[] = []
      for (const hash of tape.scan()) {
        if (held.has(hash)) {
          const block = processor.read(hash)
          if (block !== undefined) records.push(block)
        }
      }
      answer(res, 200, { root, records } satisfies ClosurePage)
      return
    }

    if (route === "POST /send") {
      const raw = await readRaw(req, JSON_CAP)
      const author = admit(req, raw, res)
      if (author === undefined) return
      const body = jsonOf(raw)
      const held = isJsonRecord(body) ? body : {}
      const spoken = held["text"]
      const text = typeof spoken === "string" && spoken !== "" ? spoken : undefined
      // the referenced blocks: a lone `block`, or `attachments` — each an
      // address with the name the bytes wore in the sender's world (the
      // descriptor itself never carries a name: two senders may name one
      // payload differently)
      const spelledBlocks: { address: string; name?: string }[] = []
      const named = held["block"]
      if (named !== undefined) {
        if (!isCanonicalAddress(named)) {
          fault(res, 400, "send_invalid", "block must be a canonical sha256:… address")
          return
        }
        spelledBlocks.push({ address: named as string })
      }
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
        fault(res, 400, "send_invalid", "POST /send { text?, block?, attachments? } — words, landed blocks, or both")
        return
      }
      for (const spelled of spelledBlocks) {
        if (processor.read(spelled.address as never) === undefined) {
          fault(res, 404, "block_unknown", "the block must be landed before an input references it — land it through /blob or /closure first")
          return
        }
      }
      if (processor.state().chain.status !== "open") {
        fault(res, 409, "machine_closed", "the trace stays readable but takes no input")
        return
      }
      // an attachment IS a workspace file from the moment it arrives:
      // each referenced payload lands in the uploads folder under the
      // name the sender gave it (separators tamed), BEFORE the delivery
      // wakes the machine — the model reaches for the very name the
      // input's json spells, and it is simply there. ONE folder holds
      // the mail (the workspace root stays the programs' own ground),
      // and NAMES only: a sha256 address is the language processor's
      // memory, never the computer's — a hex-named twin once taught a
      // live model to speak hex paths at the computer. A nameless
      // payload stays tape-only; the gesture's `files` lands it under
      // any name the model chooses.
      if (deps.computer !== undefined) {
        for (const spelled of spelledBlocks) {
          const held = processor.read(spelled.address as never)
          if (held === undefined || held.body.kind !== "bytes" || !bytes.has(held.body.blob)) continue
          const name = spelled.name?.replaceAll(/[/\\]/g, "_")
          if (name === undefined || name === "" || name === "." || name === "..") continue
          try {
            deps.computer.place(`${UPLOADS_DIR}/${name}`, bytes.read(held.body.blob))
          } catch (error) {
            log.warn("attachment_not_placed", { name, hint: String(error).slice(0, 120) })
          }
        }
      }
      // the exposure law carries every referenced block as the input's
      // parent; the names ride one json part — readable to the model and
      // the glass alike
      const names = Object.fromEntries(spelledBlocks.filter((spelled) => spelled.name !== undefined).map((spelled) => [spelled.address, spelled.name as string]))
      port.deliver(
        [
          ...(text === undefined ? [] : [{ kind: "text" as const, text }]),
          ...(Object.keys(names).length === 0 ? [] : [{ kind: "json" as const, value: { attachments: names } }]),
          ...spelledBlocks.map((spelled) => ({ kind: "block" as const, block: spelled.address as never })),
        ],
        author,
      )
      log.info("send", author === "process" ? { peer: true } : {})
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
      const [descriptor] = port.land([draftOf({ kind: "bytes", blob, mediaType, size }, "world")])
      if (descriptor === undefined) {
        fault(res, 500, "blob_invalid", "the tape returned no address for the descriptor")
        return
      }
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
        // §9: erasure is the death of a key — the descriptor stands as its tombstone
        fault(res, 410, "blob_shredded", "the payload's key is dead; the descriptor stands as its tombstone")
        return
      }
      // the payload POURS out — a video never stands whole in memory, and
      // a Range answers 206 so a player can seek; an address is a
      // checksum, so every answer is immutable and cacheable forever
      const size = block.body.size
      const shared = {
        "content-type": block.body.mediaType,
        "accept-ranges": "bytes",
        "cache-control": "public, max-age=31536000, immutable",
        "access-control-allow-origin": "*",
      }
      const asked = rangeOf(req.headers["range"], size)
      if (asked === "unsatisfiable") {
        res.writeHead(416, { ...shared, "content-range": `bytes */${size}` })
        res.end()
        return
      }
      const { start, end } = asked ?? { start: 0, end: size }
      if (asked === undefined) res.writeHead(200, { ...shared, "content-length": size })
      else res.writeHead(206, { ...shared, "content-length": end - start, "content-range": `bytes ${start}-${end - 1}/${size}` })
      for await (const chunk of bytes.serve(block.body.blob, start, end)) {
        if (!res.write(Buffer.from(chunk))) await new Promise((drained) => res.once("drain", drained))
      }
      res.end()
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
      const plain =
        deps.disk !== undefined &&
        segments.length > 1 &&
        segments[0] === DISK_REGISTER &&
        segments.slice(1).every((held) => held !== "" && held !== "." && held !== ".." && !held.includes("\\"))
      const at = plain ? fileInside(deps.disk as string, segments.slice(1)) : undefined
      if (at === undefined) {
        fault(res, 404, "file_unknown", "GET /file?path=disk/… — a standing file's path, the very spelling load walks")
        return
      }
      const size = at.size
      const shared = {
        "content-type": mediaTypeOfPath(spelled),
        "accept-ranges": "bytes",
        "cache-control": "no-store",
        "access-control-allow-origin": "*",
      }
      const asked = rangeOf(req.headers["range"], size)
      if (asked === "unsatisfiable") {
        res.writeHead(416, { ...shared, "content-range": `bytes */${size}` })
        res.end()
        return
      }
      const { start, end } = asked ?? { start: 0, end: size }
      if (asked === undefined) res.writeHead(200, { ...shared, "content-length": size })
      else res.writeHead(206, { ...shared, "content-length": end - start, "content-range": `bytes ${start}-${end - 1}/${size}` })
      for await (const chunk of createReadStream(at.path, { start, end: end - 1 })) {
        if (!res.write(chunk)) await new Promise((drained) => res.once("drain", drained))
      }
      res.end()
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

    fault(res, 404, "route_unknown", "GET /trace · GET /closure?root= · POST /closure · POST /send · POST /blob · GET /blob?descriptor= · GET /file?path= · POST /interrupt · POST /close · WS /events")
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
