import {spawnSync} from 'node:child_process'
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {dirname, join, resolve, win32} from 'node:path'
import {fileURLToPath} from 'node:url'

// Build-time only. Distribution startup executes the reviewed helper; it never
// downloads a compiler or compiles newly supplied source at microphone use.
export function buildWindowsAudio(destination: string, retained?: string): void {
  const source = fileURLToPath(new URL('./wasapi.cs', import.meta.url))
  const output = resolve(destination)
  // The legacy compiler emits different PE bytes for unchanged input. Its exact
  // executable is part of accepted Tool identity, so a verified distribution's
  // unchanged helper is a build input, not something to recompile on every release.
  if (retained !== undefined) {
    if (!readFileSync(source).equals(readFileSync(join(retained, 'wasapi.cs'))))
      throw new Error('Retained Windows audio source differs from this build')
    const executable = readFileSync(join(retained, 'wasapi.exe'))
    if (!executable.length) throw new Error('Retained Windows audio executable is empty')
    mkdirSync(dirname(output), {recursive: true})
    writeFileSync(output, executable)
    return
  }
  mkdirSync(dirname(output), {recursive: true})
  const windows = (path: string): string => {
    if (process.platform === 'win32') return path
    const converted = spawnSync('wslpath', ['-w', path], {encoding: 'utf8', timeout: 5000})
    if (converted.status !== 0) throw new Error('Windows audio build requires Windows or a WSL host with the Windows .NET Framework compiler')
    return converted.stdout.trim()
  }
  const compiler = process.platform === 'win32'
    ? win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
    : '/mnt/c/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe'
  const result = spawnSync(compiler, ['/nologo', '/optimize+', '/target:exe', '/platform:anycpu',
    '/reference:System.Web.Extensions.dll', '/out:' + windows(output), windows(source)], {encoding: 'utf8', timeout: 30000})
  if (result.error || result.status !== 0) throw new Error('Windows audio native build failed: ' + (result.stdout || result.error?.message || result.stderr))
}
