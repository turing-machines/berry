import { createServer } from "node:http"
import type { Server } from "node:http"
import type { WireBlock } from "../server/wire.ts"
import type { Embedder } from "./embed.ts"
import { EmbedderFault } from "./embed.ts"
import { TrigramEmbedder } from "./embed.ts"
import { GraphFeed } from "./feed.ts"
import type { SemanticChunk } from "./sidecar.ts"
import { SemanticSidecar } from "./sidecar.ts"

const MIN_TEXT = 24
const CHUNK_SIZE = 1_500
const PAYLOAD_LIMIT = 256 * 1024
const PROJECTOR = `semantic-v2|min-${MIN_TEXT}|chunk-${CHUNK_SIZE}|payload-${PAYLOAD_LIMIT}`

export const chunksOf = (text: string): readonly string[] => {
  const chunks: string[] = []
  let offset = 0
  while (offset < text.length) {
    let end = Math.min(offset + CHUNK_SIZE, text.length)
    if (end < text.length) {
      const boundary = text.lastIndexOf(" ", end)
      if (boundary > offset + CHUNK_SIZE / 2) end = boundary
    }
    chunks.push(text.slice(offset, end))
    offset = end
  }
  return chunks
}

const blockText = (block: WireBlock): string | undefined => {
  if (block.data.length / 2 > PAYLOAD_LIMIT) return undefined
  let text: string
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(block.data, "hex"))
  } catch {
    return undefined
  }
  const normalized = text.trim()
  return normalized !== undefined && normalized.length >= MIN_TEXT ? normalized : undefined
}

type Log = Readonly<{
  info(message: string, data?: unknown): void
  fault(message: string, data?: unknown): void
}>

const SILENT: Log = { info: () => undefined, fault: () => undefined }

export type SemanticIndexOptions = Readonly<{
  door: string
  directory: string
  port?: number
  embedder?: Embedder
  log?: Log
  retryMs?: number
}>

type WalkFrame = { address: string; block?: WireBlock; expanded: boolean }

/** Semantic recall is one disposable projection over graph closure (§16).
 * The class is the one owner of the projector's live state — coverage
 * cursor, retry patience, the level-triggered pump; §14's ownership law. */
export class SemanticIndex {
  readonly #options: SemanticIndexOptions
  readonly #feed: GraphFeed
  readonly #embedder: Embedder
  readonly #log: Log
  readonly #retryMs: number
  readonly #lifetime = new AbortController()
  #server: Server | undefined
  #watcher: Readonly<{ close(): void }> | undefined
  #port = 0
  #sidecar: SemanticSidecar | undefined
  #scopeHead: string | undefined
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
    this.#feed = new GraphFeed(options.door)
    this.#embedder = options.embedder ?? new TrigramEmbedder()
    this.#log = options.log ?? SILENT
    this.#retryMs = options.retryMs ?? 5_000
    if (!Number.isSafeInteger(this.#retryMs) || this.#retryMs <= 0) throw new Error("index retry interval must be a positive integer")
  }

  /** Open the search door and start listening to the machine's
   * invalidations; the returned instance is the running projector. */
  static async start(options: SemanticIndexOptions): Promise<SemanticIndex> {
    const index = new SemanticIndex(options)
    await index.#listen()
    return index
  }

  get url(): string {
    return `http://127.0.0.1:${this.#port}`
  }

  caughtUp(): Promise<void> {
    return this.#pump()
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
    const pieces = chunksOf(text)
    const staged = target.staged(block.address)
    if (staged > pieces.length) throw new Error(`semantic prefix exceeds block ${block.address}`)
    this.#projecting = { address: block.address, total: pieces.length, completed: staged }
    const receive = (offset: number, vectors: readonly Float32Array[]): void => {
      const absolute = staged + offset
      if (vectors.length === 0 || absolute + vectors.length > pieces.length) throw new Error("embedder returned the wrong number of vectors")
      target.stage(block.address, vectors.map((vector, at): SemanticChunk => {
        const ordinal = absolute + at
        const piece = pieces[ordinal] as string
        return {
          address: block.address,
          preview: piece.slice(0, 200).replace(/\s+/g, " ").trim(),
          vector,
        }
      }))
      this.#projecting = { address: block.address, total: pieces.length, completed: absolute + vectors.length }
    }
    try {
      const remaining = pieces.slice(staged)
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
    const indexed = this.#sidecar?.indexedHead
    if (this.#sidecar === undefined || (indexed !== undefined && !await this.#reaches(snapshot.head, indexed))) {
      this.#scopeHead = snapshot.head
      const scope = `${this.#options.door}|${snapshot.head}|${PROJECTOR}|${this.#embedder.id}`
      this.#sidecar = SemanticSidecar.open(this.#options.directory, scope)
    }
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

  async #reaches(root: string, target: string): Promise<boolean> {
    const pending = [root]
    const seen = new Set<string>()
    while (pending.length > 0) {
      this.#lifetime.signal.throwIfAborted()
      const address = pending.pop() as string
      if (address === target) return true
      if (seen.has(address)) continue
      seen.add(address)
      pending.push(...(await this.#feed.read(address, this.#lifetime.signal)).edges)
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
          failed = true
          this.#failures += 1
          this.#error = caught instanceof Error ? caught.message : String(caught)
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
    })().finally(() => { this.#active = undefined })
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
          const sidecar = this.#sidecar
          if (sidecar === undefined) {
            response.statusCode = 503
            response.end(JSON.stringify({ error: this.#error ?? "index has not opened" }))
            return
          }
          const limit = Math.min(Math.max(Number(url.searchParams.get("k") ?? 8) || 8, 1), 50)
          try {
            const [vector] = await this.#embedder.embed([query], this.#lifetime.signal)
            if (vector === undefined) throw new Error("embedder returned no query vector")
            response.end(JSON.stringify({ ...this.#state(), hits: sidecar.search(vector, limit) }))
          } catch (caught) {
            response.statusCode = 502
            response.end(JSON.stringify({ error: caught instanceof Error ? caught.message : String(caught) }))
          }
          return
        }
        response.statusCode = 404
        response.end(JSON.stringify({ error: "route_unknown" }))
      })().catch((caught) => {
        response.statusCode = 500
        response.end(JSON.stringify({ error: caught instanceof Error ? caught.message : String(caught) }))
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
    this.#watcher = this.#feed.listen(() => { void this.#pump() }, (caught) => this.#log.fault("index_notice_invalid", { hint: caught instanceof Error ? caught.message : String(caught) }))
    this.#log.info("index_listening", { port: this.#port, door: this.#options.door, projector: `${PROJECTOR}|${this.#embedder.id}` })
  }
}
