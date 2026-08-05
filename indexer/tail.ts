import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs'

import { fromBase64, utf8Decode } from '../core/bytes.ts'
import type { Block, Hash } from '../core/block.ts'
import type { BlobStore, TapeReader } from '../core/ports.ts'
import { spoken } from '../core/aci/window.ts'

/**
 * The projection's feed: tail the tape CONTAINER from disk — an outside
 * reader needs no hook, because refs are observable and output is
 * reading (concept §7); the append-only JSONL is the interchange
 * artifact itself. Bytes are consumed from a checkpoint offset, split on
 * newlines with multi-byte characters kept whole across reads; a final
 * line still missing its terminator is a write in flight, not a block.
 * The machine already verified this file at its own load — a projection
 * reads the same disk and does not re-litigate the hashes; a line that
 * does not parse is corruption, reported on /health and never crashed
 * over.
 */

const CHUNK = 1_500
const MIN = 24

export class TailReader implements TapeReader {
  readonly blocks: Block[] = []
  readonly names = new Map<string, Hash>()
  readonly heads = new Map<string, Hash>()
  /** Byte offset consumed through the last COMPLETE line. */
  offset: number
  /** Total blocks seen (the coverage denominator). */
  total = 0
  /** A line that would not parse — the projection's honest stop. */
  corrupt?: string

  private readonly file: string
  private readonly blobs?: BlobStore
  private readonly byHash = new Map<Hash, Block>()
  private pending: Buffer = Buffer.alloc(0)
  private headerSeen: boolean

  constructor(file: string, blobs?: BlobStore, offset = 0) {
    this.file = file
    this.blobs = blobs
    this.offset = offset
    this.headerSeen = offset > 0
  }

  /** True when everything durable has been consumed. */
  atEof(): boolean {
    if (!existsSync(this.file)) return true
    return statSync(this.file).size <= this.offset + this.pending.length
  }

  /** Consume new complete lines; return the blocks they carried. */
  poll(): Block[] {
    if (this.corrupt || !existsSync(this.file)) return []
    const size = statSync(this.file).size
    const start = this.offset + this.pending.length
    if (size <= start) return []
    const fd = openSync(this.file, 'r')
    const buf = Buffer.alloc(size - start)
    try {
      readSync(fd, buf, 0, buf.length, start)
    } finally {
      closeSync(fd)
    }
    let data = Buffer.concat([this.pending, buf])
    const out: Block[] = []
    for (;;) {
      const nl = data.indexOf(0x0a)
      if (nl < 0) break
      const line = data.subarray(0, nl).toString('utf8')
      data = data.subarray(nl + 1)
      this.offset += Buffer.byteLength(line) + 1
      if (!line.trim()) continue
      if (!this.headerSeen) {
        this.headerSeen = true
        continue // line 1 — the container header, not a block
      }
      try {
        const b = JSON.parse(line) as Block
        if (typeof b?.hash !== 'string' || typeof b.type !== 'string') throw new Error('not a block')
        this.blocks.push(b)
        this.byHash.set(b.hash, b)
        this.total++
        out.push(b)
      } catch {
        this.corrupt = `unparseable line at byte ${this.offset - Buffer.byteLength(line) - 1}`
        break
      }
    }
    this.pending = data
    return out
  }

  get(hash: Hash): Block | undefined {
    return this.byHash.get(hash)
  }

  *trajectory(from?: Hash): Generator<Block> {
    let cur = from ? this.byHash.get(from) : undefined
    while (cur) {
      yield cur
      cur = cur.parents[0] ? this.byHash.get(cur.parents[0]) : undefined
    }
  }

  text(at: Hash): string | undefined {
    const b = this.byHash.get(at)
    if (!b) return undefined
    if (typeof b.payload === 'string') return b.payload
    if (b.type !== 'data' || !this.blobs) return undefined
    const data = this.blobs.load(String((b.payload as { blob?: unknown })?.blob ?? ''))
    return data === undefined ? undefined : (utf8Decode(fromBase64(data)) ?? undefined)
  }
}

/**
 * What a block offers the index — read through the core's own readers,
 * so the index holds no opinion of the tape the projections don't. The
 * skips are the card's tuning, never law: quote envelopes (their content
 * is indexed on its own line), the machine's trace, args seeds (JSON
 * objects addressed at a callee), fault outputs, binary blobs.
 */
export function indexText(tape: TailReader, b: Block): string | undefined {
  let text: string | undefined
  if (b.type === 'user' || b.type === 'assistant') {
    if (typeof b.payload !== 'string') return undefined
    if (b.by === 'core') return undefined
    if (b.type === 'user' && b.payload.trimStart().startsWith('{')) return undefined
    text = b.payload
  } else if (b.type === 'result') {
    const out = spoken(tape, b.hash)
    if (!out || out.startsWith('fault:')) return undefined
    text = out
  } else if (b.type === 'data') {
    text = tape.text(b.hash)
  } else return undefined
  return text && text.length >= MIN ? text : undefined
}

/** Long texts compete as pieces; the block answers (store dedupes by `at`). */
export function chunksOf(text: string): string[] {
  const out: string[] = []
  for (let i = 0; i < text.length; i += CHUNK) out.push(text.slice(i, i + CHUNK))
  return out
}
