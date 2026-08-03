import { closeSync, openSync, readFileSync, unlinkSync, writeSync } from 'node:fs'

/**
 * One writer per tape. The lock is a pid file beside the tape — the exact
 * discipline of git's index.lock: a second core refuses to start and is
 * pointed at the port instead; a lock left by a dead process is taken over.
 */
export function lockTape(tapeFile: string): void {
  const file = tapeFile + '.lock'
  try {
    acquire(file)
  } catch (e: any) {
    if (e?.code !== 'EEXIST') throw e
    const holder = Number(readFileSync(file, 'utf8').trim())
    if (holder === process.pid) return // ours already — the same core re-wiring
    if (holder && alive(holder))
      throw new Error(
        `tape ${tapeFile} is held by process ${holder} — one core per tape; talk to its port instead`,
      )
    unlinkSync(file) // the holder is dead; the lock is stale
    acquire(file)
  }
  process.on('exit', () => {
    try {
      unlinkSync(file)
    } catch {
      /* already gone */
    }
  })
}

function acquire(file: string): void {
  const fd = openSync(file, 'wx')
  writeSync(fd, String(process.pid))
  closeSync(fd)
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
