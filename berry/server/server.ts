import { createServer } from "node:http"
import type { IncomingMessage, Server, ServerResponse } from "node:http"
import { WebSocketServer } from "ws"
import type { WebSocket } from "ws"
import type { Draft, HeadId } from "../tape/block.ts"
import { decodeBlock, encodeDraft, reservedHead } from "../tape/block.ts"
import { mintHash } from "../tape/hash.ts"
import { reach } from "../machine/fold.ts"
import type { Machine } from "../machine/machine.ts"
import type { Port } from "../world/port.ts"
import type { WatchableTape } from "./watch.ts"
import type { ClosurePage, HeadsPage, HeadSummary, Notice, TracePage, WireBlock } from "./wire.ts"
import { BEAT_MS } from "./wire.ts"
import { logOf } from "../infra/log.ts"

const log = logOf("door")

/**
 * The door (§8): plain JSON HTTP for every read and write, one WebSocket
 * for notices. Notices carry no data — a write lands, the touched head is
 * named, the client re-reads its doors. Nobody steps the machine from
 * here: a port write enqueues, and the door kicks one settle whose faults
 * come back as notices, never as silence.
 */

export type ServerDeps = Readonly<{
  machine: Machine
  port: Port
  tape: WatchableTape
  model: string
  /** Extra allowed Origin values beside loopback; native clients send none. */
  origins?: readonly string[]
}>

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

const readBody = (req: IncomingMessage): Promise<unknown> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on("data", (chunk: Buffer) => {
      size += chunk.length
      if (size > 1_000_000) reject(new Error("body over 1MB"))
      else chunks.push(chunk)
    })
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"))
      } catch {
        reject(new Error("body is not JSON"))
      }
    })
    req.on("error", reject)
  })

const field = (body: unknown, name: string): string | undefined => {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return undefined
  const held = (body as { [key: string]: unknown })[name]
  return typeof held === "string" && held !== "" ? held : undefined
}

export const serve = (deps: ServerDeps): Server => {
  const { machine, port, tape, model } = deps
  const extra = deps.origins ?? []
  const sockets = new Set<WebSocket>()

  const broadcast = (notice: Notice): void => {
    const text = JSON.stringify(notice)
    for (const socket of sockets) if (socket.readyState === socket.OPEN) socket.send(text)
  }

  // THE TAPE ACTIVATES, the wire included: every landed write names its head
  tape.watch((hash) => {
    const block = machine.read(hash)
    if (block !== undefined) broadcast({ kind: "tape", head: block.head as string, tip: hash as string })
  })

  // the door never steps; it kicks one settle and reports its faults loudly
  const kick = (): void => {
    machine.settle().catch((error: unknown) => {
      log.fault("settle_failed", { hint: String(error).slice(0, 300) })
      broadcast({ kind: "fault", code: "settle_failed", hint: String(error).slice(0, 300) })
    })
  }

  const summaryOf = (name: HeadId): HeadSummary | undefined => {
    const state = machine.headOf(name)
    if (state === undefined) return undefined
    return {
      name: name as string,
      tip: state.tip as string,
      status: state.status,
      queued: state.inputQueue.length,
      debt: state.inputQueue.length > 0 || machine.read(state.tip)?.body.kind === "result",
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

    if (route === "GET /heads") {
      const heads = machine
        .heads()
        .map((name) => summaryOf(name))
        .filter((held): held is HeadSummary => held !== undefined)
      answer(res, 200, { model, heads } satisfies HeadsPage)
      return
    }

    if (route === "GET /trace") {
      const name = url.searchParams.get("head") ?? ""
      const state = machine.headOf(name as HeadId)
      if (state === undefined) {
        fault(res, 404, "head_unknown", "list heads at GET /heads; boot a new one at POST /boot")
        return
      }
      const trace: WireBlock[] = []
      for (const hash of tape.scan()) {
        const block = machine.read(hash)
        if (block !== undefined && block.head === (name as HeadId)) trace.push(block)
      }
      answer(res, 200, {
        head: name,
        status: state.status,
        tip: state.tip as string,
        trace,
        queue: state.inputQueue.map((held) => held as string),
        state: {
          bindings: Object.fromEntries([...state.bindings].map(([bound, pin]) => [bound, pin as string])),
          config: {
            ...(state.config.system === undefined ? {} : { system: state.config.system as string }),
            ...(state.config.model === undefined ? {} : { model: state.config.model as string }),
            ...(state.config.after === undefined ? {} : { after: state.config.after as string }),
            ...(state.config.tools === undefined ? {} : { tools: [...state.config.tools] }),
          },
        },
      } satisfies TracePage)
      return
    }

    if (route === "POST /closure") {
      const body = await readBody(req)
      const records = (body as { records?: unknown }).records
      if (!Array.isArray(records) || records.length === 0) {
        fault(res, 400, "closure_invalid", "POST /closure { records: [...] } — leaves before roots, 1MB per bundle")
        return
      }
      // the bundle lands whole or not at all: every record must read back
      // as itself before the first append
      const drafts: Draft[] = []
      const landing = new Set<string>()
      for (const [index, held] of records.entries()) {
        const draft = held as Draft
        // decodeBlock validates the record's shape; the id is carried, not
        // checked, so a placeholder address serves the validation
        const bytes = encodeDraft(draft)
        if (decodeBlock(("sha256:" + "0".repeat(64)) as never, bytes) === undefined) {
          fault(res, 400, "closure_invalid", `record #${index} is not a record — nothing landed`)
          return
        }
        // the closure door lands STANDING DATA only: a trace record forged
        // here would fold as truth — inputs enter through /send, heads
        // through /boot (§8: the port is the trust boundary)
        if (!reservedHead(draft.head as string) || draft.provenance !== "world") {
          fault(res, 400, "closure_forbidden", `record #${index}: this door lands seed-namespace records with world provenance only — nothing landed`)
          return
        }
        // leaves before roots, enforced: every edge points at what stands
        for (const parent of draft.parents) {
          if (!landing.has(parent as string) && machine.read(parent) === undefined) {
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
      if (machine.read(root as never) === undefined) {
        fault(res, 404, "root_unknown", "GET /closure?root=sha256:… — the root must be a landed record")
        return
      }
      const held = reach(machine.read, root as never)
      const records: WireBlock[] = []
      for (const hash of tape.scan()) {
        if (held.has(hash)) {
          const block = machine.read(hash)
          if (block !== undefined) records.push(block)
        }
      }
      answer(res, 200, { root, records } satisfies ClosurePage)
      return
    }

    if (route === "POST /boot") {
      const body = await readBody(req)
      const name = field(body, "head")
      if (name === undefined) {
        fault(res, 400, "head_missing", "POST /boot { head, input? } — head is the new head's address")
        return
      }
      if (machine.headOf(name as HeadId) !== undefined) {
        fault(res, 409, "head_name_taken", "restart does not exist: send to it, close it, or boot a new name")
        return
      }
      port.boot(name as HeadId, field(body, "input"))
      log.info("boot", { head: name })
      kick()
      answer(res, 201, { head: name })
      return
    }

    if (route === "POST /send") {
      const body = await readBody(req)
      const name = field(body, "head")
      const text = field(body, "text")
      if (name === undefined || text === undefined) {
        fault(res, 400, "send_invalid", "POST /send { head, text }")
        return
      }
      const state = machine.headOf(name as HeadId)
      if (state === undefined) {
        fault(res, 404, "head_unknown", "boot it first at POST /boot")
        return
      }
      if (state.status !== "open") {
        fault(res, 409, "head_closed", "the trace stays readable but takes no input; boot a new head for new work")
        return
      }
      port.deliver(name as HeadId, text)
      log.info("send", { head: name })
      kick()
      answer(res, 202, { head: name })
      return
    }

    if (route === "POST /close") {
      const body = await readBody(req)
      const name = field(body, "head")
      if (name === undefined) {
        fault(res, 400, "head_missing", "POST /close { head }")
        return
      }
      const state = machine.headOf(name as HeadId)
      if (state === undefined) {
        fault(res, 404, "head_unknown", "nothing to close")
        return
      }
      if (state.status !== "open") {
        answer(res, 200, { head: name, status: "already-closed" })
        return
      }
      port.close(name as HeadId)
      log.info("close", { head: name })
      answer(res, 200, { head: name, status: "closed" })
      return
    }

    if (route === "GET /events") {
      fault(res, 426, "upgrade_required", "GET /events speaks WebSocket — connect with a ws client")
      return
    }

    fault(res, 404, "route_unknown", "GET /heads · GET /trace?head= · GET /closure?root= · POST /closure · POST /boot · POST /send · POST /close · WS /events")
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
