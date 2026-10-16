import {readFile} from 'node:fs/promises'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {hasKeys, isObject} from '../../utils/object.ts'
import type {Clock} from '../../machine/control/clock.ts'

// What a process owner records about the subject it launched. On Linux and
// macOS the subject leads its own process group and can outlive its owner, so
// the record names that group by its leader's PID and kernel start time. On
// Windows libuv puts the subject in the owner's kill-on-close job, so the
// subject ends when its owner does; `job` records that binding.
export type SubjectIdentity = Readonly<{pid: number; start?: string; job?: true}>

export function readSubjectIdentity(value: unknown): SubjectIdentity {
  if (!isObject(value) || !hasKeys(value, ['pid'], ['start', 'job']) || !Number.isSafeInteger(value.pid) || Number(value.pid) < 1
    || value.start !== undefined && (typeof value.start !== 'string' || !value.start || value.start.length > 128)
    || value.job !== undefined && value.job !== true || value.start !== undefined && value.job !== undefined)
    throw new Error('Invalid process subject identity')
  return value as SubjectIdentity
}

// When the kernel started the process that now holds a PID: field 22 of
// /proc/<pid>/stat on Linux, ps's start time (to the second) on macOS. A
// reused PID has another start. null: no such process; undefined: this host
// cannot tell.
export async function processStart(pid: number): Promise<string | null | undefined> {
  if (process.platform === 'linux') {
    try {
      const stat = await readFile(`/proc/${pid}/stat`, 'utf8'), start = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]
      return start && /^\d+$/.test(start) ? start : undefined
    } catch (error) {return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : undefined}
  }
  if (process.platform === 'darwin') {
    try {
      const {stdout} = await promisify(execFile)('/bin/ps', ['-o', 'lstart=', '-p', String(pid)],
        {timeout: 5000, maxBuffer: 4096, env: {PATH: '/usr/bin:/bin', LC_ALL: 'C'}})
      return stdout.trim() || null
    } catch (error) {return (error as {code?: unknown; stdout?: string}).code === 1 && !(error as {stdout?: string}).stdout?.trim() ? null : undefined}
  }
  return undefined
}

// End the recorded process group of an owner that is gone, and confirm it.
// POSIX never reuses a PID while a process group with that ID lives, so a
// leader with the recorded start, or no leader at all, names only this group;
// a leader with another start proves the group ended before its PID was reused.
export async function terminateSubject(subject: SubjectIdentity, clock: Clock): Promise<'ended' | 'terminated'> {
  if (subject.start === undefined) throw new Error('The subject has no recorded start time to verify')
  const start = await processStart(subject.pid)
  if (start === undefined) throw new Error('This host cannot verify the original process identity')
  if (start !== null && start !== subject.start) return 'ended'
  const group = (signal: NodeJS.Signals | 0) => {
    try {process.kill(-subject.pid, signal); return true}
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      // XNU reports EPERM for a group whose remaining members are zombies.
      if (code === 'ESRCH') return false
      if (code === 'EPERM' && process.platform === 'darwin') return true
      throw error
    }
  }
  if (!group(0)) return 'ended'
  if (start === null && await processStart(subject.pid) !== null) return 'ended'
  group('SIGKILL')
  for (let attempt = 0; attempt < 100; attempt++) {
    await clock.wait(50)
    if (!group(0)) return 'terminated'
  }
  throw new Error('The original process group is still running after SIGKILL')
}
