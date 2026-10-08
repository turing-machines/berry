import {spawnSync} from 'node:child_process'
import {existsSync, readdirSync} from 'node:fs'
import {homedir, tmpdir} from 'node:os'
import {dirname, join} from 'node:path'

export type Isolation = Readonly<{command: string; args: readonly string[]}>

// A trial subject may start host processes, and a model that lacks a Tool has
// looked for another way in: it read the evaluating user's environment file and
// the environment of other processes. On Linux the trial worker and everything it
// starts therefore run in their own mount and PID namespaces. The user's home,
// other temporary directories and Windows drives are replaced by empty file
// systems; only the named paths are bound back. The network stays shared, since
// the subject calls its model provider. This hides host files and processes from
// the trial. It is not a boundary between the subject and its own trial machine.
export function isolation(visible: Readonly<{read: readonly string[]; write: readonly string[]}>): Isolation | undefined {
  if (process.platform !== 'linux' || spawnSync('bwrap', ['--version'], {stdio: 'ignore'}).status !== 0) return undefined
  // /mnt/wsl carries the resolver configuration under WSL; drive mounts carry the Windows user's files.
  const drives = existsSync('/mnt') ? readdirSync('/mnt').filter(name => !['wsl', 'wslg'].includes(name)).map(name => join('/mnt', name)) : []
  const runtime = dirname(dirname(process.execPath))
  return {command: 'bwrap', args: ['--die-with-parent', '--ro-bind', '/', '/', '--dev-bind', '/dev', '/dev',
    // Host session and daemon sockets (including Docker) are not subject
    // resources. Dedicated infrastructure scenarios need explicit provision.
    ...[...new Set([homedir(), '/tmp', tmpdir(), '/var/tmp', '/run', ...drives])].flatMap(path => ['--tmpfs', path]),
    ...[runtime, ...visible.read].flatMap(path => ['--ro-bind', path, path]),
    ...visible.write.flatMap(path => ['--bind', path, path]),
    '--unshare-pid', '--proc', '/proc', '--', process.execPath]}
}
