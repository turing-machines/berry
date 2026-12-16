import {readFile, readdir} from 'node:fs/promises'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {hasKeys, isObject} from '../../utils/object.ts'
import type {Clock} from '../../runtime/time/clock.ts'
import {terminate} from './termination.ts'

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

// A process can disappear before open (ENOENT) or after open, during read
// (ESRCH). Both observations mean this procfs entry is gone.
async function linuxProcessFields(pid: string | number) {
  try {
    const stat = await readFile(`/proc/${pid}/stat`, 'utf8')
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')
  } catch (error) {
    const {code} = error as NodeJS.ErrnoException
    if (code === 'ENOENT' || code === 'ESRCH') return null
    throw error
  }
}

// When the kernel started the process that now holds a PID: field 22 of
// /proc/<pid>/stat on Linux, ps's start time (to the second) on macOS. A
// reused PID has another start. null: no such process; undefined: this host
// cannot tell.
export async function processStart(pid: number): Promise<string | null | undefined> {
  if (process.platform === 'linux') {
    try {
      const fields = await linuxProcessFields(pid)
      if (!fields) return null
      const start = fields[19]
      return start && /^\d+$/.test(start) ? start : undefined
    } catch {return undefined}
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

// XNU reports EPERM for kill(-pgid, ...) when the remaining members are
// zombies, exiting, or owned by another user. Observe actual membership and
// run state rather than inferring termination from an unchecked EPERM.
async function darwinGroupMembers(pid: number): Promise<readonly {uid: number; state: string}[]> {
  try {
    const {stdout} = await promisify(execFile)('/bin/ps', ['-o', 'uid=,stat=', '-g', String(pid)],
      {timeout: 5000, maxBuffer: 65536, env: {PATH: '/usr/bin:/bin', LC_ALL: 'C'}})
    return stdout.trim().split('\n').filter(Boolean).map(line => {
      const [uid, state] = line.trim().split(/\s+/)
      if (!uid || !/^\d+$/.test(uid) || !state) throw new Error('Unexpected macOS process group status')
      return {uid: Number(uid), state}
    })
  } catch (error) {
    const {code, stdout, stderr} = error as {code?: unknown; stdout?: string; stderr?: string}
    if (code === 1 && !stdout?.trim() && !stderr?.trim()) return []
    throw error
  }
}

// kill(0) includes Linux zombies and reports EPERM on macOS for a zombie-only
// group. Observe group membership and state; never infer termination from a
// sent SIGKILL or an unchecked EPERM.
export async function processGroupRunning(pid: number): Promise<boolean> {
  try {process.kill(-pid, 0)}
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ESRCH') return false
    if (process.platform === 'darwin' && code === 'EPERM') {
      const live = (await darwinGroupMembers(pid)).filter(member => !member.state.startsWith('Z'))
      if (!live.length) return false
      if (live.some(member => member.uid !== process.geteuid?.())) throw error
      return true
    }
    throw error
  }
  if (process.platform !== 'linux') return true
  for (const name of (await readdir('/proc')).filter(name => /^\d+$/.test(name))) {
    const fields = await linuxProcessFields(name)
    if (fields && fields[2] === String(pid) && !['Z', 'X', 'x'].includes(fields[0]!)) return true
  }
  return false
}

function signalGroup(pid: number, signal: NodeJS.Signals | 0) {
  try {process.kill(-pid, signal); return true}
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    // XNU reports EPERM for a group whose remaining members are zombies.
    if (code === 'ESRCH') return false
    if (code === 'EPERM' && process.platform === 'darwin') return true
    throw error
  }
}

// Observe the recorded group without signalling any process.
// POSIX never reuses a PID while a process group with that ID lives, so a
// leader with the recorded start, or no leader at all, names only this group;
// a leader with another start proves the group ended before its PID was reused.
export async function subjectRunning(subject: SubjectIdentity): Promise<boolean> {
  if (subject.start === undefined) throw new Error('The subject has no recorded start time to verify')
  const start = await processStart(subject.pid)
  if (start === undefined) throw new Error('This host cannot verify the original process identity')
  if (start !== null && start !== subject.start) return false
  if (!signalGroup(subject.pid, 0)) return false
  if (start === null) {
    const current = await processStart(subject.pid)
    if (current === undefined) throw new Error('This host cannot verify the original process identity')
    if (current !== null) return false
  }
  return processGroupRunning(subject.pid)
}

export async function terminateSubject(subject: SubjectIdentity, clock: Clock): Promise<'ended' | 'terminated'> {
  if (!await subjectRunning(subject)) return 'ended'
  await terminate(name => name === 0 ? processGroupRunning(subject.pid) : signalGroup(subject.pid, name), Promise.resolve(), clock)
  return 'terminated'
}
