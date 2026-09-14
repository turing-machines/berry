import { execFile } from "node:child_process"
import { isAbsolute, join } from "node:path"
import { fileURLToPath } from "node:url"
import { lstatSync, realpathSync, statfsSync, statSync } from "node:fs"
import { parseJson } from "../../utils/parse-json.cjs"

export type DiskVolume = Readonly<{ id: string; bytes: number; device: string; mount: string; state: string; workspace: string; guestInodes: number }>

/** Optional Linux host infrastructure. Its operator supplies privilege; guests never receive this runner. */
export class LinuxDiskPool {
  readonly root: string
  readonly #command: readonly string[]
  readonly #owner: number
  readonly #guest: number
  constructor(root: string, command: readonly string[], owner: number, guest: number) {
    if (!isAbsolute(root) || !command.length || !isAbsolute(command[0]!) || command.some(part => !part || part.includes("\0"))) throw new Error("disk provisioning requires explicit absolute host paths")
    if (![owner, guest].every(uid => Number.isSafeInteger(uid) && uid > 0 && uid < 2 ** 31) || owner === guest) throw new Error("disk users must be distinct and unprivileged")
    this.root = root; this.#command = Object.freeze([...command]); this.#owner = owner; this.#guest = guest
  }

  async prepare(id: string, bytes: number): Promise<DiskVolume> {
    const volume = await this.#run("prepare", id, bytes) as DiskVolume
    if (volume.id !== id || volume.bytes !== bytes || volume.mount !== join(this.root, id, "mount") || volume.state !== join(volume.mount, "state") ||
      volume.workspace !== join(volume.mount, "workspace") || !/^\/dev\/loop[0-9]+$/.test(volume.device) || !Number.isSafeInteger(volume.guestInodes)) throw new Error("invalid disk provisioning receipt")
    LinuxDiskPool.check(volume)
    return Object.freeze(volume)
  }

  /** Unmount only after execution and all Docker mounts have been stopped. Never deletes data. */
  async detach(id: string): Promise<void> { await this.#run("detach", id) }

  /** Explicit irreversible retirement. The helper refuses live mounts/writers
   * and retains an identity tombstone so retries cannot recreate the old disk. */
  async destroy(id: string): Promise<void> { await this.#run("destroy", id) }

  static check(volume: DiskVolume): void {
    const stat = statfsSync(volume.mount, { bigint: true })
    const device = statSync(volume.device)
    if (!device.isBlockDevice() || stat.type !== 0xef53n || stat.blocks * stat.bsize > BigInt(volume.bytes) ||
      statSync(volume.mount).dev !== device.rdev) throw new Error("disk is not the assigned bounded filesystem")
    for (const path of [volume.mount, volume.state, volume.workspace]) {
      if (realpathSync(path) !== path || !lstatSync(path).isDirectory() || statSync(path).dev !== device.rdev) throw new Error("disk directory escaped its assigned filesystem")
    }
  }

  #run(action: "prepare" | "detach" | "destroy", id: string, bytes?: number): Promise<unknown> {
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id) || (action === "prepare" && (bytes === undefined || !Number.isSafeInteger(bytes) || bytes < 64 * 1048576 || bytes > 1024 ** 4 || bytes % 1048576))) throw new Error("invalid disk identity or capacity")
    return new Promise((resolve, reject) => {
      const child = execFile(this.#command[0]!, [...this.#command.slice(1), fileURLToPath(new URL("./linux-disk.py", import.meta.url))], {
        env: { PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" }, timeout: 120_000, killSignal: "SIGKILL", maxBuffer: 65536,
      }, (error, stdout) => {
        try {
          const value = parseJson(stdout) as { error?: unknown }
          if (error || value.error) reject(new Error(typeof value.error === "string" ? value.error : "disk provisioning failed"))
          else resolve(value)
        } catch { reject(new Error("disk provisioning did not return a receipt")) }
      })
      child.stdin?.on("error", () => {})
      child.stdin?.end(JSON.stringify({ action, root: this.root, id, bytes, owner: this.#owner, guest: this.#guest }))
    })
  }
}
