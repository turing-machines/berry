import { mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs"
import { hostname, tmpdir } from "node:os"
import { isAbsolute, join } from "node:path"
import { parseJson } from "../../utils/parse-json.cjs"

/** Native profiles outlive pages and machine resets. Chromium owns their contents. */
export class BrowserProfile {
  readonly directory: string
  readonly #temporary: boolean
  readonly #lease: string | undefined
  constructor(root?: string) {
    this.#temporary = root === undefined
    if (root === undefined) { this.directory = mkdtempSync(join(tmpdir(), "berry-browser-")); return }
    if (!isAbsolute(root)) throw new Error("Browser profile root must be absolute")
    mkdirSync(root, { recursive: true, mode: 0o700 })
    for (let slot = 0; slot < 8; slot++) {
      const directory = join(root, String(slot)), lease = join(root, `${slot}.lease`)
      try { mkdirSync(lease) }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
        let owner: { pid: number; host: string }
        try { owner = parseJson(readFileSync(join(lease, "owner"), "utf8")) as typeof owner } catch { continue }
        if (!owner || !Number.isSafeInteger(owner.pid) || owner.pid < 1 || typeof owner.host !== "string") continue
        // A container replacement has another hostname; its old PID namespace
        // cannot own this mounted profile. Live owners retain their lease.
        if (owner.host === hostname()) {
          try { process.kill(owner.pid, 0); continue } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") continue }
        }
        rmSync(lease, { recursive: true, force: true })
        try { mkdirSync(lease) } catch { continue }
      }
      writeFileSync(join(lease, "owner"), JSON.stringify({ pid: process.pid, host: hostname() }), { mode: 0o600 })
      mkdirSync(directory, { recursive: true, mode: 0o700 })
      // Chromium keeps a lock of its own, SingletonLock -> <host>-<pid>, and one that names another host it never takes
      // over: it exits 21, "in use on another computer". A hosted restart replaces the container and kills its Chromium,
      // so the lock went on naming the old container and every open died (hosted 2026-09-19: the lock named the
      // container killed at 20:41Z, and 7 of 7 opens at 22:12Z ended in 138-313 ms). The lease is the ownership law, and
      // by it another hostname cannot own this profile; a lock of this host is left to Chromium, which tells a dead pid
      // from a living one itself.
      let lock = ""
      try { lock = readlinkSync(join(directory, "SingletonLock")) } catch {}
      if (lock && lock.slice(0, lock.lastIndexOf("-")) !== hostname()) for (const name of ["SingletonLock", "SingletonCookie", "SingletonSocket"]) rmSync(join(directory, name), { force: true })
      this.directory = directory
      this.#lease = lease
      return
    }
    throw new Error("Browser profiles are in use")
  }
  close(): void {
    if (this.#temporary) rmSync(this.directory, { recursive: true, force: true })
    if (this.#lease) rmSync(this.#lease, { recursive: true, force: true })
  }
}
