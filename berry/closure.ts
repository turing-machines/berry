import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import type { Hash } from "./tape/hash.ts"
import type { Block } from "./tape/block.ts"
import { idOf, manifestOf } from "./tape/block.ts"
import { decodeBundle, encodeBundle } from "./tape/bundle.ts"
import { checkout } from "./world/disk.ts"
import { treeDrafts } from "./world/tree.ts"
import { die, flagOf } from "./infra/cli.ts"

/**
 * The closure road, from the shell:
 *
 *   npx tsx closure.ts commit <dir> [--server url] [--send]
 *   npx tsx closure.ts read <root> <outDir> [--server url]
 *
 * `commit` composes a directory into a closure (leaves before roots, every
 * cross-reference pre-assigned — an address is a function of content) and
 * commits it through the endpoint as a BUNDLE (tape/bundle.ts, the closure's
 * byte form); the root address is the result. `--send` delivers the
 * root to the processor as an input — the commit itself is quiet. `read`
 * pulls a root's bundle and lays the tree back onto disk — text leaves
 * and the payloads the blob store still held.
 */

const args = process.argv.slice(2)
const verb = args[0]
const server = flagOf(args, "--server") ?? "http://127.0.0.1:8787"

if (verb === "commit") {
  const dir = args[1]
  if (dir === undefined || dir.startsWith("--")) die("usage: closure.ts commit <dir> [--server url] [--send]")
  const { root, drafts } = treeDrafts(dir as string)
  const committed = await fetch(`${server}/closure`, { method: "POST", body: await encodeBundle(drafts) })
  if (!committed.ok) die(`commit refused: ${await committed.text()}`)
  console.log(`committed ${drafts.length} records; root ${root}`)
  if (args.includes("--send")) {
    const sent = await fetch(`${server}/send`, {
      method: "POST",
      body: JSON.stringify({ text: `a tree committed at ${root} — load it to see the manifest` }),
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
  const { records, payloads } = await decodeBundle(new Uint8Array(await page.arrayBuffer()))
  const byId = new Map<string, Block>(records.map((draft) => [idOf(draft) as string, { id: idOf(draft), ...draft }]))
  const read = (hash: Hash): Block | undefined => byId.get(hash as string)
  const tree = read(root as Hash)
  if (tree === undefined || manifestOf(tree.body) === undefined) die(`read: ${root} is not a tree record — a tree carries a json part { tree: { name: address } }`)
  // the tree is checked out as a folder — the one law a named tree is written by at any
  // endpoint (world/disk.ts): leaves and payloads as files, subtrees as folders
  let written = 0
  const blobs = { has: (blob: Hash) => payloads[blob as string] !== undefined, read: (blob: Hash) => payloads[blob as string] as Uint8Array }
  const folder = {
    writeFile: (name: string, bytes: Uint8Array): void => {
      const target = join(out as string, name)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, bytes)
      written += 1
    },
  }
  checkout(read, blobs, folder, "", tree as Block)
  console.log(`read ${written} files from ${root} into ${out}`)
} else {
  die("usage: closure.ts commit <dir> | closure.ts read <root> <outDir>")
}
