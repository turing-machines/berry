import { existsSync, renameSync, rmSync } from "node:fs"
import { join } from "node:path"
import { FileTape } from "./adapters/file-storage.ts"
import { MemoryTape } from "./adapters/memory-storage.ts"
import { partitionOf } from "./world/disk.ts"
import type { Watermark } from "./monitor/evict.ts"
import { evict } from "./monitor/evict.ts"
import { encodeDraft } from "./tape/block.ts"
import type { Hash } from "./tape/hash.ts"
import { parseAddress } from "./tape/hash.ts"
import { messageOf } from "./processor/instructions.ts"
import { die, flagOf, flagsOf } from "./infra/cli.ts"

/**
 * The eviction road, from the shell (§9, §13): the medium's program on
 * the monitor's policy — never a processor operation.
 *
 *   npx tsx evict.ts <tapeDir> [--disk <dir>] [--after <hash>] [--pin <hash>]... [--dry]
 *
 * Derives the working set — the disk's pins, the window down to
 * `after`, the queue — copies the survivors onto a fresh log (§12.9
 * proves itself before the medium believes it), and the old log stands
 * aside WHOLE as cold storage (tape.cold.<timestamp>.log). Deleting cold
 * storage is the death of a key: a human act, never this program's.
 *
 * The disk needs no pinning to survive power-off — every power-on
 * re-mounts it from the filesystem for free; `--disk` re-commits it here
 * so its records stay hot through the compaction. A process image meant
 * to outlive the cold must be pinned explicitly: registers are volatile,
 * and what should persist belongs to the disk or to a `--pin`.
 */

const args = process.argv.slice(2)

const dir = args[0]
if (dir === undefined || dir.startsWith("--")) die("usage: evict.ts <tapeDir> [--disk <dir>] [--after <hash>] [--pin <hash>]... [--dry]")
if (!existsSync(join(dir as string, "tape.log"))) die(`evict: no tape at ${dir} — the medium's program needs a medium`)

const source = new FileTape(dir as string)

// the watermark
let system: Hash | undefined
const pins: Hash[] = []
const diskDir = flagOf(args, "--disk")
if (diskDir !== undefined) {
  // power-on's own act: commit the partition (an unchanged disk costs
  // nothing) so its control registers stand on the source before the derivation
  const partition = partitionOf(diskDir)
  for (const draft of partition.drafts) source.append(encodeDraft(draft))
  system = partition.system
  pins.push(partition.root)
}
for (const written of flagsOf(args, "--pin")) {
  const pin = parseAddress(written)
  if (pin === undefined) die(`evict: --pin ${written} is not an address — a pin is written sha256:<64 hex>`)
  pins.push(pin as Hash)
}
const afterRaw = flagOf(args, "--after")
const after = afterRaw === undefined ? undefined : parseAddress(afterRaw)
if (afterRaw !== undefined && after === undefined) die(`evict: --after ${afterRaw} is not an address — the watermark is written sha256:<64 hex>`)

const watermark: Watermark = {
  ...(system === undefined ? {} : { system }),
  ...(after === undefined ? {} : { after }),
  pins,
}

try {
  if (args.includes("--dry")) {
    const report = evict(source, new MemoryTape(), watermark)
    console.log(`dry: the law holds — would keep ${report.kept}, evict ${report.evicted}; nothing touched`)
  } else {
    const timestamp = Date.now()
    const staging = join(dir as string, `.compact-${timestamp}`)
    const target = new FileTape(staging)
    const report = evict(source, target, watermark)
    renameSync(join(dir as string, "tape.log"), join(dir as string, `tape.cold.${timestamp}.log`))
    renameSync(join(staging, "tape.log"), join(dir as string, "tape.log"))
    rmSync(staging, { recursive: true, force: true })
    console.log(`compacted: kept ${report.kept}, evicted ${report.evicted}; the old log stands cold at tape.cold.${timestamp}.log`)
  }
} catch (error) {
  die(messageOf(error))
}
