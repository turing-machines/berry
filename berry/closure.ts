import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import type { Hash } from "./tape/hash.ts"
import type { Block } from "./tape/block.ts"
import { treeDrafts, readTree } from "./world/tree.ts"

/**
 * The closure road, from the shell:
 *
 *   npx tsx closure.ts land <dir> [--server url] [--send head]
 *   npx tsx closure.ts read <root> <outDir> [--server url]
 *
 * `land` composes a directory into a closure (leaves before roots, every
 * cross-reference pre-minted — an address is a function of content) and
 * lands it through the door; the root address is the result. `--send`
 * delivers the root to a head as an input — landing itself is quiet.
 * `read` pulls the reach of a root and lays the tree back onto disk.
 */

const args = process.argv.slice(2)
const verb = args[0]
const flag = (name: string): string | undefined => {
  const at = args.indexOf(name)
  return at >= 0 ? args[at + 1] : undefined
}
const server = flag("--server") ?? "http://127.0.0.1:8787"

const die = (teaching: string): never => {
  console.error(teaching)
  process.exit(2)
}

if (verb === "land") {
  const dir = args[1]
  if (dir === undefined || dir.startsWith("--")) die('usage: closure.ts land <dir> [--server url] [--send head]')
  const { root, drafts } = treeDrafts(dir as string)
  const landed = await fetch(`${server}/closure`, { method: "POST", body: JSON.stringify({ records: drafts }) })
  if (!landed.ok) die(`land refused: ${await landed.text()}`)
  console.log(`landed ${drafts.length} records; root ${root}`)
  const to = flag("--send")
  if (to !== undefined) {
    const sent = await fetch(`${server}/send`, {
      method: "POST",
      body: JSON.stringify({ head: to, text: `a tree landed at ${root} — load it to see the manifest` }),
    })
    if (!sent.ok) die(`send refused: ${await sent.text()}`)
    console.log(`sent the root to ${to}`)
  }
} else if (verb === "read") {
  const root = args[1]
  const out = args[2]
  if (root === undefined || out === undefined || out.startsWith("--")) die("usage: closure.ts read <root> <outDir> [--server url]")
  const page = await fetch(`${server}/closure?root=${encodeURIComponent(root)}`)
  if (!page.ok) die(`read refused: ${await page.text()}`)
  const { records } = (await page.json()) as { records: Block[] }
  const byId = new Map(records.map((block) => [block.id as string, block]))
  const files = readTree((hash) => byId.get(hash as string), root as Hash)
  for (const [path, text] of Object.entries(files)) {
    const target = join(out, path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, text, "utf8")
  }
  console.log(`read ${Object.keys(files).length} files from ${root} into ${out}`)
} else {
  die("usage: closure.ts land <dir> | closure.ts read <root> <outDir>")
}
