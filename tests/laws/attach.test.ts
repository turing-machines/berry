import { test } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { randomBytes } from "node:crypto"
import { connect } from "node:net"
import type { Socket } from "node:net"
import { setTimeout as sleepMs } from "node:timers/promises"
import type { JsonValue } from "../../core/json.ts"
import { Block, MESSAGE_TYPE, PROCESS_TYPE } from "../../core/block.ts"
import type { Bytes } from "../../core/codec.ts"
import { utf8 } from "../../core/codec.ts"
import { headNameFrom, processIdFor } from "../../core/names.ts"
import type { ProcessId, HeadName } from "../../core/names.ts"
import type { Process, ProcessEvent, Computer, Program, ProgramHome } from "../../ports/computer.ts"
import type { Model, ModelConfig, ModelEvent } from "../../ports/model.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { LineBridge } from "../../adapters/computer/line-bridge.ts"
import { Head } from "../../machine/head.ts"
import { Machine } from "../../machine/machine.ts"
import { SystoolTable } from "../../machine/systool-table.ts"
import { SYSTOOL_HANDLERS } from "../../machine/systools.ts"
import { ProcessManager } from "../../machine/process-manager.ts"
import {
  ATTACH_ENDED,
  ATTACH_HELD,
  ATTACH_HOST_ABSENT,
  ATTACH_HOST_DEPARTED,
  ATTACH_OFFER_MISMATCH,
  ATTACH_REPLACED,
  AttachRegister,
  AttachSession,
} from "../../machine/display/attach.ts"
import type { AttachMessage } from "../../machine/display/attach.ts"
import { CastRegister } from "../../machine/display/cast.ts"
import { SILENT } from "../../ports/log.ts"
import { handleAttach, handleAttachUpgrade } from "../../server/display/attach-door.ts"
import { startHttp } from "../../server/http.ts"

/**
 * The attach relay (§12): the client-hosted road of a view — the
 * application lives on the CLIENT, the human operates it natively,
 * and the driving program reaches it through the machine's agnostic
 * byte relay. THE ONE ENTRANCE: the view is PROVISIONED AT SPAWN,
 * RESERVED to an announced client offer, and the machine mints BOTH
 * tokens — the drive capability exists only in the register and the
 * program's environment, never on the record; the drive wire is the
 * pure foreign protocol, the host wire is framed and states its
 * client identity and offer; tenancy is enforced at the relay
 * boundary (never by client courtesy); a hostless driver waits at a
 * bounded rendezvous; focus claims are born of real interaction
 * only; every projection derives from the session's one snapshot.
 */

const main = headNameFrom("main")
const provenance = { kind: "machine", data: null }
const proc = (): ProcessId => processIdFor(main, Block.create({ type: MESSAGE_TYPE, payload: { role: "user", parts: [] }, provenance, parents: [] }).id)

const register = (rendezvousMs?: number): AttachRegister => {
  let counter = 0
  return new AttachRegister({ now: () => Date.now(), mint: () => `hosttoken-${(counter += 1)}-0123456789abcdef`, ...(rendezvousMs === undefined ? {} : { rendezvousMs }) })
}

/** §12.8: the ONE entrance — provision mints the DRIVE token first,
 * the HOST token second, from the register's mint; the ask names the
 * reservation. */
const ASK = { offer: "desktop-pane", label: "Browser", raise: true }
const DRIVE_1 = "hosttoken-1-0123456789abcdef"
const HOST_1 = "hosttoken-2-0123456789abcdef"

type HostSeen = Array<Readonly<{ kind: "relay" | "control" | "close"; text?: string; binary?: boolean; event?: string; data?: JsonValue; code?: number }>>
type DriveSeen = Array<Readonly<{ kind: "relay" | "close"; text?: string; binary?: boolean; code?: number; reason?: string }>>

const hostSink = (seen: HostSeen) => ({
  relay: (message: AttachMessage) => seen.push({ kind: "relay", text: Buffer.from(message.data).toString("utf8"), binary: message.binary }),
  control: (event: string, data: JsonValue) => seen.push({ kind: "control", event, data }),
  close: (code: number) => seen.push({ kind: "close", code }),
})

const driveSink = (seen: DriveSeen) => ({
  relay: (message: AttachMessage) => seen.push({ kind: "relay", text: Buffer.from(message.data).toString("utf8"), binary: message.binary }),
  close: (code: number, reason: string) => seen.push({ kind: "close", code, reason }),
})

const bytes = (text: string): AttachMessage => ({ binary: false, data: utf8.encode(text) })

test("§12.8 the spawn view ask reads charitably but the OFFER is required: string booleans absorb, label trims and defaults, no offer answers undefined", async () => {
  const { decodeSpawnViewAsk } = await import("../../core/process.ts")
  assert.deepEqual(decodeSpawnViewAsk({ transport: "attach", offer: "desktop-pane", label: "Browser", raise: true }), {
    transport: "attach",
    offer: "desktop-pane",
    label: "Browser",
    raise: true,
  })
  assert.equal(decodeSpawnViewAsk({ transport: "attach", offer: "x", raise: "true" })?.raise, true, "the model's string boolean reads as itself")
  assert.equal(decodeSpawnViewAsk({ transport: "attach", offer: "x", raise: "false" })?.raise, false, 'a string "false" must not read as raised — the inverted-read class')
  assert.equal(decodeSpawnViewAsk({ transport: "attach", offer: "x", raise: false })?.raise, false)
  assert.deepEqual(decodeSpawnViewAsk({ transport: "attach", offer: "x" }), { transport: "attach", offer: "x", label: "App", raise: true }, "absent label and raise take the defaults")
  assert.equal(decodeSpawnViewAsk({ transport: "attach", offer: "x", label: "  " })?.label, "App", "a blank label is no label")
  assert.equal(decodeSpawnViewAsk({ transport: "attach" }), undefined, "a reservation-less attach view is the race the tenancy law kills — the offer is required")
  assert.equal(decodeSpawnViewAsk({ transport: "attach", offer: "  " }), undefined, "a blank offer is no offer")
  assert.equal(decodeSpawnViewAsk({ transport: "cast", offer: "x" }), undefined, "only the attach transport is provisionable at spawn")
  assert.equal(decodeSpawnViewAsk("attach"), undefined)
  assert.equal(decodeSpawnViewAsk(undefined), undefined)
})

test("§12.8 provisioning is the ONE entrance: the machine mints BOTH capabilities and answers relative paths — weak or colliding tokens are unrepresentable", () => {
  const attaches = register()
  const opened = attaches.provision(main, proc(), ASK)
  assert.equal(opened.drivePath, `/attach/${DRIVE_1}`)
  assert.equal(opened.path, `/attach/${HOST_1}`)
  assert.equal(opened.label, "Browser")
  assert.equal(opened.raise, true)
  assert.ok(attaches.driveSession(DRIVE_1) !== undefined)
  assert.ok(attaches.hostSession(HOST_1) !== undefined)
})

test("§11.16 an accepted attach teaches BOTH its tokens to the record plane — a frame carrying either lands a mask", () => {
  const concealed: string[][] = []
  let counter = 0
  const attaches = new AttachRegister({
    now: () => Date.now(),
    mint: () => `hosttoken-${(counter += 1)}-0123456789abcdef`,
    conceal: (name, token) => void concealed.push([name, token]),
  })
  attaches.provision(main, proc(), ASK)
  assert.deepEqual(concealed, [
    ["attach host token", HOST_1],
    ["attach drive token", DRIVE_1],
  ])
})

test("§12 a token names exactly one live session: the register SKIPS a colliding mint, and re-provisioning replaces the owner's session whole", () => {
  // proc() is content-addressed: distinct processes need distinct calls.
  const procOf = (tag: string): ProcessId =>
    processIdFor(main, Block.create({ type: MESSAGE_TYPE, payload: { role: "user", parts: [{ kind: "text", text: tag }] }, provenance, parents: [] }).id)
  // A mint that repeats itself: collisions are unrepresentable because
  // the register re-mints until both capabilities are unique.
  const minted = ["dup-token-0123456789abcdef", "dup-token-0123456789abcdef", "second-token-0123456789abcdef", "dup-token-0123456789abcdef", "third-token-0123456789abcdef", "fourth-token-0123456789abcdef"]
  const attaches = new AttachRegister({ now: () => Date.now(), mint: () => minted.shift() ?? "spent-token-0123456789abcdef" })
  const owner = procOf("owner")
  const first = attaches.provision(main, owner, ASK)
  assert.equal(first.drivePath, "/attach/dup-token-0123456789abcdef")
  assert.equal(first.path, "/attach/second-token-0123456789abcdef", "a host mint equal to the drive token is skipped, never issued twice")
  const standing = attaches.driveSession("dup-token-0123456789abcdef")
  assert.ok(standing !== undefined)
  // A second process's provision skips every token a live session holds.
  const second = attaches.provision(main, procOf("neighbor"), { offer: "desktop-pane", label: "x", raise: false })
  assert.equal(second.drivePath, "/attach/third-token-0123456789abcdef", "a mint colliding with a LIVE session's token is skipped")
  assert.equal(attaches.driveSession("dup-token-0123456789abcdef"), standing, "the standing session keeps its mapping")
  // The owner re-provisioning replaces its session whole: old tokens forgotten.
  minted.push("fresh-a-token-0123456789abcdef", "fresh-b-token-0123456789abcdef")
  attaches.provision(main, owner, ASK)
  assert.equal(attaches.driveSession("dup-token-0123456789abcdef"), undefined, "a replaced session's tokens open nothing")
  assert.ok(attaches.driveSession("fresh-a-token-0123456789abcdef") !== undefined)
})

test("§12.8 THE RESERVATION at the relay boundary: a mismatched offer never hosts, the right offer does — no client courtesy carries the law", () => {
  const attaches = register()
  attaches.provision(main, proc(), ASK)
  const session = attaches.driveSession(DRIVE_1)
  assert.ok(session !== undefined)

  // The fallback bridge knocks with ITS offer at a desktop-reserved
  // view — refused stating the reservation (the race class: it once
  // won by timing and popped an external window nobody asked for).
  const bridgeSeen: HostSeen = []
  assert.equal(session.attachHost(hostSink(bridgeSeen), "attach-host", "external-browser"), undefined)
  assert.deepEqual(bridgeSeen, [{ kind: "close", code: ATTACH_OFFER_MISMATCH }])

  // A host stating no offer at all is the same mismatch.
  const bareSeen: HostSeen = []
  assert.equal(session.attachHost(hostSink(bareSeen), "someone"), undefined)
  assert.deepEqual(bareSeen, [{ kind: "close", code: ATTACH_OFFER_MISMATCH }])

  // The reserved offer hosts, whoever states it first.
  const hostSeen: HostSeen = []
  assert.ok(session.attachHost(hostSink(hostSeen), "berry-desktop", "desktop-pane") !== undefined)
  assert.equal(session.hostConnected(), true)
  assert.deepEqual(session.facts(), { offer: "desktop-pane", host: "berry-desktop", hostConnected: true, driverConnected: false })

  // The other scheduling order changes nothing: with the desktop live,
  // the bridge's knock is refused the same way — no order wins a
  // reservation.
  const lateBridge: HostSeen = []
  assert.equal(session.attachHost(hostSink(lateBridge), "attach-host", "external-browser"), undefined)
  assert.deepEqual(lateBridge, [{ kind: "close", code: ATTACH_OFFER_MISMATCH }])
  assert.equal(session.hostConnected(), true, "the desktop's wire is untouched by the refused knock")
})

test("§12.8 tenancy is sticky and SERVER-enforced: a stranger is refused while the tenancy stands — live or departed; the same client reconnects (its driver severed); a fresh session admits any client of the offer", () => {
  const attaches = register()
  attaches.provision(main, proc(), ASK)
  const session = attaches.driveSession(DRIVE_1)
  assert.ok(session !== undefined)
  assert.equal(session.hostIdentity(), undefined, "a never-hosted view names no tenancy")

  const firstSeen: HostSeen = []
  const detach = session.attachHost(hostSink(firstSeen), "berry-desktop", "desktop-pane")
  assert.ok(detach !== undefined)
  assert.equal(session.hostIdentity(), "berry-desktop")

  // A DIFFERENT client of the same offer while the tenant is LIVE.
  const strangerSeen: HostSeen = []
  assert.equal(session.attachHost(hostSink(strangerSeen), "second-desktop", "desktop-pane"), undefined)
  assert.deepEqual(strangerSeen, [{ kind: "close", code: ATTACH_HELD }])
  assert.equal(session.hostConnected(), true, "the tenant's wire survives the stranger's knock")

  // The SAME client reconnecting replaces its wire — and a LIVE driver
  // is severed with the old wire (a reconnected host is a fresh
  // application surface; a stale driving session must fail loudly).
  const driveSeen: DriveSeen = []
  assert.ok(session.attachDriver(driveSink(driveSeen)) !== undefined)
  const secondSeen: HostSeen = []
  assert.ok(session.attachHost(hostSink(secondSeen), "berry-desktop", "desktop-pane") !== undefined)
  assert.ok(firstSeen.some((entry) => entry.kind === "close" && entry.code === ATTACH_REPLACED))
  assert.ok(driveSeen.some((entry) => entry.kind === "close" && entry.code === ATTACH_HOST_DEPARTED))

  // Departure keeps the identity: the view WAITS for its client.
  session.attachHost(hostSink([]), "berry-desktop", "desktop-pane")
  assert.equal(session.hostIdentity(), "berry-desktop", "departure keeps the identity — a departed host's view never migrates silently")
  const lateStranger: HostSeen = []
  assert.equal(session.attachHost(hostSink(lateStranger), "attach-host", "desktop-pane"), undefined)
  assert.deepEqual(lateStranger, [{ kind: "close", code: ATTACH_HELD }])
})

test("§12.8 THE RENDEZVOUS: a driver before its host WAITS — buffered within the bound — and the host's arrival flushes it whole, in order", () => {
  const attaches = register(5000)
  attaches.provision(main, proc(), ASK)
  const session = attaches.driveSession(DRIVE_1)
  assert.ok(session !== undefined)

  const driveSeen: DriveSeen = []
  const detach = session.attachDriver(driveSink(driveSeen))
  assert.ok(detach !== undefined, "a hostless driver is held at the barrier, not refused")
  assert.equal(driveSeen.length, 0, "nothing closed, nothing answered — the barrier holds")
  assert.equal(session.facts().driverConnected, false, "a pending driver is not a live one — the snapshot never overclaims")

  // The driving client's opening burst lands before any host exists.
  session.fromDriver(bytes('{"id":1,"method":"Browser.getVersion"}'))
  session.fromDriver(bytes('{"id":2,"method":"Target.getTargets"}'))

  const hostSeen: HostSeen = []
  assert.ok(session.attachHost(hostSink(hostSeen), "berry-desktop", "desktop-pane") !== undefined)
  const relayed = hostSeen.filter((entry) => entry.kind === "relay").map((entry) => entry.text)
  assert.deepEqual(relayed, ['{"id":1,"method":"Browser.getVersion"}', '{"id":2,"method":"Target.getTargets"}'], "the barrier flushes whole, in order")
  assert.equal(session.facts().driverConnected, true)

  // Live both ways after the flush.
  session.fromHost(bytes('{"id":1,"result":{}}'))
  assert.equal(driveSeen[0]?.text, '{"id":1,"result":{}}')
})

test("§12.8 the rendezvous is BOUNDED: past the deadline the driver is closed stating the reserved offer", async () => {
  const attaches = register(30)
  attaches.provision(main, proc(), ASK)
  const session = attaches.driveSession(DRIVE_1)
  assert.ok(session !== undefined)
  const driveSeen: DriveSeen = []
  assert.ok(session.attachDriver(driveSink(driveSeen)) !== undefined)
  await sleepMs(80)
  assert.equal(driveSeen[0]?.kind, "close")
  assert.equal(driveSeen[0]?.code, ATTACH_HOST_ABSENT)
  assert.match(driveSeen[0]?.reason ?? "", /desktop-pane/, "the severance names the reserved offer — the mend is opening that client, never a blind retry")
})

test("host departure severs a live driver loudly; a second driver replaces a pending one; death disconnects and drops the barrier", () => {
  const attaches = register(5000)
  attaches.provision(main, proc(), ASK)
  const session = attaches.driveSession(DRIVE_1)
  assert.ok(session !== undefined)

  // Live host + driver; the host leaves — the driver is severed, the
  // user's focus released with the hands that carried it.
  const hostSeen: HostSeen = []
  const detachHost = session.attachHost(hostSink(hostSeen), "berry-desktop", "desktop-pane")
  assert.ok(detachHost !== undefined)
  const liveSeen: DriveSeen = []
  assert.ok(session.attachDriver(driveSink(liveSeen)) !== undefined)
  session.fromDriver(bytes('{"id":7,"method":"Page.navigate"}'))
  assert.ok(hostSeen.some((entry) => entry.kind === "relay" && entry.text === '{"id":7,"method":"Page.navigate"}'))
  detachHost()
  assert.ok(liveSeen.some((entry) => entry.kind === "close" && entry.code === ATTACH_HOST_DEPARTED))

  // Latest driver wins at the barrier too.
  const firstPending: DriveSeen = []
  assert.ok(session.attachDriver(driveSink(firstPending)) !== undefined)
  const secondPending: DriveSeen = []
  assert.ok(session.attachDriver(driveSink(secondPending)) !== undefined)
  assert.ok(firstPending.some((entry) => entry.kind === "close" && entry.code === ATTACH_REPLACED))

  // Death: the pending driver learns the end with everything else.
  const id = proc()
  const attaches2 = register(5000)
  attaches2.provision(main, id, ASK)
  const session2 = attaches2.driveSession(DRIVE_1)
  assert.ok(session2 !== undefined)
  const hostSeen2: HostSeen = []
  session2.attachHost(hostSink(hostSeen2), "berry-desktop", "desktop-pane")
  const pendingSeen: DriveSeen = []
  session2.attachDriver(driveSink(pendingSeen)) // replaces nothing; goes live (host present)
  assert.equal(attaches2.close(id), true)
  assert.ok(hostSeen2.some((entry) => entry.kind === "control" && entry.event === "end"))
  assert.ok(hostSeen2.some((entry) => entry.kind === "close" && entry.code === ATTACH_ENDED))
  assert.ok(pendingSeen.some((entry) => entry.kind === "close" && entry.code === ATTACH_ENDED))
  assert.equal(attaches2.driveSession(DRIVE_1), undefined)
  assert.equal(attaches2.hostSession(HOST_1), undefined)
})

test("§12.11 focus at the seam: PRESENCE never creates a claim, real interaction does, presence renews it, release releases — and the guard's after answers the snapshot's evidence", () => {
  let clock = 1000
  const session = new AttachSession(main, proc(), ASK, "drive-token-0123456789abcdef", "host-token-0123456789abcdef", SILENT, () => undefined, () => clock, 5000)

  // Presence alone: no claim is born — the pane that took OS focus by
  // mounting can never block the model as a fictional human hand.
  session.attachHost(hostSink([]), "berry-desktop", "desktop-pane")
  session.userFocus("present")
  assert.deepEqual(session.guard("before"), { allow: true }, "a presence-born claim is unrepresentable")
  session.guard("after")

  // Real interaction claims; the guard refuses naming holder and expiry.
  session.userFocus("interacted")
  const refused = session.guard("before") as { allow: boolean; code: string; detail: { holder: string; expiresInMs: number } }
  assert.equal(refused.allow, false)
  assert.equal(refused.code, "focus_held")
  assert.equal(refused.detail.holder, "user")
  assert.ok(refused.detail.expiresInMs > 0 && refused.detail.expiresInMs <= 5000)

  // Presence RENEWS the standing claim across what would have expired.
  clock += 4000
  session.userFocus("present")
  clock += 4000 // 8s past the claim, 4s past the renewal — still held
  const stillHeld = session.guard("before") as { allow: boolean }
  assert.equal(stillHeld.allow, false, "presence extended the interaction-born claim")

  // Silence releases; presence after expiry creates nothing.
  clock += 6000
  session.userFocus("present")
  assert.deepEqual(session.guard("before"), { allow: true }, "an expired claim is gone and presence cannot resurrect it")
  session.guard("after")

  // Release is explicit too.
  session.userFocus("interacted")
  session.userFocus("release")
  assert.deepEqual(session.guard("before"), { allow: true })

  // §12.12: the after-evidence is the snapshot — offer, host, driver.
  const after = session.guard("after") as { attach: { live: { connected: boolean; offer: string; host: string | null; driver: boolean } } }
  assert.deepEqual(after, { attach: { live: { connected: true, offer: "desktop-pane", host: "berry-desktop", driver: false } } })
})

// --- the door over real WebSockets ---

const doorRig = async (rendezvousMs?: number) => {
  const attaches = register(rendezvousMs)
  attaches.provision(main, proc(), ASK)
  const server = createServer((req, res) => void handleAttach(attaches, req, res, new URL(req.url ?? "/", "http://t")))
  server.on("upgrade", (req, socket) => {
    handleAttachUpgrade(attaches, req, socket, new URL(req.url ?? "/", "http://t"))
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  const port = typeof address === "object" && address !== null ? address.port : 0
  return { attaches, server, base: `http://127.0.0.1:${port}`, ws: `ws://127.0.0.1:${port}`, port }
}

const opened = (socket: WebSocket): Promise<void> =>
  new Promise((resolve, reject) => {
    socket.addEventListener("open", () => resolve())
    socket.addEventListener("error", () => reject(new Error("ws connect failed")))
  })

const closed = (socket: WebSocket): Promise<number> => new Promise((resolve) => socket.addEventListener("close", (event) => resolve(event.code)))

const collectText = (socket: WebSocket): (() => readonly string[]) => {
  const seen: string[] = []
  socket.addEventListener("message", (event) => {
    if (typeof event.data === "string") seen.push(event.data)
    else seen.push(`[binary ${(event.data as ArrayBuffer).byteLength ?? (event.data as Buffer).length}]`)
  })
  return () => seen
}

const until = async (condition: () => boolean, ms = 5000): Promise<void> => {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (condition()) return
    await sleepMs(10)
  }
  assert.fail("condition never held")
}

const HOST_QUERY = "?client=berry-desktop&offer=desktop-pane"

test("the door splits by capability: the drive wire is the pure protocol, the host wire states client and offer, the guard answers verdicts on the §12.11 split", async () => {
  const { server, base, ws } = await doorRig(60_000)
  try {
    // A host with the wrong offer is refused at the boundary.
    const wrong = new WebSocket(`${ws}/attach/${HOST_1}?client=attach-host&offer=external-browser`)
    assert.equal(await closed(wrong), ATTACH_OFFER_MISMATCH)

    const host = new WebSocket(`${ws}/attach/${HOST_1}${HOST_QUERY}`)
    const hostText = collectText(host)
    await opened(host)
    await until(() => hostText().some((line) => line.startsWith("1") && line.includes('"status"')))

    const driver = new WebSocket(`${ws}/attach/${DRIVE_1}`)
    const driverText = collectText(driver)
    await opened(driver)

    // Driving bytes cross verbatim: the pure wire on one side, the
    // 0-framed wire on the other.
    driver.send('{"id":7,"method":"Page.navigate"}')
    await until(() => hostText().some((line) => line === '0{"id":7,"method":"Page.navigate"}'))
    host.send('0{"id":7,"result":{"ok":true}}')
    await until(() => driverText().some((line) => line === '{"id":7,"result":{"ok":true}}'))

    // §12.11 on the wire: presence claims nothing...
    host.send('1{"focus":{"present":true}}')
    await until(() => hostText().filter((line) => line.startsWith("1") && line.includes('"holder"')).length >= 2)
    const present = await (await fetch(`${base}/attach/${DRIVE_1}/guard`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"phase":"before"}' })).json()
    assert.deepEqual(present, { allow: true }, "a presence-born claim is unrepresentable at the seam")
    await fetch(`${base}/attach/${DRIVE_1}/guard`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"phase":"after"}' })
    // ...real interaction does claim.
    host.send('1{"focus":{"interacted":true}}')
    await until(() => hostText().some((line) => line.startsWith("1") && line.includes('"holder":"user"')))
    const refused = await (await fetch(`${base}/attach/${DRIVE_1}/guard`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"phase":"before"}' })).json()
    assert.equal((refused as { allow: boolean }).allow, false)
    assert.equal((refused as { code: string }).code, "focus_held")
    host.send('1{"focus":{"present":false}}')
    await until(() => hostText().filter((line) => line.startsWith("1") && line.includes('"holder":null')).length >= 1)
    const allowed = await (await fetch(`${base}/attach/${DRIVE_1}/guard`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"phase":"before"}' })).json()
    assert.deepEqual(allowed, { allow: true })
    const after = await (await fetch(`${base}/attach/${DRIVE_1}/guard`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"phase":"after"}' })).json()
    assert.deepEqual(after, { attach: { live: { connected: true, offer: "desktop-pane", host: "berry-desktop", driver: true } } })

    // The guard is the drive capability's door alone; unknown tokens
    // open nothing.
    assert.equal((await fetch(`${base}/attach/${HOST_1}/guard`, { method: "POST", body: "{}" })).status, 404)
    assert.equal((await fetch(`${base}/attach/unknown/guard`, { method: "POST", body: "{}" })).status, 404)

    // The host departing severs the driver with the stated code.
    const severed = closed(driver)
    host.close()
    assert.equal(await severed, ATTACH_HOST_DEPARTED)
  } finally {
    server.close()
    server.closeAllConnections?.()
  }
})

test("the rendezvous over the real wire: a driver that connects first waits, the host's arrival flushes its opening burst, the deadline closes it stating the offer", async () => {
  const { server, ws } = await doorRig(400)
  try {
    const early = new WebSocket(`${ws}/attach/${DRIVE_1}`)
    await opened(early)
    early.send('{"id":1,"method":"Browser.getVersion"}')
    const host = new WebSocket(`${ws}/attach/${HOST_1}${HOST_QUERY}`)
    const hostText = collectText(host)
    await opened(host)
    await until(() => hostText().some((line) => line === '0{"id":1,"method":"Browser.getVersion"}'))
    host.close()
    await closed(early)

    // Nobody hosts: the deadline speaks the reservation.
    const stranded = new WebSocket(`${ws}/attach/${DRIVE_1}`)
    const gone = new Promise<{ code: number; reason: string }>((resolve) => stranded.addEventListener("close", (event) => resolve({ code: event.code, reason: event.reason })))
    await opened(stranded)
    const ended = await gone
    assert.equal(ended.code, ATTACH_HOST_ABSENT)
    // RFC 6455 caps the reason at 123 bytes — the seam truncates, so
    // the head of the teaching (deadline + offer) must survive it.
    assert.match(ended.reason, /desktop-pane/)
  } finally {
    server.close()
    server.closeAllConnections?.()
  }
})

// A raw RFC 6455 client, enough to witness the wire laws the built-in
// client cannot ask for (fragmentation, a foreign Origin).
const rawHandshake = (port: number, path: string, headers: readonly string[] = []): Promise<Readonly<{ socket: Socket; answer: string }>> =>
  new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => {
      const key = randomBytes(16).toString("base64")
      socket.write(
        [`GET ${path} HTTP/1.1`, `Host: 127.0.0.1:${port}`, "Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Key: ${key}`, "Sec-WebSocket-Version: 13", ...headers, "", ""].join(
          "\r\n",
        ),
      )
    })
    let answer = ""
    const settle = (): void => {
      resolve({ socket, answer })
    }
    socket.on("data", (chunk: Buffer) => {
      answer += chunk.toString("latin1")
      if (answer.includes("\r\n\r\n")) {
        socket.removeAllListeners("data")
        settle()
      }
    })
    socket.once("close", settle)
    socket.once("error", reject)
  })

const maskedFrame = (opcode: number, payload: Buffer, fin: boolean): Buffer => {
  const mask = randomBytes(4)
  const masked = Buffer.from(payload)
  for (let i = 0; i < masked.length; i += 1) masked[i]! ^= mask[i % 4]!
  const head = [(fin ? 0x80 : 0) | opcode]
  if (payload.length < 126) head.push(0x80 | payload.length)
  else {
    head.push(0x80 | 126)
    head.push(payload.length >> 8, payload.length & 0xff)
  }
  return Buffer.concat([Buffer.from(head), mask, masked])
}

test("a fragmented message crosses the relay whole; a foreign origin never opens a wire", async () => {
  const { server, ws, port } = await doorRig()
  try {
    const host = new WebSocket(`${ws}/attach/${HOST_1}${HOST_QUERY}`)
    const hostText = collectText(host)
    await opened(host)

    // The raw client drives through the pure wire in two fragments —
    // the reassembled message reaches the host whole.
    const { socket, answer } = await rawHandshake(port, `/attach/${DRIVE_1}`)
    assert.match(answer, /101 Switching Protocols/)
    socket.write(maskedFrame(0x1, Buffer.from('{"id":9,"method":"Runtime.eva'), false))
    await sleepMs(30)
    socket.write(maskedFrame(0x0, Buffer.from('luate"}'), true))
    await until(() => hostText().some((line) => line === '0{"id":9,"method":"Runtime.evaluate"}'))
    socket.destroy()
    host.close()
  } finally {
    server.close()
    server.closeAllConnections?.()
  }
})

class OnceModel implements Model {
  generate(): AsyncIterable<ModelEvent> {
    return (async function* () {
      yield { kind: "text", delta: "ok" } as ModelEvent
      yield { kind: "end", carry: null, usage: null } as ModelEvent
    })()
  }
}

test("the composed door refuses a foreign page's upgrade whole — the same origin wall as every door", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = Block.create({ type: MESSAGE_TYPE, payload: { role: "system", parts: [{ kind: "text", text: "identity" }] }, provenance: { kind: "machine", data: { op: "seed" } }, parents: [] })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const config: ModelConfig = { model: { provider: "fake", model: "fake-1" } }
  const machine = new Machine({ now: () => Date.now(), records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const attaches = register()
  attaches.provision(main, proc(), ASK)
  const http = await startHttp({ records, blobs, machine, port: 0, attaches })
  try {
    const foreign = await rawHandshake(http.port, `/attach/${HOST_1}`, ["Origin: https://evil.example"])
    assert.ok(!foreign.answer.includes("101"), "a foreign origin never upgrades")
    foreign.socket.destroy()
    const local = await rawHandshake(http.port, `/attach/${HOST_1}`, ["Origin: http://localhost:8081"])
    assert.match(local.answer, /101 Switching Protocols/)
    local.socket.destroy()
  } finally {
    await http.close()
  }
})

test("§12.12 the ONE snapshot at the glass door: /processes serves offer, tenancy and both connections, and every change notifies", async () => {
  // The register fires its change hook on host AND driver arrival and
  // departure — the road the composition wires to the /processes
  // invalidation, so a waiting pane turns live without polling blind.
  const changed: HeadName[] = []
  let counter = 0
  const attaches = new AttachRegister({ now: () => Date.now(), mint: () => `hosttoken-${(counter += 1)}-0123456789abcdef`, changed: (head) => changed.push(head), rendezvousMs: 60_000 })
  const { manager, call, waitFor } = await rig(attaches)
  await manager.launch(main, call.id, { bytes: utf8.encode("#!app") }, [], { view: { transport: "attach", offer: "desktop-pane", label: "Browser", raise: true } })
  await waitFor(() => manager.liveViewsFor(main).length === 1)

  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = Block.create({ type: MESSAGE_TYPE, payload: { role: "system", parts: [{ kind: "text", text: "identity" }] }, provenance: { kind: "machine", data: { op: "seed" } }, parents: [] })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const config: ModelConfig = { model: { provider: "fake", model: "fake-1" } }
  const machine = new Machine({ now: () => Date.now(), records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS, manager })
  const http = await startHttp({ records, blobs, machine, port: 0, attaches })
  const processesView = async (): Promise<{ url: string; transport: string; attach?: { offer: string; host?: string; hostConnected: boolean; driverConnected: boolean } }> => {
    const page = (await (await fetch(`http://127.0.0.1:${http.port}/processes?head=main`)).json()) as {
      processes: readonly { view?: { url: string; transport: string; attach?: { offer: string; host?: string; hostConnected: boolean; driverConnected: boolean } } }[]
    }
    const view = page.processes.find((entry) => entry.view !== undefined)?.view
    assert.ok(view !== undefined)
    return view
  }
  try {
    let served = await processesView()
    assert.equal(served.transport, "attach")
    assert.deepEqual(served.attach, { offer: "desktop-pane", hostConnected: false, driverConnected: false }, "no host yet — the reservation stands, nothing overclaims")
    const host = new WebSocket(`${served.url.replace(/^http/, "ws")}${HOST_QUERY}`)
    await opened(host)
    await until(() => changed.length >= 1)
    served = await processesView()
    assert.deepEqual(served.attach, { offer: "desktop-pane", host: "berry-desktop", hostConnected: true, driverConnected: false }, "the live host connection is the evidence, with its identity")
    host.close()
    await until(() => changed.length >= 2)
    served = await processesView()
    assert.deepEqual(served.attach, { offer: "desktop-pane", host: "berry-desktop", hostConnected: false, driverConnected: false }, "tenancy is sticky — the departed client's view waits for it")
  } finally {
    await http.close()
  }
})

// --- the declaration road through the process manager ---

class FakeProcess implements Process {
  private readonly queue: ProcessEvent[] = []
  private notify: (() => void) | undefined

  emit(event: ProcessEvent): void {
    this.queue.push(event)
    this.notify?.()
  }

  writeStdin(bytes: Bytes): Promise<number> {
    return Promise.resolve(bytes.byteLength)
  }

  async closeStdin(): Promise<void> {}
  async stop(): Promise<void> {}

  events(): AsyncIterable<ProcessEvent> {
    const self = this
    return (async function* () {
      for (;;) {
        while (self.queue.length > 0) {
          const event = self.queue.shift() as ProcessEvent
          yield event
          if (event.kind === "exit") return
        }
        await new Promise<void>((resolve) => {
          self.notify = resolve
        })
        self.notify = undefined
      }
    })()
  }
}

class FakeComputer implements Computer {
  readonly process = new FakeProcess()
  /** §12.8: the witnessed capability handover — what the machine put
   * into the spawned program's environment. */
  lastEnv: Readonly<{ [name: string]: string }> | undefined

  async spawn(_id: ProcessId, _program: Program, _args: readonly string[], _signal: AbortSignal, _home: ProgramHome, env?: Readonly<{ [name: string]: string }>): Promise<Process> {
    this.lastEnv = env
    return this.process
  }
}

const rig = async (given?: AttachRegister) => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = Block.create({ type: MESSAGE_TYPE, payload: { role: "user", parts: [{ kind: "text", text: "id" }] }, provenance, parents: [] })
  const call = Block.create({ type: MESSAGE_TYPE, payload: { role: "tool_call", tool: "sys_spawn", input: {}, targets: {} }, provenance, parents: [root.id] })
  await records.commit({ blocks: [root, call], headChanges: [Head.create(main, root.id)] })
  const changed: HeadName[] = []
  const computer = new FakeComputer()
  const attaches = given ?? register()
  let castCounter = 0
  const casts = new CastRegister({ now: () => Date.now(), mint: () => `castview-${(castCounter += 1)}-0123456789abcdef` })
  const manager = new ProcessManager({
    records,
    blobs,
    computer,
    casts,
    attaches,
    bridge: () => new LineBridge(),
    graceMs: 5,
    doorUrl: "http://127.0.0.1:7",
    viewChanged: (head) => changed.push(head),
  })
  const stdout = (text: string): void => computer.process.emit({ kind: "stdout", bytes: utf8.encode(text) })
  const waitFor = async (condition: () => boolean | Promise<boolean>): Promise<void> => {
    for (let i = 0; i < 200; i += 1) {
      if (await condition()) return
      await sleepMs(2)
    }
    assert.fail("condition never held")
  }
  const processPayloads = async (): Promise<readonly JsonValue[]> => {
    const at = await records.snapshot()
    const out: JsonValue[] = []
    for (const id of at.blockIds()) {
      const block = at.block(id)
      if (block !== undefined && block.type === PROCESS_TYPE) out.push(block.payload)
    }
    return out
  }
  return { manager, call, changed, computer, stdout, waitFor, processPayloads, attaches, casts }
}

test("§12.8 the spawn-provisioned road: the view registers with its label and reservation, the capabilities land ONLY in the program's environment, and a stdout attach ask refuses teaching the entrance", async () => {
  const { manager, call, stdout, waitFor, processPayloads, attaches, computer } = await rig()
  await manager.launch(main, call.id, { bytes: utf8.encode("#!app") }, [], { view: { transport: "attach", offer: "desktop-pane", label: "Browser", raise: true } })
  const view = manager.liveViewsFor(main)[0]
  assert.ok(view !== undefined)
  assert.equal(view.url, `/attach/${HOST_1}`)
  assert.equal(view.transport, "attach")
  assert.equal(view.title, "Browser")
  assert.deepEqual(view.attach, { offer: "desktop-pane", hostConnected: false, driverConnected: false }, "the snapshot rides the registry's own answer")
  assert.ok(attaches.driveSession(DRIVE_1) !== undefined)
  // The handover: absolute wire and guard addresses in the program's
  // OWN environment, built from the composition's one door statement.
  assert.equal(computer.lastEnv?.["BERRY_VIEW_WIRE"], `ws://127.0.0.1:7/attach/${DRIVE_1}`)
  assert.equal(computer.lastEnv?.["BERRY_VIEW_GUARD"], `http://127.0.0.1:7/attach/${DRIVE_1}/guard`)
  // The record never holds the capability — by construction, not by
  // redaction: no committed payload carries the drive token.
  stdout("booting\nready\n")
  await waitFor(async () => (await processPayloads()).length >= 1)
  assert.ok(!JSON.stringify(await processPayloads()).includes(DRIVE_1), "the drive token is unrepresentable on the record")
  // The dead entrance stays dead, teaching the living one.
  stdout(`${JSON.stringify({ view: { attach: "sometoken-0123456789abcdef", title: "x" } })}\n`)
  await waitFor(async () => JSON.stringify(await processPayloads()).includes("attach_not_declarable"))
  const taught = JSON.stringify(await processPayloads())
  assert.ok(taught.includes("sys_spawn view"), "the refusal names the mending entrance")
  assert.ok(taught.includes("offer"), "the refusal teaches the reservation too")
})

test("§12 one view per process: a stdout cast declaration replaces a provisioned attach (its host learns the end); death disconnects whatever stands", async () => {
  const { manager, call, stdout, waitFor, attaches, casts, computer } = await rig()
  await manager.launch(main, call.id, { bytes: utf8.encode("#!app") }, [], { view: { transport: "attach", offer: "desktop-pane", label: "First", raise: false } })
  await waitFor(() => manager.liveViewsFor(main)[0]?.transport === "attach")
  const session = attaches.driveSession(DRIVE_1)
  assert.ok(session !== undefined)
  const hostSeen: HostSeen = []
  session.attachHost(hostSink(hostSeen), "berry-desktop", "desktop-pane")
  stdout(`${JSON.stringify({ view: { cast: "feedtoken-0123456789abcdef", title: "Second", raise: false } })}\n`)
  await waitFor(() => manager.liveViewsFor(main)[0]?.transport === "cast")
  assert.equal(attaches.driveSession(DRIVE_1), undefined, "the replaced road's relay is closed")
  assert.ok(hostSeen.some((entry) => entry.kind === "control" && entry.event === "end"), "the replaced attach's host learns the end")
  assert.ok(casts.feedSession("feedtoken-0123456789abcdef") !== undefined)
  const castView = manager.liveViewsFor(main)[0]
  assert.deepEqual(castView?.cast, { watching: false }, "the cast snapshot states presence honestly — nobody watches yet")
  computer.process.emit({ kind: "exit", code: 0, signal: null })
  await waitFor(() => manager.liveViewsFor(main).length === 0)
  assert.equal(casts.feedSession("feedtoken-0123456789abcdef"), undefined)
})
