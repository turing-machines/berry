import { spawnSync } from "node:child_process"
import { join } from "node:path"
import type { ProcessStatus } from "../../world/computer.ts"
import { LinuxProcesses } from "./linux-processes.ts"

export type ShellLaunch = Readonly<{ argv: readonly string[]; environment: Readonly<Record<string, string>> }>

/** OS operations, never process ownership, journals, graph state or tool policy. */
export interface HostPlatform {
  readonly description: string
  readonly detached: boolean
  shell(command: string): ShellLaunch
  snapshot(): ReadonlyMap<number, number>
  survivors(group: number, except: number): readonly string[]
  left(before: ReadonlyMap<number, number>, group: number, mark: string): readonly string[]
  status(group: number): ProcessStatus | undefined
  signal(group: number, signal: NodeJS.Signals): void
  owned?(computer: string, marks: ReadonlySet<string>): readonly number[]
}

export class PosixPlatform implements HostPlatform {
  owned(computer: string, marks: ReadonlySet<string>): readonly number[] {
    const result = spawnSync("/bin/ps", ["e", "-axo", "pid=,command="], { encoding: "utf8", timeout: 1000, maxBuffer: 4 * 1024 * 1024 })
    if (result.status !== 0) throw new Error("cannot inspect remaining machine processes")
    return result.stdout.split("\n").filter(line => /(?:^|\s)BERRY_COMPUTER=([^\s]+)/.exec(line)?.[1] === computer && marks.has(/(?:^|\s)BERRY_REQUEST=([^\s]+)/.exec(line)?.[1] ?? "")).flatMap(line => {
      const pid = /^\s*(\d+)\s/.exec(line)?.[1]
      return pid === undefined ? [] : [Number(pid)]
    })
  }
  readonly detached = true
  readonly description: string = "Bash with pipefail on POSIX. Use $NAME for environment variables and Bash syntax."
  shell(command: string): ShellLaunch {
    return { argv: ["/bin/bash", "-lc", 'set -o "$BERRY_SHELLOPT"; eval "$BERRY_LINE"'], environment: { BERRY_LINE: command, BERRY_SHELLOPT: "pipefail" } }
  }
  snapshot(): ReadonlyMap<number, number> { return new Map() }
  survivors(group: number, except: number): readonly string[] {
    const result = spawnSync("/bin/ps", ["-axo", "pid=,pgid=,stat=,comm="], { encoding: "utf8", timeout: 1000, maxBuffer: 1024 * 1024 })
    if (result.status !== 0) return []
    return result.stdout.split("\n").flatMap(line => {
      const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/.exec(line)
      return match && !/^[ZX]/.test(match[3]!) && Number(match[2]) === group && Number(match[1]) !== except ? [`${match[1]} ${match[4]}`] : []
    })
  }
  left(_before: ReadonlyMap<number, number>, group: number, _mark: string): readonly string[] { return this.survivors(group, group) }
  status(_group: number): ProcessStatus | undefined { return undefined }
  signal(group: number, signal: NodeJS.Signals): void {
    try { process.kill(-group, signal) } catch { try { process.kill(group, signal) } catch { /* already gone */ } }
  }
}

export class LinuxPlatform extends PosixPlatform {
  readonly #processes = new LinuxProcesses()
  override owned(computer: string, marks: ReadonlySet<string>): readonly number[] { return this.#processes.owned(computer, marks) }
  override snapshot(): ReadonlyMap<number, number> { return this.#processes.snapshot() }
  override survivors(group: number, except: number): readonly string[] { return this.#processes.survivors(group, except) }
  override left(before: ReadonlyMap<number, number>, group: number, mark: string): readonly string[] { return this.#processes.left(before, group, mark) }
  override status(group: number): ProcessStatus | undefined { return this.#processes.status(group) }
}

export class WindowsPlatform implements HostPlatform {
  readonly detached = false
  readonly description = "Windows PowerShell 5.1, without profiles. Use $env:NAME and PowerShell syntax; Bash syntax, heredocs and && are unavailable: 2>nul opens a device, redirect to $null; there is no tail, head or grep, use Select-Object -First/-Last N and Select-String. Get-Content and Out-File read and write ANSI unless told -Encoding UTF8: pass it to both, or non-ASCII text arrives doubly encoded. Invoke a quoted executable with &: & $env:BERRY_NODE script.js. Output is UTF-8. Check native exit codes with $LASTEXITCODE; only the last native exit code is returned. Stop terminates the current process tree forcibly; detached descendants are not a sandbox."
  readonly #system: string
  constructor(systemRoot: string) {
    if (!systemRoot) throw new Error("Windows SystemRoot is required")
    this.#system = join(systemRoot, "System32")
  }
  shell(command: string): ShellLaunch {
    const script = '$ErrorActionPreference="Stop"; $ProgressPreference="SilentlyContinue"; [Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); $OutputEncoding=[Console]::OutputEncoding; $LASTEXITCODE=0; try { . ([scriptblock]::Create($env:BERRY_LINE)); $succeeded=$?; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; if (-not $succeeded) { exit 1 }; exit 0 } catch { [Console]::Error.WriteLine($_.ToString()); exit 1 }'
    // Without PATHEXT Windows PowerShell treats even an absolute .exe path as
    // a document: it opens it asynchronously and falsely reports an empty success.
    return { argv: [join(this.#system, "WindowsPowerShell", "v1.0", "powershell.exe"), "-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], environment: { BERRY_LINE: command, PATHEXT: ".COM;.EXE;.BAT;.CMD", ComSpec: join(this.#system, "cmd.exe") } }
  }
  snapshot(): ReadonlyMap<number, number> { return new Map() }
  survivors(_group: number, _except: number): readonly string[] { return [] }
  left(_before: ReadonlyMap<number, number>, _group: number, _mark: string): readonly string[] { return [] }
  status(_group: number): ProcessStatus | undefined { return undefined }
  signal(group: number, _signal: NodeJS.Signals): void {
    // Windows has no POSIX group signals. Keep the tree root alive until the
    // OS has enumerated its descendants; killing only the shell first loses them.
    const result = spawnSync(join(this.#system, "taskkill.exe"), ["/PID", String(group), "/T", "/F"], { windowsHide: true, stdio: "ignore", timeout: 5000 })
    if (result.error) throw result.error
  }
}

export function hostPlatform(platform: NodeJS.Platform, environment: Readonly<Record<string, string | undefined>>): HostPlatform {
  if (platform === "linux") return new LinuxPlatform()
  if (platform === "darwin") return new PosixPlatform()
  if (platform === "win32") return new WindowsPlatform(environment["SystemRoot"] ?? environment["SYSTEMROOT"] ?? "")
  throw new Error(`Unsupported host platform: ${platform}`)
}
