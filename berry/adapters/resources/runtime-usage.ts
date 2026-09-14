import { monitorEventLoopDelay, performance, PerformanceObserver } from "node:perf_hooks"

export type RuntimeObservation = Readonly<{
  pid: number
  intervalMs: number
  cpuMs: number
  rssBytes: number
  heapUsedBytes: number
  heapTotalBytes: number
  externalBytes: number
  arrayBufferBytes: number
  eventLoopUtilization: number
  eventLoopSamples: number
  eventLoopP95Ms: number
  eventLoopP99Ms: number
  eventLoopMaxMs: number
  gcCount: number
  gcMs: number
  gcMaxMs: number
}>

/** One physical executor owns one sampler, regardless of its number of machines.
 * Observations are interval measurements, never tenant charges or resource reservations.
 * ArrayBuffers are included in external memory; neither is added to RSS. */
export class RuntimeUsage {
  readonly #delay = monitorEventLoopDelay({ resolution: 20 })
  readonly #gc: PerformanceObserver
  #cpu = process.cpuUsage()
  #loop = performance.eventLoopUtilization()
  #since = performance.now()
  #gcCount = 0
  #gcMs = 0
  #gcMaxMs = 0
  #closed = false

  constructor() {
    this.#gc = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        this.#gcCount++
        this.#gcMs += entry.duration
        this.#gcMaxMs = Math.max(this.#gcMaxMs, entry.duration)
      }
    })
    this.#gc.observe({ entryTypes: ["gc"] })
    this.#delay.enable()
  }

  sample(): RuntimeObservation {
    if (this.#closed) throw new Error("runtime sampler is closed")
    const now = performance.now()
    const cpu = process.cpuUsage()
    const loop = performance.eventLoopUtilization()
    const memory = process.memoryUsage()
    const samples = this.#delay.count
    const result = {
      pid: process.pid, intervalMs: now - this.#since,
      cpuMs: (cpu.user + cpu.system - this.#cpu.user - this.#cpu.system) / 1000,
      rssBytes: memory.rss, heapUsedBytes: memory.heapUsed, heapTotalBytes: memory.heapTotal,
      externalBytes: memory.external, arrayBufferBytes: memory.arrayBuffers,
      eventLoopUtilization: performance.eventLoopUtilization(loop, this.#loop).utilization,
      eventLoopSamples: samples,
      eventLoopP95Ms: samples ? this.#delay.percentile(95) / 1e6 : 0,
      eventLoopP99Ms: samples ? this.#delay.percentile(99) / 1e6 : 0,
      eventLoopMaxMs: samples ? this.#delay.max / 1e6 : 0,
      gcCount: this.#gcCount, gcMs: this.#gcMs, gcMaxMs: this.#gcMaxMs,
    }
    this.#since = now; this.#cpu = cpu; this.#loop = loop
    this.#gcCount = 0; this.#gcMs = 0; this.#gcMaxMs = 0
    this.#delay.reset()
    return result
  }

  close(): void {
    if (this.#closed) return
    this.#closed = true
    this.#delay.disable()
    this.#gc.disconnect()
  }
}
