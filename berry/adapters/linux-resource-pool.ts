import { readFileSync, realpathSync } from "node:fs"
import { isAbsolute, join, relative } from "node:path"

export type ResourcePoolObservation = Readonly<{ memoryBytes: number; memoryLimitBytes: number; cpuMillis: number }>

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
    const memoryBytes = number(read("memory.current"))
    const memoryLimitBytes = number(read("memory.max"))
    const cpu = read("cpu.max").split(/\s+/)
    if (cpu.length !== 2) throw new Error("invalid resource pool CPU limit")
    const quota = number(cpu[0]!), period = number(cpu[1]!)
    if (!period || !quota || !memoryLimitBytes) throw new Error("resource pool limits must be positive")
    return { memoryBytes, memoryLimitBytes, cpuMillis: quota * 1000 / period }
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
