import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import type { Hash } from "./tape/hash.ts"
import type { Block } from "./tape/block.ts"
import { idOf, manifestOf } from "./tape/block.ts"
import { decodeBundle, encodeBundle } from "./tape/bundle.ts"
import { treeDrafts, readTree } from "./world/tree.ts"
import { die, flagOf } from "./infra/cli.ts"

/**
 * The closure road, from the shell:
 *
 *   npx tsx closure.ts land <dir> [--server url] [--send]
 *   npx tsx closure.ts read <root> <outDir> [--server url]
 *
 * `land` composes a directory into a closure (leaves before roots, every
 * cross-reference pre-minted — an address is a function of content) and
 * lands it through the door as a BUNDLE (tape/bundle.ts, the closure's
 * byte form); the root address is the result. `--send` delivers the
 * root to the processor as an input — landing itself is quiet. `read`
 * pulls a root's bundle and lays the tree back onto disk — text leaves
 * and the payloads the plane still held.
 */

const args = process.argv.slice(2)
const verb = args[0]
const server = flagOf(args, "--server") ?? "http://127.0.0.1:8787"

if (verb === "land") {
  const dir = args[1]
  if (dir === undefined || dir.startsWith("--")) die("usage: closure.ts land <dir> [--server url] [--send]")
  const { root, drafts } = treeDrafts(dir as string)
  const landed = await fetch(`${server}/closure`, { method: "POST", body: await encodeBundle(drafts) })
  if (!landed.ok) die(`land refused: ${await landed.text()}`)
  console.log(`landed ${drafts.length} records; root ${root}`)
  if (args.includes("--send")) {
    const sent = await fetch(`${server}/send`, {
      method: "POST",
      body: JSON.stringify({ text: `a tree landed at ${root} — load it to see the manifest` }),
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
  const files = readTree(read, root as Hash)
  for (const [path, text] of Object.entries(files)) {
    const target = join(out as string, path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, text, "utf8")
  }
  // a payload in the tree is a file too — written where its descriptor stands
  let written = 0
  const walk = (at: Hash, prefix: string): void => {
    for (const [name, address] of Object.entries(manifestOf(read(at)?.body ?? { kind: "data", content: [] }) ?? {})) {
      const child = read(address as Hash)
      const path = prefix === "" ? name : `${prefix}/${name}`
      if (child === undefined) continue
      if (manifestOf(child.body) !== undefined) walk(address as Hash, path)
      else if (child.body.kind === "bytes" && payloads[child.body.blob as string] !== undefined) {
        const target = join(out as string, path)
        mkdirSync(dirname(target), { recursive: true })
        writeFileSync(target, payloads[child.body.blob as string] as Uint8Array)
        written += 1
      }
    }
  }
  walk(root as Hash, "")
  console.log(`read ${Object.keys(files).length} text files and ${written} payloads from ${root} into ${out}`)
} else {
  die("usage: closure.ts land <dir> | closure.ts read <root> <outDir>")
}
