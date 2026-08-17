import { createServer } from "node:http"
import type { Server } from "node:http"
import { homedir } from "node:os"
import { join } from "node:path"
import type { Embed } from "./embed.ts"
import { teiEmbed, trigramEmbed } from "./embed.ts"
import { cachedEmbed } from "./cache.ts"
import type { Chunk, Hit } from "./sidecar.ts"
import { Sidecar } from "./sidecar.ts"
import { chunksOf, indexTextOf, kindOf, readGraphPage, readLine } from "./feed.ts"

/**
 * The recall service — a PROJECTION beside the record (§21 Recall),
 * kin to the glass: it reads the machine's own doors, embeds what the
 * blocks speak, keeps a derived sidecar, and answers by meaning over
 * localhost. Best-effort, honestly: it owes no deliveries and holds no
 * register — /health states the coverage and the seated card, so
 * degraded freshness is visible, never mistaken for an answer. The
 * checkpoint advances only when a page is durably in the sidecar; a
 * failed embed leaves the cursor standing, the next pump re-reads the
 * page and the content-addressed chunk ids dedupe what already
 * landed — no queue survives between pumps, so there is nothing to
 * lose. A restart resumes where the index truly stands.
 *
 * The projection LISTENS, never spins: the wake is the machine's own
 * notice wire (GET /events over WebSocket, §10.6) — the same wire the
 * glass rides. There is NO polling road: every write notifies (a
 * landed closure fires the `graph` notice, §5.6), the door's beat
 * proves liveness, silence past a few beats tears the wire, and the
 * reconnect pumps once — the cursor decides what actually moved. A
 * 400ms poll once wrote two log lines per beat into every dev
 * terminal, forever, over an idle machine; a 30s "safety" poll was
 * the same class at a politer cadence.
 */

type Log = Readonly<{ info(message: string, data?: Readonly<{ [key: string]: unknown }>): void; error(message: string, data?: Readonly<{ [key: string]: unknown }>): void }>

export type RecallDeps = Readonly<{
  /** The machine door's base URL — the feed and the only source. */
  door: string
  /** The sidecar directory — derived state, deletable for time. */
  dir: string
  /** The service port; 0 for ephemeral. Binds loopback only. */
  port?: number
  /** The seated embed card; absent seats TEI when `embedUrl` is given
   * (wearing the content cache), else the free trigram card. */
  embed?: Embed
  embedUrl?: string
  /** The vector cache home for remote cards — OUTSIDE the machine home,
   * so a wiped home re-reads vectors instead of re-inferring them. */
  cacheDir?: string
  log?: Log
}>

export type Recall = Readonly<{
  port: number
  url: string
  /** Drive the pump to a STEADY state: everything readable indexed, or
   * honestly blocked (door unreachable / embedder failing) — the
   * caller reads /health for which. A helper that spins until
   * perfection hangs its caller on the first weather. */
  caughtUp(): Promise<void>
  close(): Promise<void>
}>

const PAGE = 200
const SILENT: Log = { info: () => undefined, error: () => undefined }

const defaultCacheDir = (): string => join(process.env["XDG_CACHE_HOME"] ?? join(homedir(), ".cache"), "berry", "embed")

export const startRecall = async (deps: RecallDeps): Promise<Recall> => {
  const log = deps.log ?? SILENT
  const embed =
    deps.embed ??
    (deps.embedUrl !== undefined ? cachedEmbed(teiEmbed(deps.embedUrl), deps.cacheDir ?? defaultCacheDir()) : trigramEmbed())

  let sidecar: Sidecar | undefined
  let total = 0
  let doorError: string | undefined
  let embedError: string | undefined
  let pumping = false
  // The batch adapts to the seated card: an embedder refusing its size
  // or timing out on it halves the batch until it fits — the card's
  // capacity is discovered, never configured.
  let batchSize = 8

  const embedBatches = async (side: Sidecar, pending: Chunk[], texts: string[]): Promise<boolean> => {
    while (pending.length > 0) {
      const size = Math.min(batchSize, pending.length)
      let vectors: Float32Array[]
      try {
        vectors = await embed.embed(texts.slice(0, size))
        embedError = undefined
      } catch (error) {
        const message = String((error as Error).message ?? error)
        if (/batch size|timeout|abort/i.test(message) && batchSize > 1) {
          batchSize = Math.max(1, Math.floor(batchSize / 2))
          continue
        }
        embedError = message
        log.error("embed failed", { error: message })
        return false
      }
      side.add(
        pending.slice(0, size).map((chunk, i) => ({ ...chunk, v: vectors[i] as Float32Array })),
        side.meta.cursor, // the cursor stands until the whole page lands
      )
      pending.splice(0, size)
      texts.splice(0, size)
    }
    return true
  }

  const drain = async (): Promise<void> => {
    let line: string
    try {
      line = await readLine(deps.door)
      doorError = undefined
    } catch (error) {
      doorError = String((error as Error).message ?? error)
      return
    }
    // §5.13: the sidecar's scope is card × line — a reset machine is
    // a fresh line, and stale hits over a dead record are wiped away.
    const identity = `${embed.id}|${line}`
    if (sidecar === undefined || sidecar.meta.identity !== identity) sidecar = Sidecar.open(deps.dir, identity)
    for (;;) {
      let page
      try {
        page = await readGraphPage(deps.door, sidecar.meta.cursor, PAGE)
        doorError = undefined
      } catch (error) {
        doorError = String((error as Error).message ?? error)
        return
      }
      total = page.total
      if (page.envelopes.length === 0) return
      const pending: Chunk[] = []
      const texts: string[] = []
      for (const envelope of page.envelopes) {
        const text = await indexTextOf(envelope, deps.door).catch(() => undefined)
        if (text === undefined) continue
        chunksOf(text).forEach((piece, i) => {
          const id = `${envelope.id}:${i}`
          if (sidecar !== undefined && !sidecar.has(id)) {
            pending.push({ id, block: envelope.id, kind: kindOf(envelope), at: envelope.at, preview: piece.slice(0, 200).replace(/\s+/g, " ").trim(), v: new Float32Array(0) })
            texts.push(piece)
          }
        })
      }
      if (!(await embedBatches(sidecar, pending, texts))) return
      // The whole page is durable: the checkpoint advances past it.
      const consumed = page.envelopes[page.envelopes.length - 1] as { at: number }
      sidecar.add([], consumed.at + 1)
    }
  }

  // A wake landing MID-drain marks the pump dirty instead of being
  // dropped: a block that lands between the last page read and the
  // drain's return would otherwise wait a whole safety interval.
  let dirty = false
  const pump = async (): Promise<void> => {
    if (pumping) {
      dirty = true
      return
    }
    pumping = true
    try {
      do {
        dirty = false
        await drain()
      } while (dirty)
    } finally {
      pumping = false
    }
  }

  // The wake: the machine's notice wire (WebSocket at /events, the
  // global client — this layer stays import-free). A notice fires only
  // when state changed; the pump decides by the cursor, so over-waking
  // costs one idle page probe, never work. The door's beat proves the
  // wire lives — silence past a few beats tears it — and every
  // (re)connect pumps once to cover whatever a torn wire dropped.
  const STREAM_RETRY_MS = 2000
  const SILENCE_MS = 90_000 // = server/wire.ts NOTICE_SILENCE_MS, pinned by dependencies.test.ts (the indexer is walled off)
  /** A liveness timer never holds the process open — one spelling. */
  const unrefTimer = (timer: ReturnType<typeof setTimeout>): void => (timer as unknown as { unref?: () => void }).unref?.()
  let stopped = false
  let wire: WebSocket | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  const connect = (): void => {
    if (stopped) return
    // Only the kinds this cursor moves on: the record grows at settle
    // (a pass landed) or via `graph` (a closure landed outside one) —
    // a streaming pass's delta/state torrent is not this projection's
    // wake (it once probed /graph every heartbeat of a generation).
    const socket = new WebSocket(`${deps.door.replace(/^http/, "ws")}/events?kinds=settled,graph`)
    wire = socket
    let silence: ReturnType<typeof setTimeout> | undefined
    const armSilence = (): void => {
      if (silence !== undefined) clearTimeout(silence)
      silence = setTimeout(() => socket.close(), SILENCE_MS)
      unrefTimer(silence)
    }
    socket.onopen = () => {
      armSilence()
      void pump()
    }
    socket.onmessage = (message) => {
      armSilence()
      try {
        const notice = JSON.parse(String(message.data)) as { kind?: string }
        if (notice.kind === "beat") return // liveness only — never a wake
      } catch {
        return
      }
      void pump()
    }
    socket.onerror = () => socket.close()
    socket.onclose = () => {
      if (silence !== undefined) clearTimeout(silence)
      if (stopped || wire !== socket) return
      wire = undefined
      retry = setTimeout(connect, STREAM_RETRY_MS)
      unrefTimer(retry)
    }
  }
  connect()

  const server: Server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://localhost")
      res.setHeader("content-type", "application/json")
      const state = {
        embedder: embed.id,
        total,
        cursor: sidecar?.meta.cursor ?? 0,
        indexed: sidecar?.indexed ?? 0,
        ...(embedError === undefined ? {} : { embedError }),
        ...(doorError === undefined ? {} : { doorError }),
      }
      if (url.pathname === "/health") {
        res.end(JSON.stringify(state))
        return
      }
      if (url.pathname === "/search") {
        const q = url.searchParams.get("q") ?? ""
        if (q.trim() === "") {
          res.statusCode = 400
          res.end(JSON.stringify({ error: "q is required — what to find, stated by meaning" }))
          return
        }
        if (sidecar === undefined) {
          res.statusCode = 503
          res.end(JSON.stringify({ error: `the index has not opened yet — the machine door is unreachable${doorError === undefined ? "" : ` (${doorError})`}` }))
          return
        }
        const k = Math.min(Math.max(Number(url.searchParams.get("k") ?? 8) || 8, 1), 50)
        const beforeRaw = url.searchParams.get("before")
        const before = beforeRaw === null ? undefined : Number(beforeRaw)
        let hits: Hit[]
        try {
          const [query] = await embed.embed([q])
          hits = sidecar.search(query as Float32Array, k, before)
        } catch (error) {
          res.statusCode = 502
          res.end(JSON.stringify({ error: `embedder: ${String((error as Error).message ?? error)}` }))
          return
        }
        res.end(JSON.stringify({ ...state, hits }))
        return
      }
      res.statusCode = 404
      res.end(JSON.stringify({ error: "unknown path — /search or /health" }))
    })().catch(() => {
      res.statusCode = 500
      res.end(JSON.stringify({ error: "internal" }))
    })
  })

  await new Promise<void>((resolve) => server.listen(deps.port ?? 0, "127.0.0.1", resolve))
  const address = server.address()
  const port = typeof address === "object" && address !== null ? address.port : (deps.port ?? 0)
  log.info("recall listening", { port, embedder: embed.id, door: deps.door })

  return {
    port,
    url: `http://127.0.0.1:${port}`,
    async caughtUp() {
      for (;;) {
        await pump()
        if (doorError !== undefined || embedError !== undefined) return
        if (sidecar !== undefined && sidecar.meta.cursor >= total) return
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        stopped = true
        if (retry !== undefined) clearTimeout(retry)
        wire?.close()
        server.close((error) => (error ? reject(error) : resolve()))
        server.closeAllConnections()
      }),
  }
}

// The operator's standalone entry — the same service beside a machine
// it does not share a process with: BERRY_DOOR names the machine,
// BERRY_RECALL_PORT the service (default 7787), BERRY_EMBED_URL the
// card. One knob, one spelling: composition/main.ts reads the same
// names, and its programEnv seal (MACHINE_KNOBS) scrubs them from
// every spawned program. The
// port defaults restate server/wire.ts's numbers — the wall keeps this
// layer import-free, and tests/laws/dependencies.test.ts pins the pair.
if (process.argv[1]?.endsWith("serve.ts")) {
  const door = process.env["BERRY_DOOR"] ?? "http://127.0.0.1:4400"
  const embedUrl = process.env["BERRY_EMBED_URL"]
  void startRecall({
    door,
    dir: join(process.env["BERRY_DIR"] ?? ".", ".berry", "recall"),
    port: Number(process.env["BERRY_RECALL_PORT"] ?? 7787),
    ...(embedUrl === undefined ? {} : { embedUrl }),
  }).then((recall) => console.log(`recall indexer on ${recall.url} — reading ${door}`))
}
