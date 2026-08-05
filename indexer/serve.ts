import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { FsBlobStore } from '../adapters/blobs.ts'
import { cachedEmbed } from './cache.ts'
import { teiEmbed, trigramEmbed, type Embed } from './embed.ts'
import { SidecarStore, type Hit } from './store.ts'
import { chunksOf, indexText, TailReader } from './tail.ts'

/**
 * The recall service — a PROJECTION beside the tape (docs/recall.md),
 * kin to the display: it tails the container from disk, replays what the
 * blocks speak through the core's readers, embeds it, and answers by
 * meaning over localhost. Best-effort, honestly: it owes no deliveries
 * and holds no register — /health states the coverage and the seated
 * card, so detached freshness is visible, never mistaken for an answer.
 * The checkpoint advances only when a batch is durably in the sidecar:
 * an embedder outage re-reads, the content-addressed ids dedupe, and a
 * restart resumes where the index truly stands.
 */

export type Indexer = {
  port: number
  url: string
  /** Drive the pump until the tail is at EOF and everything read is indexed. */
  caughtUp(): Promise<void>
  close(): Promise<void>
}

export async function startIndexer(o: {
  tape: string
  port?: number
  embed?: Embed
  pollMs?: number
}): Promise<Indexer> {
  // The remote card wears the vector cache: a wiped home re-reads the
  // same seed texts, and re-INFERRING them is what saturated the
  // embedder at every fresh start — a vector is a pure function of
  // (card, text), so the cache lives outside the home and survives the
  // wipe. The trigram card is free and needs none.
  const embed =
    o.embed ??
    (process.env.EMBED_URL
      ? cachedEmbed(
          teiEmbed(process.env.EMBED_URL),
          join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'berry', 'embed'),
        )
      : trigramEmbed())
  const store = SidecarStore.open(`${o.tape}.index`, embed.id)
  const tail = new TailReader(o.tape, new FsBlobStore(`${o.tape}.blobs`), store.meta.offset)
  tail.total = store.meta.blocks

  type Pending = { id: string; at: string; type: string; by: string; pos: number; text: string }
  const queue: Pending[] = []
  let embedError: string | undefined
  let pumping = false
  // The batch adapts to the seated card: an embedder refusing its size
  // OR timing out on it halves the batch until it fits — the card's
  // capacity is discovered, never configured. Eight is a polite opening
  // for a CPU embedder; a fast card just takes more pumps.
  let batchSize = 8

  const pump = async (): Promise<void> => {
    if (pumping) return
    pumping = true
    try {
      const fresh = tail.poll()
      fresh.forEach((b, j) => {
        // The block's tape position: the batch lands in order, so each
        // one's index is the total before it — never the batch's last.
        const pos = tail.total - fresh.length + j
        const text = indexText(tail, b)
        if (text === undefined) return
        chunksOf(text).forEach((piece, i) => {
          const id = `${b.hash}:${i}`
          if (!store.has(id)) queue.push({ id, at: b.hash, type: b.type, by: b.by, pos, text: piece })
        })
      })
      while (queue.length) {
        const batch = queue.slice(0, batchSize)
        let vs: Float32Array[]
        try {
          vs = await embed.embed(batch.map((p) => p.text))
          embedError = undefined
        } catch (e) {
          const msg = String((e as Error)?.message ?? e)
          if (/batch size|timeout|abort/i.test(msg) && batchSize > 1) {
            batchSize = Math.max(1, Math.floor(batchSize / 2))
            continue
          }
          embedError = msg
          return // the queue stands; the checkpoint holds; the next pump retries
        }
        store.add(
          batch.map((p, i) => ({
            id: p.id,
            at: p.at,
            type: p.type,
            by: p.by,
            pos: p.pos,
            glimpse: p.text.slice(0, 200).replace(/\s+/g, ' ').trim(),
            v: vs[i]!,
          })),
          queue.length <= batch.length ? tail.offset : store.meta.offset,
          tail.total,
          embed.dim,
        )
        queue.splice(0, batch.length)
      }
      // Everything read is stored: the checkpoint stands at the tail.
      if (tail.offset > store.meta.offset) store.add([], tail.offset, tail.total, embed.dim)
    } finally {
      pumping = false
    }
  }

  const interval = setInterval(() => void pump(), o.pollMs ?? 400)
  ;(interval as unknown as { unref?: () => void }).unref?.()

  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      res.setHeader('Content-Type', 'application/json')
      if (url.pathname === '/health') {
        res.end(
          JSON.stringify({
            embedder: embed.id,
            blocks: tail.total,
            indexed: store.indexed,
            offset: store.meta.offset,
            ...(embedError ? { embedError } : {}),
            ...(tail.corrupt ? { corrupt: tail.corrupt } : {}),
          }),
        )
        return
      }
      if (url.pathname === '/search') {
        const q = url.searchParams.get('q') ?? ''
        if (!q.trim()) {
          res.statusCode = 400
          res.end(JSON.stringify({ error: 'q is required' }))
          return
        }
        const k = Math.min(Math.max(Number(url.searchParams.get('k') ?? 8) || 8, 1), 50)
        const by = url.searchParams.get('by') ?? undefined
        const beforeRaw = url.searchParams.get('before')
        const before = beforeRaw === null ? undefined : Number(beforeRaw)
        let hits: Hit[]
        try {
          const [qv] = await embed.embed([q])
          hits = store.search(qv!, k, { by, before })
        } catch (e) {
          res.statusCode = 502
          res.end(JSON.stringify({ error: `embedder: ${String((e as Error)?.message ?? e)}` }))
          return
        }
        res.end(
          JSON.stringify({ embedder: embed.id, blocks: tail.total, indexed: store.indexed, hits }),
        )
        return
      }
      res.statusCode = 404
      res.end(JSON.stringify({ error: 'unknown path — /search or /health' }))
    })().catch(() => {
      res.statusCode = 500
      res.end(JSON.stringify({ error: 'internal' }))
    })
  })

  await new Promise<void>((resolve) => server.listen(o.port ?? 0, '127.0.0.1', resolve))
  const addr = server.address()
  const port = typeof addr === 'object' && addr ? addr.port : (o.port ?? 0)

  return {
    port,
    url: `http://127.0.0.1:${port}`,
    async caughtUp() {
      // Resolves at a STEADY state, not only a happy one: everything
      // readable consumed and either indexed or blocked by the embedder
      // — the caller reads /health for which. A helper that spins until
      // perfection hangs its caller on the first weather.
      for (;;) {
        await pump()
        if (tail.corrupt || (tail.atEof() && (queue.length === 0 || embedError !== undefined)))
          return
        await new Promise((r) => setTimeout(r, 25))
      }
    },
    async close() {
      clearInterval(interval)
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

// The operator's entry: RECALL_PORT (default 7787) over the machine home.
if (process.argv[1]?.endsWith('serve.ts')) {
  const tape = `${process.env.BERRY_HOME ?? '.berry'}/tape.jsonl`
  const port = Number(process.env.RECALL_PORT ?? 7787)
  void startIndexer({ tape, port }).then((ix) =>
    console.log(`recall indexer on ${ix.url} — tailing ${tape}`),
  )
}
