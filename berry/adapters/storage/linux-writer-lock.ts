import { open, mkdir, lstat } from "node:fs/promises"
import { constants } from "node:fs"
import { spawn } from "node:child_process"
import { join } from "node:path"
import { WRITER_LOCK_FILE, type WriterLock, type WriterLocks } from "./writer-lock.ts"

/** Linux open-file-description lock. The short-lived util-linux helper locks
 * inherited fd 3; the Node owner retains the same description after helper exit. */
export class LinuxWriterLocks implements WriterLocks {
  async acquire(directory: string, signal?: AbortSignal): Promise<WriterLock> {
    if (process.platform !== "linux") throw new Error("Linux writer locks require Linux")
    signal?.throwIfAborted()
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const path = join(directory, WRITER_LOCK_FILE)
    const file = await open(path, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600)
    try {
      signal?.throwIfAborted()
      await new Promise<void>((resolve, reject) => {
        const child = spawn("/usr/bin/flock", ["--exclusive", "--nonblock", "--conflict-exit-code", "75", "3"], {
          stdio: ["ignore", "ignore", "ignore", file.fd], env: { PATH: "/usr/bin:/bin" },
        })
        let expired = false
        let failure: Error | undefined
        const timer = setTimeout(() => { expired = true; child.kill("SIGKILL") }, 5000)
        const abort = (): void => { child.kill("SIGKILL") }
        signal?.addEventListener("abort", abort, { once: true })
        child.once("error", error => { failure = error })
        child.once("close", code => {
          clearTimeout(timer)
          signal?.removeEventListener("abort", abort)
          if (signal?.aborted) reject(signal.reason)
          else if (expired) reject(new Error("writer lock acquisition timed out"))
          else if (failure) reject(failure)
          else if (code === 75) reject(new Error("machine writer is already held"))
          else if (code !== 0) reject(new Error("writer lock acquisition failed"))
          else resolve()
        })
      })
      const [held, named] = await Promise.all([file.stat(), lstat(path)])
      if (!held.isFile() || !named.isFile() || held.ino !== named.ino || held.dev !== named.dev) throw new Error("writer lock inode changed during acquisition")
      signal?.throwIfAborted()
      let closed: Promise<void> | undefined
      return { close: () => closed ??= file.close() }
    } catch (error) { await file.close(); throw error }
  }
}
