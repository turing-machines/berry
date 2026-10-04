import {spawn} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'

// Scoped Windows idle-sleep inhibition for the WSL evaluation supervisor. No
// persistent power setting changes. EOF, deadline or process exit releases it.
// Manual sleep, lid closure, logout, power loss and reboot are outside this lease.
export async function keepAwake(deadline: number): Promise<{pid: number; close(): Promise<void>; healthy(): boolean}> {
  if (!process.env.WSL_DISTRO_NAME) throw new Error('This nightly power lease currently requires a WSL Windows host')
  const script = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class BerryNightPower { [DllImport("kernel32.dll", SetLastError=true)] public static extern uint SetThreadExecutionState(uint state); }'
if ([BerryNightPower]::SetThreadExecutionState([uint32]2147483649) -eq 0) { throw 'Sleep inhibition was refused' }
try {
  [Console]::WriteLine('READY ' + $PID)
  $inputTask = [Console]::In.ReadLineAsync()
  while (!$inputTask.Wait(1000) -and [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -lt ${deadline}) {}
} finally { [void][BerryNightPower]::SetThreadExecutionState([uint32]2147483648) }`
  const child = spawn('/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {stdio: ['pipe', 'pipe', 'pipe']})
  let output = '', diagnostics = '', ended = false, failure: Error | undefined
  child.stdout.on('data', chunk => {output = (output + chunk.toString()).slice(-4096)})
  child.stderr.on('data', chunk => {diagnostics = (diagnostics + chunk.toString()).slice(-4096)})
  child.once('error', error => {failure = error})
  const done = new Promise<void>(resolve => child.once('close', () => {ended = true; resolve()}))
  const close = async () => {
    child.stdin.end()
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000)
    try {await done} finally {clearTimeout(timer)}
  }
  child.stdin.on('error', () => {})
  for (let count = 0; count < 150; count++) {
    const match = /READY (\d+)/.exec(output)
    if (match) return {pid: Number(match[1]), close, healthy: () => !ended && !failure}
    if (ended || failure) break
    await delay(100)
  }
  await close()
  throw new Error('Windows idle-sleep lease failed: ' + (failure?.message ?? diagnostics ?? output))
}
