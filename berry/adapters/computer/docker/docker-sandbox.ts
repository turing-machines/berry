import { request } from "node:http"
import { isAbsolute } from "node:path"
import { isIP } from "node:net"
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { once } from "node:events"
import { setTimeout } from "node:timers/promises"
import { parseJson } from "../../../utils/parse-json.cjs"
import { GUARDIAN } from "./docker-guardian.ts"
import { DockerWorkspace } from "./docker-workspace.ts"
import { DockerResolver } from "./docker-resolver.ts"


export type SandboxResources = Readonly<{ memoryMiB: number; cpuMillis: number; pids: number; scratchMiB: number }>
export type SandboxUsage = Readonly<{ observedAt: Date; memoryBytes: number; cpuMilliseconds: number }>
export function sandboxResources(value: SandboxResources): SandboxResources {
  for (const amount of [value.memoryMiB, value.cpuMillis, value.pids, value.scratchMiB]) if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 2_000_000_000) throw new Error("invalid sandbox resources")
  if (value.memoryMiB < 64 || value.pids < 16 || value.pids > 4096 || value.scratchMiB >= value.memoryMiB) throw new Error("invalid sandbox resources")
  return Object.freeze({ ...value })
}

/** Fixed local control socket. Neither tenants nor persisted records choose Docker destinations. */
export class DockerControl {
  readonly socket: string
  constructor(socket: string) {
    if (!isAbsolute(socket)) throw new Error("Docker control requires an explicit absolute local socket")
    this.socket = socket
  }

  async call(method: string, path: string, body?: unknown): Promise<Readonly<{ status: number; data: unknown }>> {
    const bytes = body === undefined ? undefined : Buffer.from(JSON.stringify(body))
    return new Promise((resolve, reject) => {
      const call = request({ socketPath: this.socket, method, path, headers: { "content-type": "application/json", ...(bytes ? { "content-length": bytes.length } : {}) }, signal: AbortSignal.timeout(5000) }, response => {
        const chunks: Buffer[] = []
        let size = 0
        response.on("data", chunk => {
          size += chunk.length
          if (size > 1_048_576) { response.destroy(new Error("Docker response exceeded its bound")); return }
          chunks.push(chunk)
        })
        response.once("error", reject)
        response.once("end", () => {
          try { resolve({ status: response.statusCode ?? 503, data: chunks.length ? parseJson(Buffer.concat(chunks).toString("utf8")) : null }) }
          catch { reject(new Error("invalid Docker response")) }
        })
      })
      call.once("error", reject)
      call.end(bytes)
    })
  }

  async removed(name: string): Promise<boolean> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const result = await this.call("DELETE", `/containers/${encodeURIComponent(name)}?force=true&v=false`)
      if (![204, 404, 409].includes(result.status)) return false
      if ((await this.call("GET", `/containers/${encodeURIComponent(name)}/json`)).status === 404) return true
      await setTimeout(100)
    }
    return false
  }
}

export type DockerSandboxOptions = Readonly<{
  socket: string; image: string; command: readonly string[]; runtime: "runsc" | "runc"
  cgroupParent?: string
  network?: Readonly<{ id: string; dns: readonly string[]; resolver: string }>
}>
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
export const sandboxName = (id: string): string => {
  if (!uuid.test(id)) throw new Error("invalid sandbox identity")
  return `berry-worker-${id}`
}

/** Resource-bounded execution with explicit workspace data and verified public DNS configuration. */
export class DockerSandbox {
  readonly control: DockerControl
  readonly #options: DockerSandboxOptions
  constructor(options: DockerSandboxOptions) {
    this.control = new DockerControl(options.socket)
    if (options.cgroupParent !== undefined && !/^[a-z][a-z0-9-]*\.slice$/.test(options.cgroupParent)) throw new Error("sandbox cgroup parent must be an explicit systemd slice")
    if (!/^sha256:[0-9a-f]{64}$/.test(options.image) || !options.command.length || options.command.some(part => typeof part !== "string" || part.includes("\0")) || options.command.join(" ").length > 8192 || !["runsc", "runc"].includes(options.runtime)) throw new Error("worker needs a pinned local image, bounded command and reviewed runtime")
    const network = options.network
    if (network && (!/^[0-9a-f]{64}$/.test(network.id) || !network.dns.length || network.dns.length > 3 || network.dns.some(address => !isIP(address)) || typeof network.resolver !== "string" || !isAbsolute(network.resolver))) throw new Error("sandbox network needs a fixed Docker ID, explicit DNS addresses and resolver file")
    this.#options = Object.freeze({ ...options, command: Object.freeze([...options.command]),
      ...(network ? { network: Object.freeze({ ...network, dns: Object.freeze([...network.dns]) }) } : {}) })
  }

  async ready(): Promise<void> {
    const info = await this.control.call("GET", "/info")
    const data = info.data as { CgroupVersion?: string; CgroupDriver?: string; MemoryLimit?: boolean; SwapLimit?: boolean; CpuCfsQuota?: boolean; PidsLimit?: boolean; Runtimes?: Record<string, unknown> }
    const runtime = this.#options.runtime
    if (info.status !== 200 || data.CgroupVersion !== "2" || !data.MemoryLimit || !data.SwapLimit || !data.CpuCfsQuota || !data.PidsLimit || !data.Runtimes?.[runtime]) throw new Error("worker host lacks the required isolation or resource controllers")
    if (this.#options.cgroupParent && data.CgroupDriver !== "systemd") throw new Error("the selected resource pool requires Docker's systemd cgroup driver")
    const image = await this.control.call("GET", `/images/${this.#options.image}/json`)
    const config = image.data as { Config?: { Volumes?: Record<string, unknown> } }
    if (image.status !== 200 || !config.Config || Object.keys(config.Config.Volumes ?? {}).length) throw new Error("worker image missing or declares unbounded volumes")
    await this.#network()
  }

  get runtime(): DockerSandboxOptions["runtime"] { return this.#options.runtime }
  get options(): DockerSandboxOptions { return this.#options }

  async create(id: string, requested: SandboxResources, workspace?: DockerWorkspace): Promise<void> {
    const name = sandboxName(id)
    const limit = sandboxResources(requested)
    await workspace?.check(this.control)
    await this.#network()
    const result = await this.control.call("POST", `/containers/create?name=${name}`, {
      Image: this.#options.image, Cmd: ["node", "--max-old-space-size=32", "-e", GUARDIAN, ...this.#options.command], Entrypoint: [], User: "0:0", WorkingDir: "/workspace",
      OpenStdin: true, StdinOnce: true, AttachStdin: true, AttachStdout: true, AttachStderr: true,
      Env: ["HOME=/workspace", "TMPDIR=/tmp", "PATH=/usr/local/bin:/usr/bin:/bin", ...(workspace?.maxBytes === undefined ? [] : [`BERRY_WORKSPACE_BYTES=${workspace.maxBytes}`, `BERRY_SANDBOX_RUNTIME=${this.#options.runtime}`])],
      Healthcheck: { Test: ["NONE"] },
      Labels: { "berry.sandbox": id },
      HostConfig: {
        Runtime: this.#options.runtime, NetworkMode: this.#options.network?.id ?? "none", ReadonlyRootfs: true,
        ...(this.#options.cgroupParent ? { CgroupParent: this.#options.cgroupParent } : {}),
        ...(this.#options.network ? { Dns: this.#options.network.dns } : {}),
        CapDrop: ["ALL"], CapAdd: ["SETUID", "SETGID"], SecurityOpt: ["no-new-privileges:true"], Init: true,
        Memory: limit.memoryMiB * 1_048_576, MemorySwap: limit.memoryMiB * 1_048_576,
        NanoCpus: limit.cpuMillis * 1_000_000, PidsLimit: limit.pids, RestartPolicy: { Name: "no" },
        Tmpfs: { ...(workspace ? {} : { "/workspace": `rw,nosuid,nodev,size=${limit.scratchMiB}m,mode=1777` }), "/tmp": `rw,nosuid,nodev,size=${workspace ? limit.scratchMiB : 16}m,mode=1777` },
        Mounts: [
          ...(workspace ? [{ Type: "volume", Source: workspace.name, Target: "/workspace", ReadOnly: false, VolumeOptions: { NoCopy: true, ...(workspace.subpath ? { Subpath: workspace.subpath } : {}) } }] : []),
          ...(this.#options.network ? [{ Type: "bind", Source: this.#options.network.resolver, Target: "/etc/resolv.conf", ReadOnly: true }] : []),
        ],
        LogConfig: { Type: "json-file", Config: { "max-size": "4m", "max-file": "1" } },
      },
    })
    // Creation never adopts an existing container with an ambiguous execution history.
    if (result.status !== 201) throw new Error("worker creation refused")
  }

  async start(id: string): Promise<ChildProcessWithoutNullStreams> {
    const child = spawn("docker", ["--host", `unix://${this.control.socket}`, "start", "--attach", "--interactive", sandboxName(id)], { env: { PATH: "/usr/local/bin:/usr/bin:/bin" }, stdio: ["pipe", "pipe", "pipe"] })
    child.stderr.resume()
    child.stdin.on("error", () => {})
    const waiting = new AbortController()
    const timer = globalThis.setTimeout(() => waiting.abort(), 8000)
    try {
      const ready = await Promise.race([
        once(child.stdout, "data", { signal: waiting.signal }),
        once(child, "exit", { signal: waiting.signal }).then((): never => { throw new Error("worker exited before readiness") }),
      ])
      if (!String(ready[0]).startsWith("berry-worker-ready\n")) throw new Error("worker guardian failed")
      child.stdout.resume()
      return child
    } catch (error) { child.stdin.end(); child.kill("SIGTERM"); throw error }
    finally { globalThis.clearTimeout(timer); waiting.abort() }
  }

  async #network(): Promise<void> {
    const network = this.#options.network
    if (!network) return
    await DockerResolver.verify(network.resolver, network.dns)
    const result = await this.control.call("GET", `/networks/${network.id}`)
    const value = result.data as { Id?: string; Driver?: string; Scope?: string }
    if (result.status !== 200 || value?.Id !== network.id || value.Driver !== "bridge" || value.Scope !== "local") throw new Error("sandbox network must be an existing local bridge")
  }

  /** Trusted cgroup observations include charged cache; a configured limit is never usage. */
  async usage(id: string): Promise<SandboxUsage> {
    const result = await this.control.call("GET", `/containers/${sandboxName(id)}/stats?stream=false&one-shot=true`)
    const stats = result.data as { read?: string; memory_stats?: { usage?: number }; cpu_stats?: { cpu_usage?: { total_usage?: number } } } | null
    const observedAt = new Date(stats?.read ?? "")
    const memoryBytes = stats?.memory_stats?.usage
    const cpuNanos = stats?.cpu_stats?.cpu_usage?.total_usage
    if (result.status !== 200 || !Number.isFinite(observedAt.getTime()) ||
      !Number.isSafeInteger(memoryBytes) || memoryBytes! < 0 || typeof cpuNanos !== "number" || !Number.isFinite(cpuNanos) || cpuNanos < 0) {
      throw new Error("sandbox resource observation unavailable")
    }
    return { observedAt, memoryBytes: memoryBytes!, cpuMilliseconds: Math.floor(cpuNanos / 1_000_000) }
  }

  async running(id: string): Promise<boolean> {
    const result = await this.control.call("GET", `/containers/${sandboxName(id)}/json`)
    if (result.status === 404) return false
    if (result.status !== 200) throw new Error("worker status unavailable")
    const data = result.data as { State: { Running: boolean }; Config: { Labels: Record<string, string> } }
    if (data.Config.Labels["berry.sandbox"] !== id) throw new Error("worker identity differs")
    return data.State.Running
  }

  async stop(id: string): Promise<void> {
    if (!await this.control.removed(sandboxName(id))) throw new Error("worker stop unconfirmed")
  }
}
