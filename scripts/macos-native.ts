import {spawnSync} from 'node:child_process'
import {mkdirSync} from 'node:fs'
import {dirname, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

export function macNativeToolchain(): string {
  if (process.platform !== 'darwin') throw new Error('macOS native helpers require a native Mac build')
  const query = (args: string[]) => {
    // Allow bounded cold toolchain startup. The failed Intel CI query previously
    // reported missing tools without retaining its original cause.
    const result = spawnSync('/usr/bin/xcrun', ['--sdk', 'macosx', ...args], {encoding: 'utf8', timeout: 60000, maxBuffer: 16384})
    if (result.error || result.status !== 0) throw new Error('macOS native toolchain query failed: xcrun --sdk macosx ' + args.join(' ')
      + '\n' + (result.error?.message || result.stderr || result.stdout || `exit=${result.status}; signal=${result.signal}`))
    return result.stdout + result.stderr
  }
  return JSON.stringify([query(['swiftc', '--version']), query(['--show-sdk-version']), query(['--show-sdk-path']),
    process.env.DEVELOPER_DIR ?? '', process.env.SDKROOT ?? ''])
}

// The distribution owner builds reviewed platform helpers before signing.
// Runtime startup and installation never compile or acquire a toolchain.
function buildMacProgram(source: string, destination: string, arguments_: readonly string[]): void {
  macNativeToolchain()
  const output = resolve(destination)
  mkdirSync(dirname(output), {recursive: true})
  const result = spawnSync('/usr/bin/xcrun', ['--sdk', 'macosx', 'swiftc', '-swift-version', '5', '-O',
    '-target', `${process.arch === 'arm64' ? 'arm64' : 'x86_64'}-apple-macos13.5`, source, '-o', output, ...arguments_],
    {encoding: 'utf8', timeout: 120000, maxBuffer: 65536})
  if (result.error || result.status !== 0) throw new Error('macOS native helper build failed: ' + (result.stdout || result.error?.message || result.stderr))
}

export function buildMacAudio(destination: string): void {
  buildMacProgram(fileURLToPath(new URL('../components/audio/avfoundation.swift', import.meta.url)), destination,
    ['-Xlinker', '-sectcreate', '-Xlinker', '__TEXT', '-Xlinker', '__info_plist', '-Xlinker',
      fileURLToPath(new URL('../components/audio/avfoundation-info.plist', import.meta.url))])
}

export function buildMacProcessObservation(destination: string): void {
  buildMacProgram(fileURLToPath(new URL('../components/computer/process-observation.swift', import.meta.url)), destination,
    ['-import-objc-header', fileURLToPath(new URL('../components/computer/process-observation.h', import.meta.url)), '-lproc'])
}
