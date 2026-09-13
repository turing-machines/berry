import { readdirSync, readFileSync, readlinkSync } from "node:fs"
import type { ProcessStatus } from "../../world/computer.ts"

/** One line of /proc/<pid>/stat: the command between the parentheses and the fields after them, so that field n of
 * the kernel's numbering is fields[n - 4]. */
type ProcStat = Readonly<{ pid: number; command: string; fields: readonly string[] }>

/** The processes alive in a process group as /proc shows them; empty where /proc is not readable. */
/** The processes of a line: those in its process group and those descended from its shell by parent, since a
 * program that starts its own group (apt runs dpkg so) is the line's work all the same (caffe-cifar-10 2026-09-09:
 * "nothing written to files; the youngest process, tail" during a 300 MB install). */
/** Every process /proc shows at this instant, with its parent and group; empty where /proc is not readable. */
const processTable = (): (ProcStat & { ppid: number; pgid: number })[] => {
  const all: (ProcStat & { ppid: number; pgid: number })[] = []
  let names: string[]
  try { names = readdirSync("/proc") } catch { return [] }
  for (const name of names) {
    const pid = Number(name)
    if (!Number.isInteger(pid)) continue
    try {
      const stat = readFileSync(`/proc/${name}/stat`, "utf8")
      const close = stat.lastIndexOf(")")
      const fields = stat.slice(close + 2).split(" ")
      // Unreaped exit records cannot execute or retain the line's resources.
      if (fields[0] === "Z" || fields[0] === "X") continue
      all.push({ pid, command: stat.slice(stat.indexOf("(") + 1, close), fields, ppid: Number(fields[1]), pgid: Number(fields[2]) })
    } catch { /* gone between the listing and the read */ }
  }
  return all
}

/** The processes born while a line ran and alive after it, outside its group and outside every group that stood
 * before the line: a daemon that made its own session (qemu -daemonize, setsid) is the line's work all the same,
 * and the receipt names it (install-windows-3.11 2026-09-10: a daemonized guest invisible to the ledger, polled by
 * hand for 2697 s of sleeps; feal 2026-09-10: nohup children found by scanning /proc). */
const strays = (before: ReadonlyMap<number, number>, group: number, mark: string): readonly string[] => {
  const groups = new Set(before.values())
  const owned = new Set(groupProcesses(group).map(({ pid }) => pid))
  // The line's own mark decides: every process born of the line carries BERRY_REQUEST in its environment, and a
  // process another line or session started at the same time does not (the survey never guesses by time alone).
  const marked = (pid: number): boolean => { try { return readFileSync(`/proc/${pid}/environ`).includes(`BERRY_REQUEST=${mark}\0`) } catch { return false } }
  return processTable().filter(({ pid, pgid }) => !before.has(pid) && pid !== group && !owned.has(pid) && !groups.has(pgid) && marked(pid)).map(({ pid, command }) => `${pid} ${command}`)
}

const groupProcesses = (group: number): ProcStat[] => {
  const all = processTable()
  const mine = new Set<number>([group])
  let grew = true
  while (grew) {
    grew = false
    for (const stat of all) if (!mine.has(stat.pid) && (stat.pgid === group || mine.has(stat.ppid))) { mine.add(stat.pid); grew = true }
  }
  return all.filter((stat) => mine.has(stat.pid)).map(({ pid, command, fields }) => ({ pid, command, fields }))
}

/** The processes still alive in a process group, "pid command" each. */
const survivors = (group: number, except: number): readonly string[] => groupProcesses(group).filter(({ pid }) => pid !== except).map(({ pid, command }) => `${pid} ${command}`)

/** The clock ticks /proc/<pid>/stat counts CPU time in: USER_HZ, 100 on every Linux the kernel's interface is defined for. */
const USER_HZ = 100
/** The status of a process group at this instant: its CPU time summed over the live processes (their own and their
 * reaped children's), and the youngest process by start time, with its state, the kernel function it waits in and
 * its stdin as the kernel names them; absent when nothing of the group is alive or /proc is not readable. */
const statusOf = (group: number): ProcessStatus | undefined => {
  const processes = groupProcesses(group)
  if (processes.length === 0) return undefined
  const ticks = (stat: ProcStat, ...indices: number[]): number => indices.reduce((sum, index) => sum + Number(stat.fields[index]), 0)
  const cpuMs = Math.round(processes.reduce((sum, stat) => sum + ticks(stat, 11, 12, 13, 14), 0) * (1000 / USER_HZ))
  // The bytes the group wrote to storage, as /proc/<pid>/io counts them: a silent process that writes is not idle.
  const writtenBytes = processes.reduce((sum, stat) => {
    try { return sum + Number(/^write_bytes: (\d+)/m.exec(readFileSync(`/proc/${stat.pid}/io`, "utf8"))?.[1] ?? 0) } catch { return sum }
  }, 0)
  // Start times are USER_HZ ticks: a shell and the child it forks share one tick, so ties go by pid.
  const younger = (a: ProcStat, b: ProcStat): boolean => Number(a.fields[19]) > Number(b.fields[19]) || (Number(a.fields[19]) === Number(b.fields[19]) && a.pid > b.pid)
  const youngest = processes.reduce((oldest, stat) => younger(stat, oldest) ? stat : oldest)
  const wchan = ((): string | undefined => { try { return readFileSync(`/proc/${youngest.pid}/wchan`, "utf8").trim() } catch { return undefined } })()
  // What its stdin is, in words: an inode number was read as a pid and killed (circuit-fibsqrt 2026-09-09).
  const stdin = ((): string | undefined => {
    let link: string
    try { link = readlinkSync(`/proc/${youngest.pid}/fd/0`) } catch { return undefined }
    return link.startsWith("socket:") ? "a socket" : link.startsWith("pipe:") ? "a pipe" : /^\/dev\/(pts\/|tty)/.test(link) ? "a terminal" : link
  })()
  return { cpuMs, writtenBytes, youngest: { command: youngest.command, state: youngest.fields[0] ?? "?", ...(wchan === undefined || wchan === "" || wchan === "0" ? {} : { wchan }), ...(stdin === undefined ? {} : { stdin }) } }
}

/** Linux observations are optional facts; no other OS pretends to have /proc. */
export class LinuxProcesses {
  owned(computer: string, marks: ReadonlySet<string>): readonly number[] {
    return processTable().filter(({ pid }) => {
      try {
        const environment = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0")
        const mark = environment.find(value => value.startsWith("BERRY_REQUEST="))?.slice(14)
        return environment.includes(`BERRY_COMPUTER=${computer}`) && mark !== undefined && marks.has(mark)
      } catch { return false }
    }).map(item => item.pid)
  }
  snapshot(): ReadonlyMap<number, number> { return new Map(processTable().map(({ pid, pgid }) => [pid, pgid])) }
  survivors(group: number, except: number): readonly string[] { return survivors(group, except) }
  left(before: ReadonlyMap<number, number>, group: number, mark: string): readonly string[] { return [...survivors(group, group), ...strays(before, group, mark)] }
  status(group: number): ProcessStatus | undefined { return statusOf(group) }
}
