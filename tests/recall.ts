/**
 * Recall: the projection answers by meaning — addresses, never content.
 * Carved from the one smoke monolith along its organ joints; run by
 * tests/run.ts, standalone with `node tests/recall.ts`.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { FsBlobStore } from '../adapters/blobs.ts'
import { JsonlStore } from '../adapters/jsonl-store.ts'
import { sha256 } from '../adapters/sha256.ts'
import { ShellPeripheral } from '../adapters/shell.ts'
import { cachedEmbed } from '../indexer/cache.ts'
import { startIndexer } from '../indexer/serve.ts'
import { toBase64, utf8Encode } from '../core/bytes.ts'
import { trigramEmbed, type Embed } from '../indexer/embed.ts'
import { Branch, Tape } from '../core/tape.ts'
import { exec } from './lib.ts'

const dir = mkdtempSync(join(tmpdir(), 'berry-recall-'))
const work = join(dir, '.berry', 'work')
mkdirSync(work, { recursive: true })

// ── recall: the projection answers by meaning — addresses, never content ────

// The vector cache: a wiped home re-reads the same texts, and
// re-INFERRING them is what saturated the CPU embedder at every fresh
// start (the unresponsive-embedder mornings). A vector is a pure
// function of (card, text): cached by content hash outside the home, a
// repeat costs a disk read — and a second card over the same directory
// (a fresh process after a wipe) answers without touching the service.
{
  const cdir = join(dir, 'embed-cache')
  let asked: string[][] = []
  const inner = (id: string): Embed => ({
    id,
    dim: 0,
    async embed(texts: string[]) {
      asked.push([...texts])
      return texts.map((t) => Float32Array.from([t.length, 1, 2]))
    },
  })
  const c1 = cachedEmbed(inner('tei:test'), cdir)
  await c1.embed(['aa', 'bbb'])
  const second = await c1.embed(['aa', 'bbb', 'cccc'])
  assert.deepEqual(
    asked,
    [['aa', 'bbb'], ['cccc']],
    'only misses reach the service — hits come from disk',
  )
  assert.deepEqual([...second[0]!], [2, 1, 2], 'a cached vector reads back bit-equal')
  asked = []
  const c2 = cachedEmbed(inner('tei:test'), cdir)
  const revived = await c2.embed(['aa', 'cccc'])
  assert.equal(asked.length, 0, 'a fresh card over the same directory never touches the service')
  assert.equal(c2.dim, 3, 'the all-hit path still states the dim')
  assert.deepEqual([...revived[1]!], [4, 1, 2])
  asked = []
  const c3 = cachedEmbed(inner('tei:other-model'), cdir)
  await c3.embed(['aa'])
  assert.equal(asked.length, 1, "a different card id shares nothing — the id keys every entry")
}

// The associative floor (docs/recall.md), witnessed offline on the
// dependency-free card: the indexer tails the CONTAINER from disk like
// any watcher (output is reading — no hook, no wiring), indexes what
// blocks SPEAK through the core's own readers, and answers with
// addresses the tape can speak. The tail is live, a restart re-reads
// nothing it stored (keys are content addresses), and the seed's recall
// instrument renders the page end to end.
{
  const xfile = join(dir, 'recall.jsonl')
  const xt = new Tape(new JsonlStore(xfile), sha256, undefined, new FsBlobStore(xfile + '.blobs'))
  const xline = new Branch(xt, undefined, 'berry')
  xline.append('user', 'please build me a telegram bridge with long polling', 'user')
  const bridge = xline.append('assistant', 'the bridge daemon is ready and polling for updates', 'berry')
  xline.append('user', 'unrelated: what is the capital of france', 'user')
  const paris = xline.append('assistant', 'paris is the capital of france, down on the seine', 'berry')
  const saved = xt.blobs!.save(toBase64(utf8Encode('the garden gate code is 4711, keep it safe')))
  const gate = xline.append(
    'data',
    { blob: saved.blob, size: saved.size, media: 'text/plain', name: 'gate.txt' },
    'user',
  )

  const search = async (url: string, q: string) => {
    const r = await fetch(`${url}/search?q=${encodeURIComponent(q)}`)
    return (await r.json()) as { hits: Array<{ at: string }>; indexed: number }
  }

  const ix = await startIndexer({ tape: xfile, embed: trigramEmbed(), pollMs: 50 })
  await ix.caughtUp()
  const h1 = await search(ix.url, 'daemon ready and polling for updates')
  assert.equal(h1.hits[0]?.at, bridge.hash, 'meaning finds the bridge reply first')
  const h2 = await search(ix.url, 'paris down on the seine')
  assert.equal(h2.hits[0]?.at, paris.hash, 'meaning separates topics')
  const h3 = await search(ix.url, 'garden gate code')
  assert.equal(h3.hits[0]?.at, gate.hash, "a data blob's decoded text is memory too")

  // The tail is live: a block landed after the start is found — no restart.
  const late = xline.append('assistant', 'the quarterly report shows revenue growth in autumn', 'berry')
  await ix.caughtUp()
  const h4 = await search(ix.url, 'quarterly revenue report growth')
  assert.equal(h4.hits[0]?.at, late.hash, 'the projection follows the growing tape')
  const indexedOnce = h4.indexed
  await ix.close()

  // The restart: same sidecar, nothing re-indexed — idempotent by address.
  const ix2 = await startIndexer({ tape: xfile, embed: trigramEmbed(), pollMs: 50 })
  await ix2.caughtUp()
  const h5 = await search(ix2.url, 'paris down on the seine')
  assert.equal(h5.indexed, indexedOnce, 'a restart re-reads nothing it stored')
  assert.equal(h5.hits[0]?.at, paris.hash, 'and the reloaded sidecar still answers')

  // The seed instrument, end to end: the page carries addresses — recall
  // returns addresses, the tape returns content.
  const page = await exec(
    new ShellPeripheral(join(dir, '.berry')),
    'recall',
    readFileSync(join(import.meta.dirname, '../seed/tools/recall.py'), 'utf8'),
    { RECALL_URL: ix2.url, query: 'paris down on the seine' },
  )
  assert.ok(page.includes(paris.hash), 'the instrument renders the address page')
  assert.match(page, /sys_read a hit's address/, 'and points at the tape for content')
  await ix2.close()
}


rmSync(dir, { recursive: true, force: true })
