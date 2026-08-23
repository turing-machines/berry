import { createWriteStream, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join, resolve } from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import type { Hash } from "../tape/hash.ts"
import type { Block, Draft } from "../tape/block.ts"
import { idOf } from "../tape/block.ts"
import { bundleOf, openBundle } from "../tape/bundle.ts"
import type { BlobStore } from "../tape/blob-store.ts"
import { concatBytes } from "../tape/blob-store.ts"
import { FileBlobStore } from "../adapters/file-storage.ts"
import { checkout, mappedLeaves, treeDrafts } from "./directory.ts"
import { entriesOf } from "../tape/tree.ts"
import { BUNDLE_TYPE, mediaTypeOfPath } from "../server/wire.ts"
import { die, flagOf } from "../infra/cli.ts"

/**
 * The bundle road, from the shell — the world's converter between files and
 * the closure's byte form, outside the machine:
 *
 *   npx tsx scripts/bundle.ts fold <dir> --out <file>          # directory -> a bundle file (the image a machine starts from)
 *   npx tsx scripts/bundle.ts commit <dir> [--server url] [--send]   # directory -> a running machine's memory, through the import door
 *   npx tsx scripts/bundle.ts read <root> <outDir> [--server url]    # a committed root -> files
 *
 * A closure STREAMS, in and out, always: `fold` streams the directory's
 * closure into a bundle file (its leaves mapped onto the files, never held),
 * `commit` streams the same bundle as the import door's body, `read` streams
 * a root's bundle in — each leaf into a temporary leaf store — and lays the
 * tree back into a directory. The bundle file is the image the machine
 * takes in at power-on (BERRY_IMAGE); `run dev` folds `seed/` this way
 * before it starts the machine.
 */

const args = process.argv.slice(2)
const verb = args[0]
const server = flagOf(args, "--server") ?? "http://127.0.0.1:8787"

/** A directory folded: its root, its drafts, and its leaves mapped onto the files — the bundle streams from these. */
const folded = async (dir: string): Promise<Readonly<{ root: Hash; drafts: readonly Draft[]; leaves: BlobStore }>> => {
  const leaves = mappedLeaves()
  const { root, drafts } = await treeDrafts(resolve(dir), leaves, mediaTypeOfPath)
  return { root, drafts, leaves }
}

if (verb === "fold") {
  const dir = args[1]
  const out = flagOf(args, "--out")
  if (dir === undefined || dir.startsWith("--") || out === undefined) die("usage: bundle.ts fold <dir> --out <file>")
  const { root, drafts, leaves } = await folded(dir as string)
  let size = 0
  await pipeline(
    Readable.from(bundleOf(drafts, leaves)),
    async function* (chunks) {
      for await (const chunk of chunks) {
        size += (chunk as Uint8Array).length
        yield chunk
      }
    },
    createWriteStream(out as string),
  )
  console.log(`folded ${drafts.length} records; root ${root}; bundle ${out} (${size} bytes)`)
} else if (verb === "commit") {
  const dir = args[1]
  if (dir === undefined || dir.startsWith("--")) die("usage: bundle.ts commit <dir> [--server url] [--send]")
  const { root, drafts, leaves } = await folded(dir as string)
  const body = Readable.toWeb(Readable.from(bundleOf(drafts, leaves))) as ReadableStream<Uint8Array>
  const committed = await fetch(`${server}/closure`, { method: "POST", headers: { "content-type": BUNDLE_TYPE }, body, duplex: "half" } as RequestInit)
  if (!committed.ok) die(`commit refused: ${await committed.text()}`)
  console.log(`committed ${drafts.length} records; root ${root}`)
  if (args.includes("--send")) {
    const sent = await fetch(`${server}/send`, {
      method: "POST",
      body: JSON.stringify({ text: `a tree was committed — its root is attached; load it to see its files`, attachments: [{ block: root, name: basename(resolve(dir as string)) }] }),
    })
    if (!sent.ok) die(`send refused: ${await sent.text()}`)
    console.log("sent the root to the machine")
  }
} else if (verb === "read") {
  const root = args[1]
  const out = args[2]
  if (root === undefined || out === undefined || out.startsWith("--")) die("usage: bundle.ts read <root> <outDir> [--server url]")
  const page = await fetch(`${server}/closure?root=${encodeURIComponent(root as string)}`)
  if (!page.ok || page.body === null) die(`read refused: ${await page.text()}`)
  const bundle = await openBundle(page.body as unknown as AsyncIterable<Uint8Array>, 64_000_000)
  const held = mkdtempSync(join(tmpdir(), "berry-read-"))
  try {
    const leaves = new FileBlobStore(held) // each leaf streams into a store of its own; nothing stands whole in memory but one leaf
    for await (const leaf of bundle.leaves()) {
      const pieces: Uint8Array[] = []
      for await (const piece of leaf.bytes) pieces.push(piece)
      if (leaves.write(concatBytes(pieces)) !== leaf.leaf) die(`read: leaf ${leaf.leaf} does not hash to its address`)
    }
    const byId = new Map<string, Block>(bundle.records.map((draft) => [idOf(draft) as string, { id: idOf(draft), ...draft }]))
    const read = (hash: Hash): Block | undefined => byId.get(hash as string)
    const tree = read(root as Hash)
    if (tree === undefined || entriesOf(tree.body) === undefined) die(`read: ${root} is not a tree record — a tree carries a json part { tree: { name: address } }`)
    const written = checkout(read, leaves, root as Hash, resolve(out as string))
    console.log(`read ${written} files from ${root} into ${out}`)
  } finally {
    rmSync(held, { recursive: true, force: true })
  }
} else {
  die("usage: bundle.ts fold <dir> --out <file> | bundle.ts commit <dir> | bundle.ts read <root> <outDir>")
}
