import { readFileSync, realpathSync } from "node:fs"
import { isAbsolute, join, relative } from "node:path"

/** Kernel pressure-stall shares (percent of the last ten seconds) and cumulative
 * CPU quota throttling. Both are present only when the kernel exposes them. */
export type ResourcePoolPressure = Readonly<{ cpuSomeAvg10: number; memorySomeAvg10: number; memoryFullAvg10: number; ioSomeAvg10: number }>
export type ResourcePoolThrottling = Readonly<{ periods: number; throttledPeriods: number; throttledUsec: number }>
export type ResourcePoolObservation = Readonly<{ memoryBytes: number; memoryLimitBytes: number; cpuMillis: number; pressure?: ResourcePoolPressure; throttling?: ResourcePoolThrottling }>

/** A host-provisioned cgroup bounds a collection of processes and containers. */
export class LinuxResourcePool {
  readonly #path: string
  constructor(path: string) {
    if (!isAbsolute(path) || realpathSync(path) !== path) throw new Error("resource pool requires an existing canonical cgroup")
    this.#path = path
  }

  observe(): ResourcePoolObservation {
    const number = (text: string): number => {
      if (!/^\d+$/.test(text)) throw new Error("resource pool requires finite kernel limits")
      const value = Number(text)
      if (!Number.isSafeInteger(value) || value < 0) throw new Error("invalid resource pool observation")
      return value
    }
    const read = (file: string) => readFileSync(join(this.#path, file), "utf8").trim()
    const optional = (file: string): string | undefined => {
      try { return read(file) }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error }
    }
    const memoryBytes = number(read("memory.current"))
    const memoryLimitBytes = number(read("memory.max"))
    const cpu = read("cpu.max").split(/\s+/)
    if (cpu.length !== 2) throw new Error("invalid resource pool CPU limit")
    const quota = number(cpu[0]!), period = number(cpu[1]!)
    if (!period || !quota || !memoryLimitBytes) throw new Error("resource pool limits must be positive")
    const result: { -readonly [K in keyof ResourcePoolObservation]: ResourcePoolObservation[K] } = { memoryBytes, memoryLimitBytes, cpuMillis: quota * 1000 / period }
    const cpuPressure = optional("cpu.pressure"), memoryPressure = optional("memory.pressure"), ioPressure = optional("io.pressure")
    if (cpuPressure !== undefined && memoryPressure !== undefined && ioPressure !== undefined) {
      result.pressure = { cpuSomeAvg10: stall(cpuPressure, "some"), memorySomeAvg10: stall(memoryPressure, "some"), memoryFullAvg10: stall(memoryPressure, "full"), ioSomeAvg10: stall(ioPressure, "some") }
    }
    const stat = optional("cpu.stat")
    if (stat !== undefined) {
      const fields = new Map(stat.split("\n").map(line => line.trim().split(/\s+/)).filter(parts => parts.length === 2).map(parts => [parts[0]!, parts[1]!]))
      const field = (name: string): number => { const value = fields.get(name); if (value === undefined) throw new Error(`resource pool cpu.stat lacks ${name}`); return number(value) }
      result.throttling = { periods: field("nr_periods"), throttledPeriods: field("nr_throttled"), throttledUsec: field("throttled_usec") }
    }
    return result
  }

  /** Runtime children inherit membership; checking only containers misses their host-side memory. */
  contains(pid: number): boolean {
    if (!Number.isSafeInteger(pid) || pid < 1) throw new Error("invalid resource pool process")
    const path = readFileSync(`/proc/${pid}/cgroup`, "utf8").split("\n").find(line => line.startsWith("0::"))?.slice(3)
    if (!path) return false
    const member = relative(this.#path, join("/sys/fs/cgroup", path))
    return member === "" || (!member.startsWith("..") && !isAbsolute(member))
  }
}

// PSI lines: "some avg10=0.00 avg60=0.00 avg300=0.00 total=0". A share is a
// percentage of wall time in which at least one (some) or every (full) task stalled.
const stall = (text: string, kind: "some" | "full"): number => {
  const line = text.split("\n").find(line => line.startsWith(`${kind} `))
  const match = line && /(?:^|\s)avg10=(\d+(?:\.\d+)?)(?:\s|$)/.exec(line)
  if (!match) throw new Error(`invalid resource pool ${kind} pressure`)
  const value = Number(match[1])
  if (!Number.isFinite(value) || value < 0 || value > 100) throw new Error(`invalid resource pool ${kind} pressure`)
  return value
}
