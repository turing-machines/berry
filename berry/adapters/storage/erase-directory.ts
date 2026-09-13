import { lstat, readdir, rm } from "node:fs/promises"
import { join, parse, resolve } from "node:path"

/** Erase owned contents, retaining the mount point. Never traverse a root symlink. */
export async function eraseDirectory(directory: string, keep: readonly string[] = []): Promise<void> {
  const root = resolve(directory)
  if (parse(root).root === root) throw new Error("cannot erase a filesystem root")
  let stat
  try { stat = await lstat(root) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return
    throw error
  }
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("erase requires an owned directory, not a symlink")
  for (const name of await readdir(root)) {
    if (!keep.includes(name)) await rm(join(root, name), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  }
}
