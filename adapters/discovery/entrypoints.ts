import {lstat, open, readlink, realpath} from 'node:fs/promises'
import type {PlatformPath} from 'node:path'

export type Entrypoint = Readonly<{resolved: string; link?: string; interpreter?: 'node'}>
type Profile = Readonly<{packages?: readonly string[]}>

// How an installed entrypoint reaches the file whose bytes are reviewed and
// started. Resolution reads metadata and small text only; it never runs the
// entrypoint, its interpreter or the package manager that wrote it.
export abstract class EntrypointForm {
  abstract accepts(command: string, profile: Profile, platform: string): boolean
  abstract resolve(location: string, profile: Profile, path: PlatformPath): Promise<Entrypoint | undefined>
}

// A file the operating system starts itself, directly or through a link.
// A Windows `.exe` must be a PE image; a package's placeholder is not one.
export class ExecutableFile extends EntrypointForm {
  accepts(): boolean {return true}
  async resolve(location: string): Promise<Entrypoint | undefined> {
    const entry = await lstat(location), resolved = await realpath(location)
    if (/\.exe$/i.test(resolved) && (await small(resolved, 2, true))?.startsWith('MZ') !== true) return undefined
    return entry.isSymbolicLink() ? {resolved, link: await readlink(location)} : {resolved}
  }
}

// npm, pnpm and Yarn write a Windows `.cmd` shim (npm/cmd-shim) that starts
// the package's declared bin with the program its shebang names. A batch
// file cannot be spawned without a shell, so a shim of a Node entrypoint is
// started as that script with the distribution's Node runtime instead, and
// only when the package that owns the script is one the profile names.
export class CmdShim extends EntrypointForm {
  accepts(command: string, profile: Profile, platform: string): boolean {
    return platform === 'win32' && /\.cmd$/i.test(command) && !!profile.packages?.length
  }
  async resolve(location: string, profile: Profile, path: PlatformPath): Promise<Entrypoint | undefined> {
    const shim = await small(location, 65536)
    // The target is the last %dp0%-relative argument before the forwarded %*.
    // Its location is untrusted text; the owning package below is the check.
    const target = [...(shim ?? '').matchAll(/"%~?dp0%?\\([^"\r\n%]+)"[ \t]+%\*/g)].at(-1)?.[1]
    if (!target) return undefined
    const resolved = await realpath(path.join(path.dirname(location), ...target.split('\\')))
    const head = (await small(resolved, 4096, true))?.split(/\r?\n/, 1)[0]
    if (!head || !/^#![ \t]*(?:\/usr\/bin\/env[ \t]+(?:-S[ \t]+)?)?(?:\S*\/)?node(?:\.exe)?[ \t]*$/.test(head)) return undefined
    return await owner(resolved, profile.packages!, path) ? {resolved, interpreter: 'node'} : undefined
  }
}

// The package whose `bin` declares this script, found among its ancestors
// in a node_modules tree, must be one of the expected package names.
async function owner(script: string, packages: readonly string[], path: PlatformPath): Promise<boolean> {
  let directory = path.dirname(script)
  for (let depth = 0; depth < 8; depth++) {
    const parent = path.dirname(directory)
    const scoped = path.basename(parent).startsWith('@') && path.basename(path.dirname(parent)) === 'node_modules'
    if (path.basename(parent) === 'node_modules' || scoped) {
      const manifest = await small(path.join(directory, 'package.json'), 1048576)
      if (!manifest) return false
      let value: {name?: unknown; bin?: unknown}
      try {value = JSON.parse(manifest)} catch {return false}
      if (typeof value.name !== 'string' || !packages.includes(value.name)) return false
      const bins = typeof value.bin === 'string' ? [value.bin] : value.bin && typeof value.bin === 'object'
        ? Object.values(value.bin).filter((item): item is string => typeof item === 'string').slice(0, 16) : []
      for (const bin of bins) if (await realpath(path.join(directory, bin)).then(file => file === script, () => false)) return true
      return false
    }
    if (parent === directory) return false
    directory = parent
  }
  return false
}

// Bounded text of one file; a larger file is not this kind of entrypoint.
async function small(file: string, limit: number, prefix = false): Promise<string | undefined> {
  const handle = await open(file, 'r')
  try {
    const buffer = Buffer.alloc(limit + 1), {bytesRead} = await handle.read(buffer, 0, buffer.length, 0)
    return bytesRead > limit && !prefix ? undefined : buffer.subarray(0, Math.min(bytesRead, limit)).toString('utf8')
  } finally {await handle.close()}
}

export const entrypointForms: readonly EntrypointForm[] = Object.freeze([new CmdShim(), new ExecutableFile()])
