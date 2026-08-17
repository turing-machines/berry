import { createServer } from "node:http"
import type { IncomingMessage, Server, ServerResponse } from "node:http"
import type { JsonValue } from "../core/json.ts"
import { asFault, fault, isFault, jsonOf } from "../core/fault.ts"
import { decodeBundle, rootsOf } from "../core/bundle.ts"
import type { SignatureValue } from "../core/sign.ts"
import { decodeSignatureValue, verifySignature } from "../core/sign.ts"
import type { HeadName } from "../core/names.ts"
import { ROOT_HEAD } from "../core/names.ts"
import type { Log } from "../ports/log.ts"
import { SILENT } from "../ports/log.ts"
import type { Machine } from "../machine/machine.ts"
import { BUNDLE_BODY, json, readBytes } from "./http.ts"

/**
 * The outward listener (§10 the HTTP door): ONE door open to the
 * network — the signed closure landing, nothing else. Transport only
 * (§11.14): parse bytes, verify at the threshold, call Machine's one
 * closure ingress — the same landing mechanism as the loopback door,
 * never a second. The narrowed contract: the §5.6 bundle bytes in the
 * body, the canonical signature value in `x-berry-signature`, exactly
 * one root and it IS the signature's `over` (one letter, one seal), the
 * key among the composition peers, the delivery to the composition
 * reception head — a peer never chooses a head. Every refusal is a
 * model-facing teaching (§14.10): a foreign MODEL reads these bodies
 * through its courier's pipes.
 */

/** One admitted peer: the public key that may deliver, and the
 * composition's own label for it — authority is the key's, naming is
 * the label's; a hash proves integrity, not real-world identity (§3.4). */
export type Peer = Readonly<{ key: string; label?: string }>

export type FederationDeps = Readonly<{
  machine: Machine
  port: number
  /** The bind address; default every interface — this door exists to
   * face the network, and composition walls it further (a reverse
   * proxy, a private interface) when it must. */
  host?: string
  /** The composition authority (§19.3): who may deliver. Empty refuses
   * every knock — a hermit machine is lawful. */
  peers: readonly Peer[]
  /** §5.6: where foreign deliveries land; default the root head. */
  head?: HeadName
  /** §18.3: the `server.federation` channel; unwired says nothing. */
  log?: Log
}>

/** The signature rides the request head as the canonical JSON of the
 * one §15 value — ASCII by construction (hex and a digest), so the
 * header lane carries it whole. */
export const SIGNATURE_HEADER = "x-berry-signature"

type SealReading = Readonly<{ signature: SignatureValue }> | Readonly<{ status: number; fault: JsonValue }>

const readSignatureHeader = (raw: string | readonly string[] | undefined): SealReading => {
  if (typeof raw !== "string" || raw.length === 0) {
    return {
      status: 401,
      fault: {
        code: "delivery_unsigned",
        detail: {
          expected: `${SIGNATURE_HEADER}: the canonical { over, alg, key, sig } JSON`,
          mend: "sign the delivery root with sys_sign and send its signature value in this header",
        },
      },
    }
  }
  let parsed: JsonValue
  try {
    parsed = JSON.parse(raw) as JsonValue
  } catch {
    return { status: 400, fault: { code: "signature_invalid", detail: { expected: "well-formed JSON in the signature header" } } }
  }
  try {
    return { signature: decodeSignatureValue(parsed) }
  } catch (error) {
    return { status: 400, fault: jsonOf(asFault(error, "signature_invalid")) }
  }
}

export const startFederationDoor = async (deps: FederationDeps): Promise<Readonly<{ port: number; close: () => Promise<void> }>> => {
  const log = deps.log ?? SILENT
  const head = deps.head ?? ROOT_HEAD
  const server: Server = createServer((req, res) => {
    const startedAt = Date.now()
    res.on("finish", () => {
      log.info("request", { method: req.method ?? "", path: (req.url ?? "/").split("?")[0], status: res.statusCode, ms: Date.now() - startedAt })
    })
    void handle(deps, head, req, res).catch((error) => {
      const failure = asFault(error, "server_failed")
      if (res.headersSent) {
        res.end()
        return
      }
      json(res, 500, { fault: jsonOf(failure) })
    })
  })
  await new Promise<void>((resolve) => server.listen(deps.port, deps.host ?? "0.0.0.0", resolve))
  const address = server.address()
  const port = typeof address === "object" && address !== null ? address.port : deps.port
  return {
    port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((e) => (e ? reject(e) : resolve()))
        server.closeAllConnections()
      }),
  }
}

const handle = async (deps: FederationDeps, head: HeadName, req: IncomingMessage, res: ServerResponse): Promise<void> => {
  const url = new URL(req.url ?? "/", "http://localhost")
  if (req.method !== "POST" || url.pathname !== "/closure") {
    return json(res, 404, {
      fault: {
        code: "route_unknown",
        detail: { route: `${req.method} ${url.pathname}`, expected: "POST /closure — this door accepts signed closure deliveries and nothing else" },
      },
    })
  }
  // Order at the threshold (§10.D5): seal present → cap → bundle whole → one
  // root equal to `over` → key admitted → seal verifies → the one
  // ingress. Cheap checks first; nothing lands before the last.
  const read = readSignatureHeader(req.headers[SIGNATURE_HEADER])
  if ("fault" in read) return json(res, read.status, { fault: read.fault })
  const sealed = read.signature
  let body: Uint8Array
  try {
    body = await readBytes(req, BUNDLE_BODY)
  } catch (error) {
    return json(res, 413, { fault: jsonOf(asFault(error, "bundle_too_large")) })
  }
  let bundle: ReturnType<typeof decodeBundle>
  try {
    bundle = decodeBundle(body) // §5.6: self-verifying — a flipped byte is undecodable, not a smaller bundle
  } catch (error) {
    return json(res, 400, { fault: jsonOf(asFault(error, "bundle_undecodable")) })
  }
  const roots = rootsOf(bundle.blocks)
  if (roots.length !== 1 || roots[0] !== sealed.over) {
    return json(res, 400, {
      fault: {
        code: "delivery_root_mismatch",
        detail: {
          expected: sealed.over,
          observed: [...roots],
          mend: "one letter, one root, one seal: sign the delivery root and send exactly its closure",
        },
      },
    })
  }
  const peer = deps.peers.find((candidate) => candidate.key === sealed.key)
  if (peer === undefined) {
    return json(res, 403, {
      fault: {
        code: "peer_unknown",
        detail: { key: sealed.key, mend: "ask this machine's operator to admit your public key" },
      },
    })
  }
  if (!verifySignature(sealed)) {
    return json(res, 401, {
      fault: {
        code: "delivery_unverified",
        detail: { over: sealed.over, key: sealed.key, mend: "the seal does not verify over this root; re-sign the root you are actually sending" },
      },
    })
  }
  let landed
  try {
    landed = await deps.machine.ingressClosure(bundle, head, { signature: sealed, ...(peer.label === undefined ? {} : { peer: peer.label }) })
  } catch (error) {
    if (!isFault(error)) throw error
    return json(res, 400, { fault: jsonOf(error.fault) })
  }
  if (landed.delivery !== undefined) {
    // The closure landed; only the delivery failed — two facts, separated.
    return json(res, 409, { roots: [...landed.roots], fault: jsonOf(landed.delivery) })
  }
  if (landed.delivered === undefined) {
    // Unreachable by construction: this door ALWAYS asks delivery to
    // the reception head, so the machine answers delivered xor
    // delivery. A third state is the machine's own defect — asserted
    // as such (the 500 road), never dressed as a lawful refusal the
    // sender could act on.
    throw fault("closure_answer_incomplete", { expected: "delivered xor delivery when a delivery head was asked" })
  }
  // The receipt: the arrival evidence block's own id — the sender's
  // courier prints it and the sending model reads a durable claim.
  return json(res, 200, { landed: landed.delivered.block, head: landed.delivered.head, roots: [...landed.roots] })
}
