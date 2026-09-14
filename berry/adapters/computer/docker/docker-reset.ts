import { readdirSync, readFileSync } from "node:fs"
import { eraseDirectory } from "../../storage/erase-directory.ts"

/** Runs only inside the dedicated container, as its unprivileged tenant UID.
 * Preserve the root guardian, its service and our own control ancestors. */
export async function resetContainerResources(): Promise<void> {
  if (process.getuid?.() !== 65534) throw new Error("container reset requires the tenant UID")
  const table = () => readdirSync("/proc").flatMap(name => {
    if (!/^\d+$/.test(name)) return []
    try {
      const status = readFileSync(`/proc/${name}/status`, "utf8")
      return [{ pid: Number(name), parent: Number(/^PPid:\s+(\d+)/m.exec(status)?.[1]), uid: Number(/^Uid:\s+(\d+)/m.exec(status)?.[1]), dead: /^State:\s+[ZX]/m.test(status) }]
    } catch { return [] } // A process can exit between listing and reading.
  })
  const initial = table()
  const kept = new Set([process.pid])
  for (let pid = process.pid; pid > 0;) {
    pid = initial.find(item => item.pid === pid)?.parent ?? 0
    kept.add(pid)
  }
  for (const item of initial) if (initial.some(parent => parent.pid === item.parent && parent.uid === 0)) kept.add(item.pid)
  const deadline = performance.now() + 4000
  for (;;) {
    const live = table().filter(item => item.uid === 65534 && !item.dead && !kept.has(item.pid))
    if (!live.length) break
    if (performance.now() >= deadline) throw new Error("container processes have not stopped")
    for (const item of live) {
      try { process.kill(item.pid, "SIGKILL") } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error }
    }
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  // Native browser identity is retained independently of machine work.
  await eraseDirectory("/workspace", [".berry-browser"])
  await eraseDirectory("/tmp")
}
