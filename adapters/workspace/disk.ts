import {readFileSync, realpathSync, statSync, statfsSync} from 'node:fs'
import {isAbsolute, relative, sep} from 'node:path'

// The filesystem is the counter and enforcement owner for every writer. Never
// approximate a process's disk effects with a directory scan or a JS allowance.
export class WorkspaceDisk {
  readonly bytes: number
  readonly #root: string
  readonly #mount: string
  readonly #identity: string

  constructor(root: string, capacityMB: number) {
    if (!Number.isSafeInteger(capacityMB) || capacityMB < 64 || capacityMB > 1048576) throw new Error('Workspace capacity must be whole MiB from 64 through 1048576')
    if (process.platform !== 'linux') throw new Error('Bounded workspace volumes currently require a Linux host with a mounted ext4 filesystem')
    this.bytes = capacityMB * 1048576
    this.#root = realpathSync(root)
    const mount = this.#mounted()
    this.#mount = mount
    const stat = statSync(this.#root)
    this.#identity = `${stat.dev}:${stat.ino}`
    this.observe()
  }

  observe() {
    const stat = statSync(this.#root), volume = statfsSync(this.#root, {bigint: true})
    if (realpathSync(this.#root) !== this.#root || `${stat.dev}:${stat.ino}` !== this.#identity || this.#mounted() !== this.#mount)
      throw new Error('Bounded workspace mount changed; stop and reconcile its original volume before reopening')
    const capacity = volume.blocks * volume.bsize
    if (volume.type !== 0xef53n || capacity <= 0n || capacity > BigInt(this.bytes) || volume.files <= 0n)
      throw new Error('Workspace is not an ext4 filesystem within its configured aggregate disk capacity; provision a bounded volume before opening the machine')
    return {limitBytes: this.bytes, capacityBytes: Number(capacity), usedBytes: Number((volume.blocks - volume.bfree) * volume.bsize),
      availableBytes: Number(volume.bavail * volume.bsize), inodes: Number(volume.files), availableInodes: Number(volume.ffree)}
  }

  #mounted(): string {
    const within = (root: string, path: string) => {
      const rel = relative(root, path)
      return rel === '' || rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
    }
    const mounts = readFileSync('/proc/self/mountinfo', 'utf8').trim().split('\n').map(line => {
      const fields = line.split(' ')
      if (fields.length < 10 || !fields.includes('-') || !fields[4]) throw new Error('Cannot inspect workspace mounts')
      return {line, path: fields[4].replace(/\\([0-7]{3})/g, (_, code: string) => String.fromCharCode(parseInt(code, 8)))}
    })
    if (mounts.some(mount => mount.path !== this.#root && within(this.#root, mount.path))) throw new Error('Bounded workspace must not contain nested mounts')
    const mount = mounts.filter(mount => within(mount.path, this.#root)).sort((a, b) => b.path.length - a.path.length)[0]
    if (!mount || mount.path === '/') throw new Error('Bounded workspace requires a separate mounted filesystem')
    return mount.line
  }
}
