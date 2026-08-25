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

export type SemanticIndex = Readonly<{
  url: string
  port: number
  caughtUp(): Promise<void>
  close(): Promise<void>
}>

type WalkFrame = { address: string; entry?: WireMemoryEntry; expanded: boolean }

/** Semantic recall is one disposable projection over graph closure (§16). */
export const startSemanticIndex = async (options: SemanticIndexOptions): Promise<SemanticIndex> => {
  const feed = new GraphFeed(options.door, options.fetch)
  const embedder: Embedder = options.embedder ?? new TrigramEmbedder()
  const log = options.log ?? SILENT
  const lifetime = new AbortController()
  let sidecar: SemanticSidecar | undefined
  let machineId: string | undefined
  let sourceHead: string | undefined
  let error: string | undefined
  let requested = 0
  let completed = 0
  let active: Promise<void> | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let terminal = false
  let failures = 0
  let projecting: Readonly<{ address: string; total: number; completed: number }> | undefined
  const retryMs = options.retryMs ?? 5_000
  if (!Number.isSafeInteger(retryMs) || retryMs <= 0) throw new Error("index retry interval must be a positive integer")

  const semanticChunks = async (block: WireBlock, target: SemanticSidecar): Promise<readonly SemanticChunk[]> => {
    const text = await blockText(block, feed, lifetime.signal)
    if (text === undefined) return []
    const pieces = chunksOf(text)
    const staged = target.staged(block.id)
    if (staged > pieces.length) throw new Error(`semantic prefix exceeds block ${block.id}`)
    projecting = { address: block.id, total: pieces.length, completed: staged }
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
      projecting = { address: block.id, total: pieces.length, completed: absolute + vectors.length }
    }
    try {
      const remaining = pieces.slice(staged)
      if (remaining.length !== 0) {
        if (embedder.embedBatches === undefined) receive(0, await embedder.embed(remaining, lifetime.signal))
        else await embedder.embedBatches(remaining, receive, lifetime.signal)
      }
    } finally {
      projecting = undefined
    }
    if (target.staged(block.id) !== pieces.length) throw new Error("embedder left an incomplete semantic prefix")
    return []
  }

  const walk = async (head: string, target: SemanticSidecar): Promise<void> => {
    const stack: WalkFrame[] = [{ address: head, expanded: false }]
    const visiting = new Set<string>()
    while (stack.length > 0) {
      lifetime.signal.throwIfAborted()
      const frame = stack[stack.length - 1] as WalkFrame
      if (target.covers(frame.address)) {
        visiting.delete(frame.address)
        stack.pop()
        continue
      }
      if (!frame.expanded) {
        frame.entry = await feed.read(frame.address, lifetime.signal)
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
      const chunks = frame.entry?.kind === "block" ? await semanticChunks(frame.entry.block, target) : []
      target.cover(frame.address, chunks)
      visiting.delete(frame.address)
      stack.pop()
    }
    target.finish(head)
  }

  const synchronize = async (): Promise<void> => {
    const snapshot = await feed.snapshot(lifetime.signal)
    machineId = snapshot.machineId
    sourceHead = snapshot.head
    const scope = `${snapshot.machineId}|${PROJECTOR}|${embedder.id}`
    if (sidecar === undefined || sidecar.scope !== scope) sidecar = SemanticSidecar.open(options.directory, scope)
    const beforeBlocks = sidecar.blocks
    const beforeChunks = sidecar.chunks
    log.info("index_sync_started", { head: snapshot.head, blocks: beforeBlocks, chunks: beforeChunks })
    const progress = setInterval(() => log.info("index_progress", {
      head: snapshot.head,
      phase: projecting === undefined ? "walk" : "embed",
      blocks: sidecar?.blocks ?? beforeBlocks,
      chunks: sidecar?.chunks ?? beforeChunks,
      ...(projecting === undefined ? {} : { address: projecting.address, completedChunks: projecting.completed, totalChunks: projecting.total }),
    }), 30_000)
    const progressTimer = progress as unknown as { unref?: () => void }
    progressTimer.unref?.()
    try {
      await walk(snapshot.head, sidecar)
    } finally {
      clearInterval(progress)
    }
    error = undefined
    log.info("index_caught_up", {
      head: snapshot.head,
      blocks: sidecar.blocks,
      chunks: sidecar.chunks,
      addedBlocks: sidecar.blocks - beforeBlocks,
      addedChunks: sidecar.chunks - beforeChunks,
      ...(failures === 0 ? {} : { recoveredAfter: failures }),
    })
    failures = 0
  }

  const pump = (): Promise<void> => {
    requested += 1
    if (terminal) return active ?? Promise.resolve()
    if (retry !== undefined) return active ?? Promise.resolve()
    if (active !== undefined) return active
    active = (async () => {
      while (completed < requested) {
        const target = requested
        let failed = false
        try {
          await synchronize()
          if (retry !== undefined) clearTimeout(retry)
          retry = undefined
        } catch (caught) {
          if (lifetime.signal.aborted) return
          failed = true
          failures += 1
          error = caught instanceof Error ? caught.message : String(caught)
          const retryable = !(caught instanceof EmbedderFault) || caught.retryable
          const retryInMs = Math.min(retryMs * (2 ** Math.min(failures - 1, 6)), 5 * 60_000)
          log.fault("index_failed", { hint: error, retryable, failures, ...(retryable ? { retryInMs } : {}) })
          if (!retryable) {
            terminal = true
            if (retry !== undefined) clearTimeout(retry)
            retry = undefined
          }
          if (retryable && retry === undefined) {
            retry = setTimeout(() => {
              retry = undefined
              void pump()
            }, retryInMs)
            const timer = retry as unknown as { unref?: () => void }
            timer.unref?.()
          }
        }
        completed = target
        if (terminal) {
          completed = requested
          break
        }
        // Notifications accumulated during a refusal are state to sample
        // after patience, not permission to bypass it with an immediate loop.
        if (failed) break
      }
    })().finally(() => { active = undefined })
    return active
  }

  const server: Server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? "/", "http://indexer")
      response.setHeader("content-type", "application/json")
      const state = {
        projector: `${PROJECTOR}|${embedder.id}`,
        ...(machineId === undefined ? {} : { machineId }),
        ...(sourceHead === undefined ? {} : { sourceHead }),
        ...(sidecar?.indexedHead === undefined ? {} : { indexedHead: sidecar.indexedHead }),
        blocks: sidecar?.blocks ?? 0,
        chunks: sidecar?.chunks ?? 0,
        ...(error === undefined ? {} : { error }),
      }
      if (request.method === "GET" && url.pathname === "/health") {
        response.end(JSON.stringify(state))
        return
      }
      if (request.method === "GET" && url.pathname === "/search") {
        const query = url.searchParams.get("q")?.trim() ?? ""
        if (query === "") {
          response.statusCode = 400
          response.end(JSON.stringify({ error: "q is required" }))
          return
        }
        if (sidecar === undefined) {
          response.statusCode = 503
          response.end(JSON.stringify({ error: error ?? "index has not opened" }))
          return
        }
        const limit = Math.min(Math.max(Number(url.searchParams.get("k") ?? 8) || 8, 1), 50)
        try {
          const [vector] = await embedder.embed([query], lifetime.signal)
          if (vector === undefined) throw new Error("embedder returned no query vector")
          response.end(JSON.stringify({ ...state, hits: sidecar.search(vector, limit) }))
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

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(options.port ?? 0, "127.0.0.1", () => {
      server.off("error", reject)
      resolve()
    })
  })
  const address = server.address()
  const port = typeof address === "object" && address !== null ? address.port : (options.port ?? 0)
  const watcher = feed.listen(() => { void pump() }, (caught) => log.fault("index_notice_invalid", { hint: caught instanceof Error ? caught.message : String(caught) }))
  log.info("index_listening", { port, door: options.door, projector: `${PROJECTOR}|${embedder.id}` })

  return {
    url: `http://127.0.0.1:${port}`,
    port,
    caughtUp: pump,
    async close() {
      log.info("index_closing", {
        ...(sourceHead === undefined ? {} : { sourceHead }),
        ...(sidecar?.indexedHead === undefined ? {} : { indexedHead: sidecar.indexedHead }),
        blocks: sidecar?.blocks ?? 0,
        chunks: sidecar?.chunks ?? 0,
        active: active !== undefined,
        ...(projecting === undefined ? {} : { address: projecting.address, completedChunks: projecting.completed, totalChunks: projecting.total }),
      })
      lifetime.abort()
      if (retry !== undefined) clearTimeout(retry)
      watcher.close()
      await active?.catch(() => undefined)
      await new Promise<void>((resolve, reject) => {
        server.close((caught) => caught === undefined ? resolve() : reject(caught))
        server.closeAllConnections()
      })
      log.info("index_closed", {
        ...(sourceHead === undefined ? {} : { sourceHead }),
        ...(sidecar?.indexedHead === undefined ? {} : { indexedHead: sidecar.indexedHead }),
        blocks: sidecar?.blocks ?? 0,
        chunks: sidecar?.chunks ?? 0,
      })
    },
  }
}
