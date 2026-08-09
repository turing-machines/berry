import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import { isFault } from "../core/fault.ts"
import { type BlockId, blockIdFromText } from "../core/codec.ts"
import { MESSAGE_TYPE, PROCESS_TYPE, type Block } from "../core/block.ts"
import { decodeMessage, messageReferencedBlocks } from "../core/message.ts"
import { isMediaType } from "../core/blob.ts"
import { processReferencedBlocks } from "../core/process.ts"
import { headNameFrom } from "../core/names.ts"
import type { Machine } from "../machine/machine.ts"
import type { HeadActivity } from "../machine/types.ts"
import { type Log, nullLog } from "../ports/log.ts"
import { withDiagnostics } from "./page-diagnostics.ts"
import type { EventHub } from "./events.ts"

/**
 * The driving subsystem: it enters Machine only through ingress (submit,
 * interrupt) and its read API, holds no machine state, and never touches
 * ports or stores directly — enforced by the dependency law test.
 */
export type ServerInfo = Readonly<{
  /** The seed Head this deployment fronts; surfaces default to it. */
  root: string
  /** The default model label for display; bindings may override per turn. */
  model: string
}>

const readBody = async (request: IncomingMessage): Promise<JsonValue> => {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  const text = Buffer.concat(chunks).toString("utf8")
  if (text === "") return {}
  try {
    return JSON.parse(text) as JsonValue
  } catch {
    return {}
  }
}

const json = (response: ServerResponse, status: number, value: JsonValue): void => {
  response.writeHead(status, { "content-type": "application/json" })
  response.end(JSON.stringify(value))
}

/** The display projection of a block. Provenance rides along so surfaces can
 * separate what the model and the user said from machine-authored records. */
const blockView = (block: Block): JsonValue => ({
  id: block.id,
  type: block.type,
  payload: block.payload,
  provenance: block.provenance as unknown as JsonValue,
})

/** Browser surfaces live on another origin (the app dev server); the API is
 * origin-neutral, so preflight and simple CORS are answered here. */
const CORS_HEADERS: Readonly<{ [header: string]: string }> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type",
}

/** Every TEXT leaving through a door passes the redactor — the streamed
 * preview is no exception (§10, same law as blob egress). */
const activityView = (activity: HeadActivity, redact: (text: string) => string): JsonValue =>
  (activity.streamed === undefined
    ? activity
    : { ...activity, streamed: redact(activity.streamed) }) as unknown as JsonValue

/** Attachment ingress caps: larger or more numerous artifacts belong in the
 * workspace and enter through import_file. */
const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024
const MAX_ATTACHMENT_COUNT = 10

/** A screen event's admitted size: an act description, never a payload. */
const MAX_EVENT_BYTES = 64 * 1024

/**
 * Screen ingress reader (§7): what a surface has to say ABOUT a screen.
 * Two things, one door, because both are the surface speaking about one
 * block: an EVENT — a user act on a rendered screen — or a FAULT, what
 * the surface could not draw. The author is the only one who can mend an
 * interface and the only one who cannot see it, so the report travels the
 * same road the act does and earns the same turn.
 *
 * The screen is the BLOCK the surface rendered — a bare id string or a
 * `{ block }` address both read. The rest is the surface's own JSON.
 */
export const readScreenEvent = (
  body: JsonValue,
): Readonly<{ screen: BlockId; said: "event" | "fault"; value: JsonValue }> | undefined => {
  if (!isJsonObject(body)) return undefined
  const said = body["event"] !== undefined ? "event" : body["fault"] !== undefined ? "fault" : undefined
  if (said === undefined) return undefined
  const raw = body["screen"]
  const text = typeof raw === "string" ? raw : isJsonObject(raw) && typeof raw["block"] === "string" ? raw["block"] : undefined
  if (text === undefined) return undefined
  try {
    return { screen: blockIdFromText(text), said, value: body[said] as JsonValue }
  } catch {
    return undefined
  }
}

/** Every TEXT entering through a door passes the redactor (§10). A JSON
 * event scrubs as its serialization; a mark that breaks the shape refuses
 * the event instead of landing a half-scrubbed act. */
export const scrubJson = (redact: (text: string) => string, value: JsonValue): JsonValue | undefined => {
  const scrubbed = redact(JSON.stringify(value))
  try {
    return JSON.parse(scrubbed) as JsonValue
  } catch {
    return undefined
  }
}

export const makeServer = (
  machine: Machine,
  events: EventHub,
  info: ServerInfo,
  redact: (text: string) => string = (text) => text,
  logPlane: Log = nullLog,
): Server => {
  const log = logPlane.channel("server.http")
  return createServer(async (request, response) => {
    // ONE place counts every door, because a door that logged itself would
    // be a door someone forgets to add the line to. What a surface asked
    // for and what it got is the whole account of the ingress plane.
    const began = Date.now()
    response.on("finish", () => {
      const ms = Date.now() - began
      const line = { method: request.method, url: request.url, status: response.statusCode, ms }
      if (response.statusCode >= 500) log.error("door failed", line)
      else if (response.statusCode >= 400) log.warn("door refused", line)
      else log.debug("door", line)
    })
    /**
     * BYTE EGRESS (§7), the only one: text-decodable bytes pass the
     * redactor, binary flows exact, text says its encoding, and Range
     * requests serve the media players. Every door that hands bytes to a
     * reader hands them through here — a second copy of this law would
     * scrub or label differently at one of them.
     */
    const serveBlob = async (
      id: BlockId,
      request: IncomingMessage,
      response: ServerResponse,
      /** Live-page decoration (the diagnostics prelude). A program
       * materializing bytes asks for the graph's exact content (`?raw`);
       * redaction is NOT decoration and never switches off. */
      decorate = true,
    ): Promise<void> => {
      const blob = await machine.blobBytes(id)
      if (blob === undefined) {
        json(response, 404, { error: "blob_not_found" })
        return
      }
      // ONE decode decides "is this text" for the whole door: what decodes
      // passes the redactor and may claim a charset; what does not stays
      // exact — a credential inside binary is not text to scrub, and a
      // charset label over bytes that never decoded would be a lie.
      let decoded: string | undefined
      try {
        decoded = new TextDecoder("utf-8", { fatal: true }).decode(blob.bytes)
      } catch {
        decoded = undefined
      }
      const html = blob.mediaType === "text/html"
      let bytes: Uint8Array = blob.bytes
      if (decoded !== undefined) {
        // A LIVE PAGE GETS EYES AND A VOICE (§7): what fails inside it
        // comes back to its author instead of dying in a console nobody
        // has open. What it may load is not policed — the page runs in
        // the user's space, and a hosted wall is the container's.
        const text = redact(decoded)
        bytes = new TextEncoder().encode(html && decorate ? withDiagnostics(text) : text)
      }
      const total = bytes.byteLength
      // Text says its encoding or the browser guesses — and a guess decodes
      // UTF-8 as Latin-1: a live screen showed its own title mangled. The
      // graph stores UTF-8, and a stored type is bare `type/subtype` (core
      // refuses parameters), so the charset is the door's word to say.
      const textual =
        decoded !== undefined &&
        (/^text\//.test(blob.mediaType) || /(\+|\/)(json|xml|javascript)$/.test(blob.mediaType))
      const declared = textual ? `${blob.mediaType}; charset=utf-8` : blob.mediaType
      const common = {
        "content-type": declared,
        "accept-ranges": "bytes",
        "content-disposition": `inline; filename="${id.slice(7, 19)}"`,
      }
      const range = typeof request.headers.range === "string" ? /^bytes=(\d*)-(\d*)$/.exec(request.headers.range) : null
      if (range !== null && (range[1] !== "" || range[2] !== "")) {
        let start = range[1] === "" ? total - Number(range[2]) : Number(range[1])
        const end = range[1] !== "" && range[2] !== "" ? Math.min(Number(range[2]), total - 1) : total - 1
        if (start < 0) start = 0
        if (start > end || start >= total) {
          response.writeHead(416, { "content-range": `bytes */${total}` })
          response.end()
          return
        }
        response.writeHead(206, {
          ...common,
          "content-range": `bytes ${start}-${end}/${total}`,
          "content-length": String(end - start + 1),
        })
        response.end(Buffer.from(bytes.slice(start, end + 1)))
        return
      }
      response.writeHead(200, { ...common, "content-length": String(total) })
      response.end(Buffer.from(bytes))
    }

    const url = new URL(request.url ?? "/", "http://localhost")
    const segments = url.pathname.split("/").filter((s) => s !== "")
    for (const header of Object.keys(CORS_HEADERS)) response.setHeader(header, CORS_HEADERS[header]!)
    try {
      if (request.method === "OPTIONS") {
        response.writeHead(204)
        response.end()
        return
      }
      if (request.method === "GET" && url.pathname === "/info") {
        return json(response, 200, { root: info.root, model: info.model })
      }
      if (request.method === "GET" && url.pathname === "/events") {
        events.subscribe(response)
        return
      }
      if (request.method === "POST" && url.pathname === "/surfaces") {
        // A surface states what it is and what it can draw (§7). The
        // statement is the surface's own — the port publishes it verbatim
        // (scrubbed and capped) and asserts nothing on its behalf, so a
        // display that renders nothing teaches the model nothing.
        const body = await readBody(request)
        if (!isJsonObject(body) || typeof body["name"] !== "string" || typeof body["statement"] !== "string") {
          return json(response, 400, { error: "surface_body_invalid", expected: "{ name, statement }" })
        }
        machine.announce(body["name"], redact(body["statement"]))
        return json(response, 200, { announced: body["name"] })
      }
      if (request.method === "GET" && segments[0] === "ui" && segments.length >= 2) {
        // A FILE TREE's virtual origin (§11): the manifest block is the
        // origin, its paths are the files. This is what lifts the
        // one-self-contained-file ceiling — inside these pages a relative
        // path resolves, so modules, styles and data load as they do
        // anywhere else. The manifest's own reader refuses a path that
        // could climb out, so no lookup here walks anything: a path is
        // found in the map or it is not found at all.
        const id = blockIdFromText(decodeURIComponent(segments[1]!))
        const manifest = await machine.tree(id)
        if (manifest === undefined) return json(response, 404, { error: "tree_not_found", tree: segments[1]! })
        const wanted = segments.slice(2).map((segment) => decodeURIComponent(segment)).join("/")
        const path = wanted === "" ? manifest.entry : wanted
        const file = manifest.files.find((entry) => entry.path === path)?.block
        if (file === undefined) {
          return json(response, 404, {
            error: "file_not_in_tree",
            tree: segments[1]!,
            path: wanted,
            available: manifest.files.map((entry) => entry.path),
          })
        }
        // A bare tree address is its entry, and the entry must be
        // reached by a path — a page whose own origin is a directory
        // resolves its siblings; one served AT the directory would not.
        if (wanted === "") {
          response.writeHead(302, { location: `/ui/${segments[1]!}/${path!}` })
          response.end()
          return
        }
        return await serveBlob(file, request, response)
      }
      if (request.method === "GET" && segments[0] === "blobs" && segments.length === 2) {
        // Byte egress (§7): addressed by blob-BLOCK id. One door, one law —
        // the tree origin above serves its files through this same one.
        // `?raw` skips live-page decoration for programs materializing the
        // graph's exact bytes; redaction never switches off.
        return await serveBlob(
          blockIdFromText(decodeURIComponent(segments[1]!)),
          request,
          response,
          !url.searchParams.has("raw"),
        )
      }
      if (request.method === "GET" && segments[0] === "trees" && segments.length === 2) {
        // A tree's LISTING (§11): the files it holds and its screen entry,
        // read by the machine's one manifest reader. This is how a
        // workspace program materializes a tree — list here, bytes through
        // the one egress — instead of growing a second reader of the shape.
        const id = blockIdFromText(decodeURIComponent(segments[1]!))
        const manifest = await machine.tree(id)
        if (manifest === undefined) return json(response, 404, { error: "tree_not_found", tree: segments[1]! })
        return json(response, 200, {
          tree: id,
          ...(manifest.entry === undefined ? {} : { entry: manifest.entry }),
          files: manifest.files.map((file) => ({ path: file.path, block: file.block })) as unknown as JsonValue,
        })
      }
      if (request.method === "GET" && url.pathname === "/heads") {
        // Every Head, as a compositor reads them: what it is doing, and the
        // face it wears if one is PINNED (§7). The pin is a ref read; the
        // default face is derived where the whole page is already in hand,
        // so listing many Heads never walks many trajectories.
        const heads = await machine.heads()
        const listed = await Promise.all(
          heads.map(async (h) => {
            const face = await machine.ref(`screen/${h.name}`)
            return {
              name: h.name,
              tip: h.tip,
              status: h.status,
              queued: h.inputQueue.length,
              activity: activityView(machine.activityOf(h.name), redact),
              ...(face !== undefined ? { face } : {}),
            }
          }),
        )
        json(response, 200, listed as unknown as JsonValue)
        return
      }
      if (segments[0] === "heads" && segments.length >= 2) {
        const name = headNameFrom(decodeURIComponent(segments[1]!))
        if (request.method === "GET" && segments.length === 2) {
          const head = await machine.head(name)
          if (head === undefined) return json(response, 404, { error: "head_not_found" })
          // The activity register is read BEFORE the trajectory, never
          // after: a surface retires its streaming preview when the
          // machine reports no pass running, so "idle" must never be
          // newer than the blocks beside it. Read the other way round, a
          // pass settling mid-read would report idle with a trajectory
          // that does not yet hold its message, and the message would
          // blink out of the feed until the next read.
          const activity = activityView(machine.activityOf(name), redact)
          const trajectory = await machine.trajectory(name)
          // One level of message references resolved for display: landed
          // inputs, read results and descriptors live off the first-parent
          // chain, so the surface cannot render the feed without them.
          const linked: { [id: string]: JsonValue } = {}
          const resolveReferences = async (block: Block): Promise<readonly Block[]> => {
            let references: readonly BlockId[]
            if (block.type === MESSAGE_TYPE) {
              try {
                references = messageReferencedBlocks(decodeMessage(block.payload))
              } catch {
                return []
              }
            } else if (block.type === PROCESS_TYPE) {
              // A delivered process record may carry the artifact the model
              // produced (§7): the surface needs its blob descriptor or the
              // screen never renders.
              references = processReferencedBlocks(block.payload)
            } else {
              return []
            }
            const found: Block[] = []
            for (const id of references) {
              if (linked[id] !== undefined) continue
              const referenced = await machine.block(id)
              if (referenced !== undefined) {
                linked[id] = blockView(referenced) as unknown as JsonValue
                found.push(referenced)
              }
            }
            return found
          }
          for (const block of trajectory) {
            // Two levels, mirroring the content-unfold law: a landed input
            // references the enqueued message, which references its blobs —
            // the surface needs the blob descriptors to render attachments.
            for (const first of await resolveReferences(block)) {
              await resolveReferences(first)
            }
          }
          // The queue is part of the page: inputs the machine accepted but
          // has not landed yet must render too — a surface that reloads
          // mid-Step would otherwise hide what the user just said.
          for (const id of head.inputQueue) {
            if (linked[id] !== undefined) continue
            const queuedBlock = await machine.block(id)
            if (queuedBlock === undefined) continue
            linked[id] = blockView(queuedBlock)
            await resolveReferences(queuedBlock)
          }
          // The Head's FACE (§7), PINNED: `screen/<name>` names the screen
          // this Head stands behind, and re-pointing the ref IS the update —
          // the late-binding law the machine already has, applied to
          // display. Only the pin is decided here; a Head with no pin wears
          // its newest screen, and that derivation belongs to the surface
          // that already walks the page for it.
          const face = await machine.ref(`screen/${name}`)
          if (face !== undefined && linked[face] === undefined) {
            const pinnedBlock = await machine.block(face)
            if (pinnedBlock !== undefined) linked[face] = blockView(pinnedBlock) as unknown as JsonValue
          }
          return json(response, 200, {
            head: head as unknown as JsonValue,
            ...(face !== undefined ? { face } : {}),
            // The activity register rides every page read, so a surface that
            // just (re)connected mirrors the machine instead of guessing.
            activity,
            trajectory: trajectory.map(blockView) as unknown as JsonValue,
            linked: linked as unknown as JsonValue,
          })
        }
        if (request.method === "POST" && segments[2] === "input") {
          const body = await readBody(request)
          const text = isJsonObject(body) && typeof body["text"] === "string" ? body["text"] : ""
          if (text === "") return json(response, 400, { error: "text_required" })
          const urgent = isJsonObject(body) && body["urgent"] === true
          const block = urgent
            ? await machine.submitUrgent(name, text, "http")
            : await machine.submit(name, text, "http")
          return json(response, 200, { enqueued: block })
        }
        if (request.method === "POST" && segments[2] === "event") {
          // Screen ingress (§7): a user act on a rendered screen returns
          // through the same admission door as chat — one user message with
          // one JSON part naming the screen and carrying the act. The model
          // reads it as an event, not prose; the surface renders it as
          // machinery, not a bubble.
          const body = await readBody(request)
          const read = readScreenEvent(body)
          if (read === undefined) {
            return json(response, 400, {
              error: "event_body_invalid",
              expected: '{ screen: BlockId | { block }, event: <json> } or { screen, fault: <json> }',
            })
          }
          if (JSON.stringify(read.value).length > MAX_EVENT_BYTES) {
            return json(response, 413, { error: "event_too_large", max: MAX_EVENT_BYTES })
          }
          // The named screen must be a block this machine holds: a blob (a
          // rendered page) or a message (a spec card). One door for both
          // lanes — a second route for cards is how the paths diverge.
          const screen = await machine.block(read.screen)
          if (screen === undefined || (screen.type !== "blob" && screen.type !== MESSAGE_TYPE)) {
            return json(response, 404, { error: "screen_not_found", screen: read.screen })
          }
          const said = scrubJson(redact, read.value)
          if (said === undefined) {
            return json(response, 400, { error: "event_unscrubbable" })
          }
          // An identical event already WAITING coalesces in the queue
          // itself (core enqueue law, §13 meter repetition) — no door
          // needs a coalescing patch of its own.
          const value: JsonValue = { screen: { block: read.screen }, [read.said]: said }
          const block = await machine.submitJson(name, value, "screen")
          return json(response, 200, { enqueued: block })
        }
        if (request.method === "POST" && segments[2] === "interrupt") {
          await machine.interrupt(name)
          return json(response, 200, { interrupted: name })
        }
        if (request.method === "POST" && segments[2] === "compose") {
          // Byte ingress (§7): one submission = optional text plus files
          // (base64), landing as ONE user message with its blob blocks.
          const body = await readBody(request)
          if (!isJsonObject(body)) return json(response, 400, { error: "compose_body_invalid" })
          const text = typeof body["text"] === "string" ? body["text"] : ""
          const rawFiles = Array.isArray(body["files"]) ? body["files"] : []
          if (rawFiles.length > MAX_ATTACHMENT_COUNT) {
            return json(response, 400, { error: "too_many_files", max: MAX_ATTACHMENT_COUNT })
          }
          const files: { bytes: Uint8Array; mediaType: string; label: string }[] = []
          for (const raw of rawFiles) {
            if (!isJsonObject(raw) || typeof raw["data"] !== "string") {
              return json(response, 400, { error: "compose_file_invalid" })
            }
            const bytes = new Uint8Array(Buffer.from(raw["data"], "base64"))
            if (bytes.byteLength === 0) return json(response, 400, { error: "attachment_empty" })
            if (bytes.byteLength > MAX_ATTACHMENT_BYTES) {
              return json(response, 413, { error: "attachment_too_large", max: MAX_ATTACHMENT_BYTES })
            }
            const rawType = typeof raw["mediaType"] === "string" ? raw["mediaType"].split(";")[0]!.trim() : ""
            // The one media-type shape law (core/blob.ts): a second regex here once
            // drifted from it by a length cap.
            const mediaType = isMediaType(rawType) ? rawType : "application/octet-stream"
            const label = typeof raw["label"] === "string" && raw["label"] !== "" ? raw["label"].slice(0, 200) : "file"
            files.push({ bytes, mediaType, label })
          }
          if (text.trim() === "" && files.length === 0) return json(response, 400, { error: "submission_empty" })
          const block = await machine.submitComposite(name, text, files, "http")
          return json(response, 200, { enqueued: block })
        }
      }
      json(response, 404, { error: "not_found" })
    } catch (error) {
      if (isFault(error)) return json(response, 400, { error: error.fault as unknown as JsonValue })
      json(response, 500, { error: error instanceof Error ? error.message : "internal" })
    }
  })
}
