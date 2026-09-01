import { createServer } from "node:http"
import type { Server } from "node:http"
import type { WireBlock, WireContent, WireMemoryEntry } from "../server/wire.ts"
import type { Embedder } from "./embed.ts"
import { EmbedderFault } from "./embed.ts"
import { TrigramEmbedder } from "./embed.ts"
import { GraphFeed } from "./feed.ts"
import type { SemanticChunk } from "./sidecar.ts"
import { SemanticSidecar } from "./sidecar.ts"

const MIN_TEXT = 24
const CHUNK_SIZE = 1_500
const PAYLOAD_LIMIT = 256 * 1024
const PROJECTOR = `semantic-v1|min-${MIN_TEXT}|chunk-${CHUNK_SIZE}|payload-${PAYLOAD_LIMIT}`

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

const contentText = (content: WireContent): string | undefined => {
  const texts = content.filter((part) => part.kind === "text").map((part) => part.kind === "text" ? part.text : "")
  return texts.length === 0 ? undefined : texts.join("\n")
}

const blockText = async (block: WireBlock, feed: GraphFeed, signal: AbortSignal): Promise<string | undefined> => {
  const body = block.body
  let text: string | undefined
  switch (body.kind) {
    case "input":
      text = contentText(body.content)
      break
    case "output":
      text = contentText(body.completion.content)
      break
    case "result":
      text = contentText(body.content)
      break
    case "data":
      if (block.provenance === "processor") text = contentText(body.content)
      break
    case "bytes":
      if ((body.mediaType.startsWith("text/") || body.mediaType === "application/json") && body.size <= PAYLOAD_LIMIT) {
        text = await feed.text(block.id, signal)
      }
      break
  }
  const normalized = text?.trim()
  return normalized !== undefined && normalized.length >= MIN_TEXT ? normalized : undefined
}

const kindOf = (block: WireBlock): string => {
  switch (block.body.kind) {
    case "input": return "user"
    case "output": return "assistant"
    case "result": return "tool"
    case "bytes": return "payload"
    default: return "data"
  }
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
  fetch?: typeof globalThis.fetch
  log?: Log
  retryMs?: number
}>

type WalkFrame = { address: string; entry?: WireMemoryEntry; expanded: boolean }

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
  #machineId: string | undefined
  #epoch: string | undefined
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
    this.#feed = new GraphFeed(options.door, options.fetch)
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

  get port(): number {
    return this.#port
  }

  caughtUp(): Promise<void> {
    return this.#pump()
  }

  async close(): Promise<void> {
    this.#log.info("index_closing", {
      ...(this.#sourceHead === undefined ? {} : { sourceHead: this.#sourceHead }),
      ...(this.#sidecar?.indexedHead === undefined ? {} : { indexedHead: this.#sidecar.indexedHead }),
      blocks: this.#sidecar?.blocks ?? 0,
      chunks: this.#sidecar?.chunks ?? 0,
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
    this.#log.info("index_closed", {
      ...(this.#sourceHead === undefined ? {} : { sourceHead: this.#sourceHead }),
      ...(this.#sidecar?.indexedHead === undefined ? {} : { indexedHead: this.#sidecar.indexedHead }),
      blocks: this.#sidecar?.blocks ?? 0,
      chunks: this.#sidecar?.chunks ?? 0,
    })
  }

  async #semanticChunks(block: WireBlock, target: SemanticSidecar): Promise<readonly SemanticChunk[]> {
    const text = await blockText(block, this.#feed, this.#lifetime.signal)
    if (text === undefined) return []
    const pieces = chunksOf(text)
    const staged = target.staged(block.id)
    if (staged > pieces.length) throw new Error(`semantic prefix exceeds block ${block.id}`)
    this.#projecting = { address: block.id, total: pieces.length, completed: staged }
    const receive = (offset: number, vectors: readonly Float32Array[]): void => {
      const absolute = staged + offset
      if (vectors.length === 0 || absolute + vectors.length > pieces.length) throw new Error("embedder returned the wrong number of vectors")
      target.stage(block.id, vectors.map((vector, at): SemanticChunk => {
        const ordinal = absolute + at
        const piece = pieces[ordinal] as string
        return {
          id: `${block.id}:${ordinal}`,
          address: block.id,
          kind: kindOf(block),
          preview: piece.slice(0, 200).replace(/\s+/g, " ").trim(),
          vector,
        }
      }))
      this.#projecting = { address: block.id, total: pieces.length, completed: absolute + vectors.length }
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
    if (target.staged(block.id) !== pieces.length) throw new Error("embedder left an incomplete semantic prefix")
    return []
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
        frame.entry = await this.#feed.read(frame.address, this.#lifetime.signal)
        frame.expanded = true
        visiting.add(frame.address)
        if (frame.entry.kind === "block") {
          for (let at = frame.entry.block.parents.length - 1; at >= 0; at -= 1) {
            const parent = frame.entry.block.parents[at] as string
            if (target.covers(parent)) continue
            if (visiting.has(parent)) throw new Error(`machine door exposed a graph cycle at ${parent}`)
            stack.push({ address: parent, expanded: false })
          }
        }
        continue
      }
      const chunks = frame.entry?.kind === "block" ? await this.#semanticChunks(frame.entry.block, target) : []
      target.cover(frame.address, chunks)
      visiting.delete(frame.address)
      stack.pop()
    }
    target.finish(head)
  }

  async #synchronize(): Promise<void> {
    const snapshot = await this.#feed.snapshot(this.#lifetime.signal)
    this.#machineId = snapshot.machineId
    this.#epoch = snapshot.epoch
    this.#sourceHead = snapshot.head
    const scope = `${snapshot.machineId}|${snapshot.epoch}|${PROJECTOR}|${this.#embedder.id}`
    if (this.#sidecar === undefined || this.#sidecar.scope !== scope) this.#sidecar = SemanticSidecar.open(this.#options.directory, scope)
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
    const progressTimer = progress as unknown as { unref?: () => void }
    progressTimer.unref?.()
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
            const timer = this.#retry as unknown as { unref?: () => void }
            timer.unref?.()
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
      ...(this.#machineId === undefined ? {} : { machineId: this.#machineId }),
      ...(this.#epoch === undefined ? {} : { epoch: this.#epoch }),
      ...(this.#sourceHead === undefined ? {} : { sourceHead: this.#sourceHead }),
      ...(this.#sidecar?.indexedHead === undefined ? {} : { indexedHead: this.#sidecar.indexedHead }),
      blocks: this.#sidecar?.blocks ?? 0,
      chunks: this.#sidecar?.chunks ?? 0,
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
