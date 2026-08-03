import { existsSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The operator's hard reset — git reset --hard plus gc --prune, for the
 * tape. Not a systool: the machine never unwrites its own past; this is the
 * outside hand rewinding the world, taken only at quiescence.
 *
 * The tape FILE is the single source of truth. The log is truncated after
 * the chosen block — file order, and every parent precedes its child in
 * the file, so any prefix is a closed DAG — and everything else is
 * DERIVED from what survives: durable names replay from the surviving ref
 * blocks at the next load (they are content, no sidecar to mend), the head
 * table shrinks to the root line at the chosen block — other lines
 * survive as content, findable by their birth refs — and blobs unreachable
 * from surviving data blocks are swept. The caller rebuilds the in-memory world
 * from the files afterwards; a display rebuilds from the port's fresh
 * snapshot. Nothing holds state the file does not.
 *
 * `root` is the reset vector — the fixed line name the machine opens at
 * power-on: wiring configuration, like a CPU's boot address, so the
 * operator states it here rather than the file remembering it.
 */
export function resetTape(
  file: string,
  at: string,
  root = 'berry',
): { kept: number; dropped: number; swept: number } {
  const lines = readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
  const kept: Array<{ hash: string; type: string; payload: any }> = []
  let cut = -1
  for (let i = 1; i < lines.length; i++) {
    const b = JSON.parse(lines[i]!)
    kept.push(b)
    if (b.hash === at) {
      cut = i
      break
    }
  }
  if (cut < 0) throw new Error(`no block ${at} on the tape — nothing to reset to`)
  const dropped = lines.length - 1 - cut

  // The log: a prefix ending at the chosen block, swapped in atomically.
  const tmp = `${file}.${process.pid}.reset`
  writeFileSync(tmp, lines.slice(0, cut + 1).join('\n') + '\n')
  renameSync(tmp, file)

  // The register file: the root line moves to the chosen block and the
  // eyes are dropped — the machine re-derives conservative ones from the
  // surviving log at its next start. Every other head dies with the
  // rewind — those lines survive as content, reachable by the birth refs
  // the surviving log still carries — and the run table empties with
  // them: a rewound world owes no deliveries.
  const rtmp = `${file}.regs.${process.pid}.tmp`
  writeFileSync(rtmp, JSON.stringify({ heads: { [root]: at } }, null, 2) + '\n')
  renameSync(rtmp, `${file}.regs`)

  // The blobs: mark from surviving data blocks, sweep everything else.
  const marked = new Set(
    kept.filter((b) => b.type === 'data').map((b) => String(b.payload?.blob ?? '')),
  )
  let swept = 0
  const dir = `${file}.blobs`
  if (existsSync(dir))
    for (const f of readdirSync(dir))
      if (/^[0-9a-f]{64}$/.test(f) && !marked.has(f)) {
        unlinkSync(join(dir, f))
        swept++
      }

  return { kept: cut, dropped, swept }
}
