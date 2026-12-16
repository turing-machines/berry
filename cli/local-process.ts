import {execFile, spawn} from 'node:child_process'
import {watch} from 'node:fs'
import {mkdir, mkdtemp, open, readFile, rm, writeFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'
import {promisify} from 'node:util'
import {ModelAccessRequired} from '../host/models.ts'

export type StartupStage = 'storage' | 'host' | 'recover'
export const startupStageLabel: Readonly<Record<StartupStage, string>> = Object.freeze({
  storage: 'Opening storage',
  host: 'Starting runtime host',
  recover: 'Recovering sessions',
})

type Launch = Readonly<{entry: string; args: readonly string[]; log: string; binary?: string}>
type Ready = Readonly<{entries: Readonly<Record<string, string>>}>
type StartupMessage = Ready | {stage: StartupStage} | {error: string; reason?: string}

export function startupFailure(error: unknown, message: string) {
  return {error: message, ...(error instanceof ModelAccessRequired && {reason: error.reason})}
}

export function startupError(status: {error: string; reason?: string}) {
  return (status.reason && ModelAccessRequired.from(status.reason, status.error)) || new Error(status.error)
}

function readReady(status: Ready | {error: string; reason?: string}): Ready {
  if ('error' in status) throw startupError(status)
  return status
}

async function launch(request: Launch, signal: AbortSignal, accept?: (ready: Ready) => Promise<void>, onStage?: (stage: StartupStage) => void) {
  signal.throwIfAborted()
  const log = await open(request.log, 'a', 0o600)
  try {
    // Background daemons write structured logs directly into host.log; default
    // to info so every startup stage, recovery and failure is retained there.
    const child = spawn(request.binary ?? process.execPath, [request.entry, ...request.args], {
      detached: true, windowsHide: true, stdio: ['ignore', 'ignore', log.fd, 'ipc'],
      env: {...process.env, BERRY_LOG: process.env.BERRY_LOG || 'info'},
    })
    const settled = Promise.withResolvers<Ready>()
    const onMessage = (raw: unknown) => {
      if (!raw || typeof raw !== 'object') return
      const status = raw as StartupMessage
      if ('stage' in status && Object.hasOwn(startupStageLabel, status.stage)) {
        onStage?.(status.stage)
        return
      }
      try {settled.resolve(readReady(status as Ready | {error: string; reason?: string}))}
      catch (error) {settled.reject(error)}
    }
    const onError = (error: Error) => settled.reject(error)
    const onExit = (code: number | null, sig: NodeJS.Signals | null) =>
      settled.reject(new Error(`Local runtime stopped during startup (${sig ?? 'exit ' + code}). See ${request.log}`))
    const onAbort = () => settled.reject(signal.reason)
    child.on('message', onMessage)
    child.once('error', onError)
    child.once('exit', onExit)
    signal.addEventListener('abort', onAbort, {once: true})
    try {
      const ready = await settled.promise
      await accept?.(ready)
      return ready
    } catch (error) {
      if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) child.kill()
      throw error
    } finally {
      child.off('message', onMessage)
      child.off('error', onError)
      child.off('exit', onExit)
      signal.removeEventListener('abort', onAbort)
      if (child.connected) child.disconnect()
      child.unref()
    }
  } finally {await log.close()}
}

// Windows PowerShell and cmd can give Node inheritable handles beyond stdio.
// Start the IPC launcher without a console or inherited caller pipes.
// Wait for that launcher alone. Waiting for its tree also waits for the runtime.
export async function startLocalProcess(request: Launch, signal: AbortSignal, onStage?: (stage: StartupStage) => void): Promise<Ready> {
  await mkdir(dirname(request.log), {recursive: true, mode: 0o700})
  if (process.platform !== 'win32') return launch(request, signal, undefined, onStage)
  const directory = await mkdtemp(join(dirname(request.log), 'start-'))
  const input = join(directory, 'request'), output = join(directory, 'result')
  try {
    await writeFile(input, JSON.stringify(request), {signal, mode: 0o600})
    const literal = (value: string) => "'" + value.replaceAll("'", "''") + "'"
    // Windows PowerShell's ProcessStartInfo always inherits handles. Create the
    // short-lived launcher with neither handle inheritance nor a console.
    const script = `$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
public static class BerryLauncher {
  [StructLayout(LayoutKind.Sequential)] struct Startup {
    public int size;
    public IntPtr reserved, desktop, title;
    public int x, y, width, height, charsX, charsY, fill, flags;
    public short show, reservedSize;
    public IntPtr reservedBytes, input, output, error;
  }
  [StructLayout(LayoutKind.Sequential)] struct Child {
    public IntPtr process, thread;
    public uint pid, tid;
  }
  [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern bool CreateProcess(string exe, StringBuilder args, IntPtr processSecurity, IntPtr threadSecurity,
    bool inheritHandles, uint flags, IntPtr environment, string cwd, ref Startup startup, out Child child);
  [DllImport("kernel32", SetLastError=true)] static extern uint WaitForSingleObject(IntPtr process, uint timeout);
  [DllImport("kernel32", SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr process, out uint code);
  [DllImport("kernel32")] static extern bool CloseHandle(IntPtr handle);
  public static uint Run(string exe, string args) {
    const uint CREATE_NO_WINDOW = 0x08000000;
    Startup startup = new Startup(); startup.size = Marshal.SizeOf(typeof(Startup));
    Child child;
    if (!CreateProcess(exe, new StringBuilder(args), IntPtr.Zero, IntPtr.Zero, false, CREATE_NO_WINDOW,
        IntPtr.Zero, null, ref startup, out child)) throw new Win32Exception();
    CloseHandle(child.thread);
    try {
      uint code;
      if (WaitForSingleObject(child.process, uint.MaxValue) != 0 || !GetExitCodeProcess(child.process, out code))
        throw new Win32Exception();
      return code;
    } finally { CloseHandle(child.process); }
  }
}
'@
exit [BerryLauncher]::Run(${literal(process.execPath)}, ${literal('"' + process.execPath + '" "' + import.meta.filename + '" "' + input + '"')})`
    const shell = join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe')
    await promisify(execFile)(shell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      {windowsHide: true, signal})
    return readReady(JSON.parse(await readFile(output, 'utf8')))
  } finally {await rm(directory, {recursive: true, force: true, maxRetries: 10, retryDelay: 50})}
}

if (import.meta.main) {
  const input = process.argv[2]!, output = join(dirname(input), 'result')
  const stop = new AbortController()
  // Removing the private request cancels a launch still waiting for its host.
  const watcher = watch(input, () => stop.abort())
  watcher.once('error', () => stop.abort())
  try {
    const request: Launch = JSON.parse(await readFile(input, 'utf8'))
    await launch(request, stop.signal, status => writeFile(output, JSON.stringify(status), {flag: 'wx', mode: 0o600}))
  } catch (error) {
    if (!stop.signal.aborted) await writeFile(output, JSON.stringify(startupFailure(error, (error as Error).message)), {flag: 'wx', mode: 0o600})
  } finally {watcher.close()}
}
