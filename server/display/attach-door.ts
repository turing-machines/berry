import type { IncomingMessage, ServerResponse } from "node:http"
import type { Duplex } from "node:stream"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import type { AttachMessage, AttachRegister } from "../../machine/display/attach.ts"
import { json, readJson } from "../door-util.ts"
import { acceptWebSocket } from "../ws.ts"

/**
 * The attach door (§12) — pure transport over the AttachRegister. Two
 * audiences, told apart by which capability their token opens, both
 * over WebSocket at `/attach/<token>`:
 *
 *  - the DRIVE token (machine-minted at spawn, handed only through
 *    the program's environment) opens the PURE wire: every frame
 *    crosses the relay verbatim, so a standard driving tool
 *    (Playwright `connectOverCDP`, any debugger-attach client) plugs
 *    in unmodified. Its guard verdicts answer at POST
 *    `/attach/<drive>/guard`.
 *  - the HOST token (machine-minted, served through /processes to
 *    the glass alone) opens the FRAMED wire — always Berry client
 *    software, stating its identity and offer as query parameters
 *    (`?client=...&offer=...`; §12.8 enforces both at the session):
 *    a `0`-prefixed frame carries relay bytes, a `1`-prefixed text
 *    frame carries machine control (`{"focus": {"interacted": true}}`
 *    claims, `{"focus": {"present": true}}` renews, anything else
 *    releases — §12.11's split — inbound; `{"status"|"end": ...}`
 *    outbound).
 *
 * Driving bytes and native input never touch the record; nothing here
 * commits. Unknown tokens close the socket whole — a capability
 * either opens its side or nothing.
 */

/** One reassembled driving message — bounded generously; a CDP
 * screenshot answer is megabytes, a runaway peer is not. */
const ATTACH_MESSAGE_BYTES = 64 * 1024 * 1024
const GUARD_BODY_BYTES = 64 * 1024

const RELAY_PREFIX = 0x30
const CONTROL_PREFIX = 0x31

const tokenOf = (url: URL): Readonly<{ token: string; route: string }> => {
  const rest = url.pathname.slice("/attach/".length)
  const slash = rest.indexOf("/")
  return { token: slash < 0 ? rest : rest.slice(0, slash), route: slash < 0 ? "" : rest.slice(slash + 1) }
}

/** The one entry for every /attach/ HTTP request — today that is the
 * guard seam; the wires themselves arrive as upgrades below. */
export const handleAttach = async (attaches: AttachRegister, req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> => {
  const { token, route } = tokenOf(url)
  const session = attaches.driveSession(token)
  if (session === undefined) {
    json(res, 404, { fault: { code: "attach_unknown", detail: { expected: "a live attach token" } } })
    return
  }
  if (req.method === "POST" && route === "guard") {
    const body = await readJson(req, GUARD_BODY_BYTES)
    if (body === undefined) {
      json(res, 400, { fault: { code: "body_invalid", detail: { expected: "well-formed JSON" } } })
      return
    }
    json(res, 200, session.guard(isJsonObject(body) ? (body["phase"] as JsonValue) : null))
    return
  }
  json(res, 404, { fault: { code: "route_unknown", detail: { expected: "a declared attach route" } } })
}

/** The one entry for every /attach/ upgrade — the socket is TAKEN
 * whatever the path: accepted, refused as a WebSocket, or destroyed.
 * A returned-boolean contract once left the not-taken arm to a caller
 * that ignored it, and a sub-routed upgrade hung to client timeout. */
export const handleAttachUpgrade = (attaches: AttachRegister, req: IncomingMessage, socket: Duplex, url: URL): void => {
  const { token, route } = tokenOf(url)
  if (route !== "") {
    socket.destroy() // a sub-routed upgrade is no wire — closed whole, never left hanging
    return
  }

  const drive = attaches.driveSession(token)
  if (drive !== undefined) {
    const ws = acceptWebSocket(req, socket, ATTACH_MESSAGE_BYTES)
    if (ws === undefined) return
    // §12.8 rendezvous: a driver with no host WAITS at the session's
    // bounded barrier instead of losing to normal client startup; the
    // session closes it stating the reserved offer past the bound.
    const detach = drive.attachDriver({
      relay: (message: AttachMessage) => ws.send(message.data, message.binary),
      close: (code, reason) => ws.close(code, reason),
    })
    if (detach === undefined) return // the session already ended, closed stating it
    ws.onMessage((message) => drive.fromDriver({ binary: message.binary, data: message.data }))
    ws.onClose(detach)
    return
  }

  const host = attaches.hostSession(token)
  if (host !== undefined) {
    const ws = acceptWebSocket(req, socket, ATTACH_MESSAGE_BYTES)
    if (ws === undefined) return
    // §12.8 tenancy and reservation: the host wire STATES who hosts
    // and WHICH OFFER it fulfills (?client=...&offer=...) — the
    // session enforces both at the relay boundary: a mismatched offer
    // never hosts, a held tenancy refuses a stranger, so no client-
    // side courtesy carries the law. A stated name is bounded, never
    // trusted beyond arbitration.
    const stated = url.searchParams.get("client")
    const statedOffer = url.searchParams.get("offer")
    const detach = host.attachHost(
      {
        relay: (message: AttachMessage) => {
          const framed = Buffer.alloc(message.data.byteLength + 1)
          framed[0] = RELAY_PREFIX
          Buffer.from(message.data).copy(framed, 1)
          ws.send(framed, message.binary)
        },
        control: (event, data) => ws.send(Buffer.from(`1${JSON.stringify({ [event]: data })}`), false),
        close: (code, reason) => ws.close(code, reason),
      },
      stated === null || stated === "" ? undefined : stated.slice(0, 40),
      statedOffer === null ? undefined : statedOffer.slice(0, 64),
    )
    if (detach === undefined) return // refused at the boundary, closed stating the law
    ws.onMessage((message) => {
      if (message.data.byteLength === 0) return
      const prefix = message.data[0]
      const body = message.data.subarray(1)
      if (prefix === RELAY_PREFIX) {
        host.fromHost({ binary: message.binary, data: body })
        return
      }
      if (prefix === CONTROL_PREFIX && !message.binary) {
        let control: JsonValue
        try {
          control = JSON.parse(Buffer.from(body).toString("utf8")) as JsonValue
        } catch {
          return
        }
        // §12.11 on the wire: the client states WHICH kind of hand it
        // sensed — `interacted` (real input) may create the claim,
        // `present` (OS focus held) only renews one, anything else
        // releases. The split is enforced at the machine seam, so a
        // client cannot mint a claim from mere presence.
        if (isJsonObject(control) && isJsonObject(control["focus"])) {
          const focus = control["focus"]
          const kind = focus["interacted"] === true ? "interacted" : focus["present"] === true ? "present" : "release"
          const answer = host.userFocus(kind)
          ws.send(Buffer.from(`1${JSON.stringify({ status: answer })}`), false)
        }
      }
    })
    ws.onClose(detach)
    return
  }

  // Unknown token: refuse as a WebSocket refusal, not a hang.
  socket.destroy()
}
