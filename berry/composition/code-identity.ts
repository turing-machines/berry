import { createHash } from "node:crypto"
import { readdirSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"

/** Which code a process runs, for the first line of its log: the commit of the checkout it stands in, where one does,
 * and a digest of the code's own files as they stood when the process read them, so a log says whether it was written
 * by the source, by a build of it, or by a build older than the source (2026-09-20: a hosted machine runs `dist`, and
 * nothing in its log said which build had produced the behaviour the owner asked about). Read once a process: what it
 * loaded does not change under it. Nothing here fails a start; what cannot be read is left out. */
export type CodeIdentity = Readonly<{ commit?: string; digest?: string; files?: number; root: string }>

/** The machine's own code under its root, in source and in a build alike; dependencies and clients are not it. */
const CODE = ["adapters", "catalog", "compiler", "composition", "indexer", "llmjson", "memory", "processor", "seed", "server", "utils", "world"] as const
const held = new Map<string, CodeIdentity>()

const commitOf = (root: string): string | undefined => {
  for (let at = root, steps = 0; steps < 4; at = dirname(at), steps++) {
    try {
      const git = join(at, ".git"), head = readFileSync(join(git, "HEAD"), "utf8").trim()
      if (!head.startsWith("ref: ")) return /^[0-9a-f]{40,64}$/.test(head) ? head : undefined
      const ref = head.slice(5)
      try { return readFileSync(join(git, ref), "utf8").trim() } catch { /* a packed ref */ }
      return readFileSync(join(git, "packed-refs"), "utf8").split("\n").find(line => line.endsWith(` ${ref}`))?.slice(0, 40)
    } catch { /* no checkout here */ }
    if (dirname(at) === at) break
  }
  return undefined
}

export const codeIdentity = (root: string, environment: Readonly<Record<string, string | undefined>> = {}): CodeIdentity => {
  const known = held.get(root)
  if (known !== undefined) return known
  const hash = createHash("sha256")
  let files = 0
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue
      const path = join(directory, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.isFile()) { hash.update(path.slice(root.length)); hash.update(readFileSync(path)); files++ }
    }
  }
  for (const name of CODE) try { walk(join(root, name)) } catch { /* a build without this directory */ }
  const digest = files === 0 ? undefined : hash.digest("hex")
  const commit = environment["BERRY_COMMIT"] ?? commitOf(root)
  const identity = { ...(commit === undefined ? {} : { commit }), ...(digest === undefined ? {} : { digest, files }), root }
  held.set(root, identity)
  return identity
}
