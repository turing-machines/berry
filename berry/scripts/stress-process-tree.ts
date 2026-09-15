import { readFile, readdir } from "node:fs/promises"

/** Linux measurement only. Missing/vanished owners are explicit, never zero RAM. */
export async function processTree(root: number) {
  const visited = new Set<number>(), rows: { pid: number; pssKiB: number | null; descriptors: number | null }[] = []
  let incomplete = false
  const visit = async (pid: number): Promise<void> => {
    if (visited.has(pid)) return
    visited.add(pid)
    let pssKiB: number | null = null, descriptors: number | null = null
    try { pssKiB = Number(/^Pss:\s+(\d+)/m.exec(await readFile(`/proc/${pid}/smaps_rollup`, "utf8"))![1]) } catch { /* Absent evidence stays absent. */ }
    try { descriptors = (await readdir(`/proc/${pid}/fd`)).length } catch { /* A child can exit during observation. */ }
    rows.push({ pid, pssKiB, descriptors })
    try {
      for (const tid of await readdir(`/proc/${pid}/task`)) {
        const children = (await readFile(`/proc/${pid}/task/${tid}/children`, "utf8")).trim()
        for (const child of children.split(/\s+/).filter(Boolean)) await visit(Number(child))
      }
    } catch { incomplete = true }
  }
  await visit(root)
  return { rows, pssKiB: rows.reduce((sum, row) => sum + (row.pssKiB ?? 0), 0), partial: incomplete || rows.some(row => row.pssKiB === null || row.descriptors === null) }
}
