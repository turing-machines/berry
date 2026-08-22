import { basename, resolve } from "node:path"
import type { Hash } from "./tape/hash.ts"
import type { Block } from "./tape/block.ts"
import { idOf } from "./tape/block.ts"
import { decodeBundle, encodeBundle } from "./tape/bundle.ts"
import { MemoryBlobStore } from "./adapters/memory-storage.ts"
import { checkout, diskLeaves, treeDrafts } from "./world/disk.ts"
import { manifestOf } from "./world/tree.ts"
import { BUNDLE_TYPE, mediaTypeOfPath } from "./server/wire.ts"
import { die, flagOf } from "./infra/cli.ts"

/**
 * The closure road, from the shell:
 *
 *   npx tsx closure.ts commit <dir> [--server url] [--send]
 *   npx tsx closure.ts read <root> <outDir> [--server url]
 *
 * `commit` folds a directory into a closure (world/disk.ts — leaves before
 * roots, every cross-reference pre-assigned: an address is a function of
 * content) and carries it through the import door as a BUNDLE (tape/bundle.ts,
 * the closure's one byte form; the payloads ride in it, read off the
 * directory's own files); the root address is the answer. `--send` delivers
 * the root to the machine as an input that ATTACHES it — the root becomes a
 * visible handle in the model's window; the commit itself is quiet. `read`
 * pulls a root's bundle and lays the tree back onto the disk (checkout).
 */

const args = process.argv.slice(2)
const verb = args[0]
const server = flagOf(args, "--server") ?? "http://127.0.0.1:8787"

if (verb === "commit") {
  const dir = args[1]
  if (dir === undefined || dir.startsWith("--")) die("usage: closure.ts commit <dir> [--server url] [--send]")
  const leaves = diskLeaves(new MemoryBlobStore())
  const { root, drafts } = await treeDrafts(resolve(dir as string), leaves, mediaTypeOfPath)
  const committed = await fetch(`${server}/closure`, { method: "POST", headers: { "content-type": BUNDLE_TYPE }, body: await encodeBundle(drafts, leaves) })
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
  if (root === undefined || out === undefined || out.startsWith("--")) die("usage: closure.ts read <root> <outDir> [--server url]")
  const page = await fetch(`${server}/closure?root=${encodeURIComponent(root as string)}`)
  if (!page.ok) die(`read refused: ${await page.text()}`)
  const { records, leaves } = await decodeBundle(new Uint8Array(await page.arrayBuffer()))
  const byId = new Map<string, Block>(records.map((draft) => [idOf(draft) as string, { id: idOf(draft), ...draft }]))
  const read = (hash: Hash): Block | undefined => byId.get(hash as string)
  const tree = read(root as Hash)
  if (tree === undefined || manifestOf(tree.body) === undefined) die(`read: ${root} is not a tree record — a tree carries a json part { tree: { name: address } }`)
  const held = { has: (leaf: Hash) => leaves[leaf as string] !== undefined, read: (leaf: Hash) => leaves[leaf as string] as Uint8Array }
  const written = checkout(read, held, root as Hash, resolve(out as string))
  console.log(`read ${written} files from ${root} into ${out}`)
} else {
  die("usage: closure.ts commit <dir> | closure.ts read <root> <outDir>")
}
