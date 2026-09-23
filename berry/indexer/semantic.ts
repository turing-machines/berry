import { decodeHex } from "../utils/hex.ts"
import { decodeUtf8Literal } from "../utils/utf8.ts"
import { errorMessage } from "../utils/errors.cjs"
import { createServer } from "node:http"
import type { Server } from "node:http"
import type { WireBlock } from "../server/wire.ts"
import type { Embedder } from "../world/embedding.ts"
import { EmbedderFault } from "../world/embedding.ts"
import { TrigramEmbedder } from "../adapters/embeddings/trigram.ts"
import { GraphFeed } from "./feed.ts"
import { isCanonicalAddress, type GraphSource } from "./feed.ts"
import type { RecallQuery, RecallResult, RecallSearch } from "../world/recall.ts"
import type { SemanticChunk } from "./sidecar.ts"
import { SemanticSidecar } from "./sidecar.ts"

const MIN_TEXT = 24
const CHUNK_SIZE = 1_500
const PAYLOAD_LIMIT = 256 * 1024
const PROJECTOR = `semantic-v4|min-${MIN_TEXT}|chunk-${CHUNK_SIZE}|payload-${PAYLOAD_LIMIT}`

const chunksOf = (text: string): readonly Readonly<{ text: string; start: number; end: number }>[] => {
  const chunks: { text: string; start: number; end: number }[] = []
  let offset = 0, bytes = 0
  while (offset < text.length) {
    let end = Math.min(offset + CHUNK_SIZE, text.length)
    if (end < text.length) {
      const boundary = text.lastIndexOf(" ", end)
      if (boundary > offset + CHUNK_SIZE / 2) end = boundary
    }
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--
    const piece = text.slice(offset, end), size = Buffer.byteLength(piece)
    chunks.push({ text: piece, start: bytes, end: bytes + size })
    bytes += size
    offset = end
  }
  return chunks
}

const blockText = (block: WireBlock): string | undefined => {
  if (block.data.length / 2 > PAYLOAD_LIMIT) return undefined
  let text: string
  try {
    text = decodeUtf8Literal(decodeHex(block.data))
  } catch {
    return undefined
  }
  const normalized = text.trim()
  return normalized.length >= MIN_TEXT ? text : undefined
}

type Log = Readonly<{
  info(message: string, data?: unknown): void
  fault(message: string, data?: unknown): void
}>

const SILENT: Log = { info: () => undefined, fault: () => undefined }

export type SemanticIndexOptions = Readonly<{
  directory: string
  port?: number
  embedder?: Embedder
  log?: Log
  retryMs?: number
  scopeBlocks?: number
}> & (Readonly<{ door: string; source?: never }> | Readonly<{ source: GraphSource; door?: never }>)

type WalkFrame = { address: string; block?: WireBlock; expanded: boolean }

/** Semantic recall is one disposable projection over graph closure.
 * The class is the one owner of the projector's live state — coverage
 * cursor, retry patience, and the level-triggered pump. */
export class SemanticIndex implements RecallSearch {
  readonly #options: SemanticIndexOptions
  readonly #feed: GraphSource
  #embedder: Embedder
  readonly #log: Log
  readonly #retryMs: number
  readonly #lifetime = new AbortController()
  #server: Server | undefined
  #watcher: Readonly<{ close(): void }> | undefined
  #port = 0
  #sidecar: SemanticSidecar | undefined
  #scopeHead: string | undefined
  #scope: string | undefined
  #sourceHead: string | undefined
  #error: string | undefined
  #requested = 0
  #completed = 0
  #active: Promise<void> | undefined
  #retry: ReturnType<typeof setTimeout> | undefined
  #terminal = false
  #failures = 0
  #projecting: Readonly<{ address: string; total: number; completed: number }> | undefined

  private constructor(options: SemanticIndexOptions) {
    this.#options = options
    this.#feed = options.source ?? new GraphFeed(options.door!)
    this.#embedder = options.embedder ?? new TrigramEmbedder()
    this.#log = options.log ?? SILENT
    this.#retryMs = options.retryMs ?? 5_000
    if (!Number.isSafeInteger(this.#retryMs) || this.#retryMs <= 0) throw new Error("index retry interval must be a positive integer")
    if (!Number.isSafeInteger(options.scopeBlocks ?? 100_000) || (options.scopeBlocks ?? 100_000) < 1) throw new Error("index scope block limit must be positive")
  }

  /** Open the search door and start listening to the machine's
   * invalidations; the returned instance is the running projector. */
  static async start(options: SemanticIndexOptions): Promise<SemanticIndex> {
    const index = new SemanticIndex(options)
    if (options.source === undefined || options.port !== undefined) await index.#listen()
    index.#watcher = index.#feed.listen(() => { void index.#pump() }, caught => index.#log.fault("index_notice_invalid", { hint: errorMessage(caught) }))
    void index.#pump()
    return index
  }

  get url(): string {
    if (!this.#server) throw new Error("index has no HTTP listener")
    return `http://127.0.0.1:${this.#port}`
  }

  caughtUp(): Promise<void> {
    return this.#pump()
  }

  /** Search a frozen coverage boundary. A concurrent pump may extend the
   * projection, but cannot add hits beyond the head reported by this result. */
  async search(query: RecallQuery, signal?: AbortSignal): Promise<RecallResult> {
    if (typeof query.query !== "string" || !query.query.trim() || query.query.length > 4096) throw new Error("recall query must contain 1 to 4096 characters")
    if (!Number.isSafeInteger(query.limit) || query.limit < 1 || query.limit > 50) throw new Error("recall limit must be from 1 to 50")
    if (query.root !== undefined && !isCanonicalAddress(query.root)) throw new Error("recall root must be a canonical address")
    const cancellation = AbortSignal.any([this.#lifetime.signal, AbortSignal.timeout(8_000), ...(signal ? [signal] : [])])
    cancellation.throwIfAborted()
    const sidecar = this.#sidecar, indexedHead = sidecar?.indexedHead
    if (!sidecar || !indexedHead) throw new Error(this.#error ?? "Recall index is catching up; use load or history by address meanwhile")
    const snapshot = await this.#feed.snapshot(cancellation)
    if (!await this.#reaches(snapshot.head, indexedHead, cancellation)) throw new Error("Recall index belongs to a previous graph; rebuild is pending")
    const root = query.root ?? indexedHead
    const within = query.root === undefined ? undefined : await this.#closure(root, cancellation)
    const [vector] = await this.#embedder.embed([query.query.trim()], cancellation)
    cancellation.throwIfAborted()
    if (vector === undefined) throw new Error("embedder returned no query vector")
    return {
      mode: this.#embedder instanceof TrigramEmbedder ? "lexical" : "semantic", embedder: this.#embedder.id,
      sourceHead: snapshot.head, indexedHead, root, caughtUp: query.root === undefined ? snapshot.head === indexedHead : sidecar.covers(root, indexedHead),
      blocks: sidecar.blocks, chunks: sidecar.chunks, ...(this.#error === undefined ? {} : { error: this.#error }),
      hits: sidecar.search(vector, query.limit, { through: indexedHead, ...(within === undefined ? {} : { within }) }),
    }
  }

  async #closure(root: string, signal: AbortSignal): Promise<ReadonlySet<string>> {
    const found = new Set<string>(), pending = [root]
    while (pending.length) {
      signal.throwIfAborted()
      const address = pending.pop()!
      if (found.has(address)) continue
      if (found.size >= (this.#options.scopeBlocks ?? 100_000)) throw new Error("Recall scope exceeds its traversal bound; use a smaller root")
      found.add(address)
      pending.push(...(await this.#feed.read(address, signal)).edges)
    }
    return found
  }

  async close(): Promise<void> {
    this.#log.info("index_closing", {
      ...this.#coverage(),
      active: this.#active !== undefined,
      ...(this.#projecting === undefined ? {} : { address: this.#projecting.address, completedChunks: this.#projecting.completed, totalChunks: this.#projecting.total }),
    })
    this.#lifetime.abort()
    if (this.#retry !== undefined) clearTimeout(this.#retry)
    this.#watcher?.close()
    await this.#active?.catch(() => undefined)
    const server = this.#server
    if (server !== undefined) {
      await new Promise<void>((resolve, reject) => {
        server.close((caught) => caught === undefined ? resolve() : reject(caught))
        server.closeAllConnections()
      })
    }
    this.#log.info("index_closed", this.#coverage())
  }

  /** What the index has covered: the source head seen, the head indexed, and the counts. */
  #coverage(): Readonly<Record<string, unknown>> {
    return {
      ...(this.#sourceHead === undefined ? {} : { sourceHead: this.#sourceHead }),
      ...(this.#sidecar?.indexedHead === undefined ? {} : { indexedHead: this.#sidecar.indexedHead }),
      blocks: this.#sidecar?.blocks ?? 0,
      chunks: this.#sidecar?.chunks ?? 0,
    }
  }

  async #semanticChunks(block: WireBlock, target: SemanticSidecar): Promise<void> {
    const text = blockText(block)
    if (text === undefined) return
    const pieces = chunksOf(text).filter(piece => piece.text.trim().length > 0)
    const staged = target.staged(block.address)
    if (staged > pieces.length) throw new Error(`semantic prefix exceeds block ${block.address}`)
    this.#projecting = { address: block.address, total: pieces.length, completed: staged }
    const receive = (offset: number, vectors: readonly Float32Array[]): void => {
      const absolute = staged + offset
      if (vectors.length === 0 || absolute + vectors.length > pieces.length) throw new Error("embedder returned the wrong number of vectors")
      target.stage(block.address, vectors.map((vector, at): SemanticChunk => {
        const ordinal = absolute + at
        const piece = pieces[ordinal]!
        return {
          address: block.address,
          preview: piece.text.trim().slice(0, 200).replace(/\s+/g, " "), start: piece.start, end: piece.end,
          vector,
        }
      }))
      this.#projecting = { address: block.address, total: pieces.length, completed: absolute + vectors.length }
    }
    try {
      const remaining = pieces.slice(staged).map(piece => piece.text)
      if (remaining.length !== 0) {
        if (this.#embedder.embedBatches === undefined) receive(0, await this.#embedder.embed(remaining, this.#lifetime.signal))
        else await this.#embedder.embedBatches(remaining, receive, this.#lifetime.signal)
      }
    } finally {
      this.#projecting = undefined
    }
    if (target.staged(block.address) !== pieces.length) throw new Error("embedder left an incomplete semantic prefix")
  }

  async #walk(head: string, target: SemanticSidecar): Promise<void> {
    const stack: WalkFrame[] = [{ address: head, expanded: false }]
    const visiting = new Set<string>()
    while (stack.length > 0) {
      this.#lifetime.signal.throwIfAborted()
      const frame = stack[stack.length - 1] as WalkFrame
      if (target.covers(frame.address)) {
        visiting.delete(frame.address)
        stack.pop()
        continue
      }
      if (!frame.expanded) {
        frame.block = await this.#feed.read(frame.address, this.#lifetime.signal)
        frame.expanded = true
        visiting.add(frame.address)
        for (let at = frame.block.edges.length - 1; at >= 0; at -= 1) {
          const edge = frame.block.edges[at] as string
          if (target.covers(edge)) continue
          if (visiting.has(edge)) throw new Error(`machine door exposed a graph cycle at ${edge}`)
          stack.push({ address: edge, expanded: false })
        }
        continue
      }
      if (frame.block !== undefined) await this.#semanticChunks(frame.block, target)
      target.cover(frame.address)
      visiting.delete(frame.address)
      stack.pop()
    }
    target.finish(head)
  }

  async #synchronize(): Promise<void> {
    const snapshot = await this.#feed.snapshot(this.#lifetime.signal)
    this.#sourceHead = snapshot.head
    const scope = `${this.#feed.identity}|${snapshot.identity ?? ""}|${PROJECTOR}|${this.#embedder.id}`
    if (this.#sidecar === undefined || this.#scope !== scope) {
      this.#scopeHead = snapshot.head
      this.#scope = scope
      this.#sidecar = SemanticSidecar.open(this.#options.directory, scope, false, snapshot.head)
    }
    const indexed = this.#sidecar.indexedHead ?? this.#sidecar.anchor
    if (indexed !== undefined && !await this.#reaches(snapshot.head, indexed)) this.#sidecar = SemanticSidecar.open(this.#options.directory, scope, true, snapshot.head)
    const sidecar = this.#sidecar
    const beforeBlocks = sidecar.blocks
    const beforeChunks = sidecar.chunks
    this.#log.info("index_sync_started", { head: snapshot.head, blocks: beforeBlocks, chunks: beforeChunks })
    const progress = setInterval(() => this.#log.info("index_progress", {
      head: snapshot.head,
      phase: this.#projecting === undefined ? "walk" : "embed",
      blocks: this.#sidecar?.blocks ?? beforeBlocks,
      chunks: this.#sidecar?.chunks ?? beforeChunks,
      ...(this.#projecting === undefined ? {} : { address: this.#projecting.address, completedChunks: this.#projecting.completed, totalChunks: this.#projecting.total }),
    }), 30_000)
    progress.unref()
    try {
      await this.#walk(snapshot.head, sidecar)
    } finally {
      clearInterval(progress)
    }
    this.#error = undefined
    this.#log.info("index_caught_up", {
      head: snapshot.head,
      blocks: sidecar.blocks,
      chunks: sidecar.chunks,
      addedBlocks: sidecar.blocks - beforeBlocks,
      addedChunks: sidecar.chunks - beforeChunks,
      ...(this.#failures === 0 ? {} : { recoveredAfter: this.#failures }),
    })
    this.#failures = 0
  }

  /** Whether `target` stands in `root`'s closure, read nearest first: an indexed head is a few edges behind the head
   * that follows it, and a depth-first walk went down every session line and payload it passed on the way, most of
   * the record on every commit (staging 2026-09-23). */
  async #reaches(root: string, target: string, signal: AbortSignal = this.#lifetime.signal): Promise<boolean> {
    if (root === target) return true
    const pending = [root]
    const seen = new Set<string>(pending)
    for (let next = 0; next < pending.length; next++) {
      signal.throwIfAborted()
      if (next >= (this.#options.scopeBlocks ?? 100_000)) throw new Error("Recall ancestry exceeds its traversal bound")
      for (const edge of (await this.#feed.read(pending[next]!, signal)).edges) {
        if (edge === target) return true
        if (!seen.has(edge)) { seen.add(edge); pending.push(edge) }
      }
    }
    return false
  }

  #pump(): Promise<void> {
    this.#requested += 1
    if (this.#terminal) return this.#active ?? Promise.resolve()
    if (this.#retry !== undefined) return this.#active ?? Promise.resolve()
    if (this.#active !== undefined) return this.#active
    this.#active = (async () => {
      while (this.#completed < this.#requested) {
        const target = this.#requested
        let failed = false
        try {
          await this.#synchronize()
          if (this.#retry !== undefined) clearTimeout(this.#retry)
          this.#retry = undefined
        } catch (caught) {
          if (this.#lifetime.signal.aborted) return
          // An embedding service the composition names but the gateway does not offer is not a failure to wait out:
          // recall falls to the lexical projector, says so once, and catches up now (desktop on the dev Cloud
          // 2026-09-16: twenty 503s five minutes apart and a recall that was never ready).
          if (caught instanceof EmbedderFault && caught.absent && !(this.#embedder instanceof TrigramEmbedder)) {
            this.#log.fault("index_embedder_absent", { hint: errorMessage(caught), embedder: this.#embedder.id, mode: "lexical" })
            this.#embedder = new TrigramEmbedder()
            this.#failures = 0
            this.#error = undefined
            continue
          }
          failed = true
          this.#failures += 1
          this.#error = errorMessage(caught)
          const retryable = !(caught instanceof EmbedderFault) || caught.retryable
          const retryInMs = Math.min(this.#retryMs * (2 ** Math.min(this.#failures - 1, 6)), 5 * 60_000)
          this.#log.fault("index_failed", { hint: this.#error, retryable, failures: this.#failures, ...(retryable ? { retryInMs } : {}) })
          if (!retryable) {
            this.#terminal = true
            if (this.#retry !== undefined) clearTimeout(this.#retry)
            this.#retry = undefined
          }
          if (retryable && this.#retry === undefined) {
            this.#retry = setTimeout(() => {
              this.#retry = undefined
              void this.#pump()
            }, retryInMs)
            this.#retry.unref()
          }
        }
        this.#completed = target
        if (this.#terminal) {
          this.#completed = this.#requested
          break
        }
        // Notifications accumulated during a refusal are state to sample
        // after patience, not permission to bypass it with an immediate loop.
        if (failed) break
      }
    })().finally(() => {
      this.#active = undefined
      if (!this.#lifetime.signal.aborted && !this.#terminal && this.#retry === undefined && this.#completed < this.#requested) void this.#pump()
    })
    return this.#active
  }

  #state(): Readonly<Record<string, unknown>> {
    return {
      projector: `${PROJECTOR}|${this.#embedder.id}`,
      ...(this.#scopeHead === undefined ? {} : { scopeHead: this.#scopeHead }),
      ...this.#coverage(),
      ...(this.#error === undefined ? {} : { error: this.#error }),
    }
  }

  async #listen(): Promise<void> {
    const server: Server = createServer((request, response) => {
      void (async () => {
        const url = new URL(request.url ?? "/", "http://indexer")
        response.setHeader("content-type", "application/json")
        if (request.method === "GET" && url.pathname === "/health") {
          response.end(JSON.stringify(this.#state()))
          return
        }
        if (request.method === "GET" && url.pathname === "/search") {
          const query = url.searchParams.get("q")?.trim() ?? ""
          if (query === "") {
            response.statusCode = 400
            response.end(JSON.stringify({ error: "q is required" }))
            return
          }
          const limit = Number(url.searchParams.get("k") ?? 8)
          try {
            const root = url.searchParams.get("root") ?? undefined
            response.end(JSON.stringify(await this.search({ query, limit, ...(root === undefined ? {} : { root }) })))
          } catch (caught) {
            response.statusCode = 502
            response.end(JSON.stringify({ error: errorMessage(caught) }))
          }
          return
        }
        response.statusCode = 404
        response.end(JSON.stringify({ error: "route_unknown" }))
      })().catch((caught) => {
        response.statusCode = 500
        response.end(JSON.stringify({ error: errorMessage(caught) }))
      })
    })
    this.#server = server

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen(this.#options.port ?? 0, "127.0.0.1", () => {
        server.off("error", reject)
        resolve()
      })
    })
    const address = server.address()
    this.#port = typeof address === "object" && address !== null ? address.port : (this.#options.port ?? 0)
    this.#log.info("index_listening", { port: this.#port, door: this.#options.door, projector: `${PROJECTOR}|${this.#embedder.id}` })
  }
}
