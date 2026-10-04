import {readFile} from 'node:fs/promises'

export type ProcessIdentity = Readonly<{pid: number; boot: string; start: string}>
// PID alone is not ownership: Linux can reuse it after a supervisor exits.
export async function identity(pid = process.pid): Promise<ProcessIdentity> {
  const [boot, stat] = await Promise.all([readFile('/proc/sys/kernel/random/boot_id', 'utf8'), readFile(`/proc/${pid}/stat`, 'utf8')])
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
  if (!fields[19] || fields[0] === 'Z') throw new Error('Supervisor is not running')
  return {pid, boot: boot.trim(), start: fields[19]}
}
export async function alive(owner: ProcessIdentity) {
  try {const actual = await identity(owner.pid); return actual.boot === owner.boot && actual.start === owner.start} catch {return false}
}
