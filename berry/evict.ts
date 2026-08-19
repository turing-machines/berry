import { existsSync, renameSync, rmSync } from "node:fs"
import { join } from "node:path"
import { FileTape } from "./adapters/file-storage.ts"
import { MemoryTape } from "./adapters/memory-storage.ts"
import { treeDrafts } from "./world/tree.ts"
import type { Floor } from "./world/evict.ts"
import { evict } from "./world/evict.ts"
import { encodeDraft, manifestOf } from "./tape/block.ts"
import type { Hash } from "./tape/hash.ts"
import { readHashText } from "./tape/hash.ts"

/**
 * The eviction road, from the shell (§9, §13): the medium's program on
 * the monitor's policy — never a machine operation.
 *
 *   npx tsx evict.ts <tapeDir> [--disk <dir>] [--after <hash>] [--pin <hash>]... [--dry]
 *
 * Derives the working set — the disk's pins, the window down to
 * `after`, the queue — copies the survivors onto a fresh log (§12.9
 * proves itself before the medium believes it), and the old log stands
 * aside WHOLE as cold storage (tape.cold.<stamp>.log). Deleting cold
 * storage is the death of a key: a human act, never this program's.
 *
 * The disk needs no pinning to survive power-off — every power-on
 * re-mounts it from the filesystem for free; `--disk` re-lands it here
 * so its records stay hot through the compaction. A process image meant
 * to outlive the cold must be pinned explicitly: registers are volatile,
 * and what should persist belongs to the disk or to a `--pin`.
 */

const args = process.argv.slice(2)
const flag = (name: string): string | undefined => {
  const at = args.indexOf(name)
  return at >= 0 ? args[at + 1] : undefined
}
const flags = (name: string): string[] => {
  const out: string[] = []
  for (let at = 0; at < args.length; at++) {
    const held = args[at + 1]
    if (args[at] === name && held !== undefined) out.push(held)
  }
  return out
}
const die = (teaching: string): never => {
  console.error(teaching)
  process.exit(2)
}

const dir = args[0]
if (dir === undefined || dir.startsWith("--")) die("usage: evict.ts <tapeDir> [--disk <dir>] [--after <hash>] [--pin <hash>]... [--dry]")
if (!existsSync(join(dir as string, "tape.log"))) die(`evict: no tape at ${dir} — the medium's program needs a medium`)

const source = new FileTape(dir as string)

// the floor
let system: Hash | undefined
const pins: Hash[] = []
const diskDir = flag("--disk")
if (diskDir !== undefined) {
  // power-on's own act: land the partition (an unchanged disk costs
  // nothing) so its pins stand on the source before the derivation
  const { root, drafts } = treeDrafts(diskDir)
  for (const draft of drafts) source.append(encodeDraft(draft))
  const rootDraft = drafts[drafts.length - 1]
  system = rootDraft === undefined ? undefined : (manifestOf(rootDraft.body)?.["system.md"] as Hash | undefined)
  pins.push(root)
}
for (const spelled of flags("--pin")) {
  const pin = readHashText(spelled)
  if (pin === undefined) die(`evict: --pin ${spelled} is not an address — a pin is spelled sha256:<64 hex>`)
  pins.push(pin as Hash)
}
const afterRaw = flag("--after")
const after = afterRaw === undefined ? undefined : readHashText(afterRaw)
if (afterRaw !== undefined && after === undefined) die(`evict: --after ${afterRaw} is not an address — the floor is spelled sha256:<64 hex>`)

const floor: Floor = {
  ...(system === undefined ? {} : { system }),
  ...(after === undefined ? {} : { after }),
  pins,
}

try {
  if (args.includes("--dry")) {
    const report = evict(source, new MemoryTape(), floor)
    console.log(`dry: the law holds — would keep ${report.kept}, evict ${report.evicted}; nothing touched`)
  } else {
    const stamp = Date.now()
    const staging = join(dir as string, `.compact-${stamp}`)
    const target = new FileTape(staging)
    const report = evict(source, target, floor)
    renameSync(join(dir as string, "tape.log"), join(dir as string, `tape.cold.${stamp}.log`))
    renameSync(join(staging, "tape.log"), join(dir as string, "tape.log"))
    rmSync(staging, { recursive: true, force: true })
    console.log(`compacted: kept ${report.kept}, evicted ${report.evicted}; the old log stands cold at tape.cold.${stamp}.log`)
  }
} catch (error) {
  die(String(error instanceof Error ? error.message : error))
}
