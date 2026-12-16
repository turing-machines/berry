import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdir, mkdtemp, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'

type Command = (command: string, args: readonly string[], signal: AbortSignal) => Promise<void>
const execute: Command = async (command, args, signal) => {
  await promisify(execFile)(command, [...args], {signal, timeout: 240000, maxBuffer: 1024 * 1024})
}

// A mounted vendor image has its own lifetime, outside the package output.
// Failed package preparation may remove its output, never a possibly mounted
// filesystem. Keep signed bundle resources and extended attributes intact.
export class DiskImage {
  readonly #command: Command
  #directory: Promise<string> | undefined

  constructor(command: Command = execute) {this.#command = command}

  async copy(image: string, application: string, destination: string, signal: AbortSignal, temporary = tmpdir()): Promise<void> {
    if (this.#directory) throw new Error('This disk image still owns an unresolved mount')
    signal.throwIfAborted()
    // Claim ownership before yielding; concurrent copies cannot replace the
    // mount that an in-flight operation must later detach.
    const directory = await (this.#directory = mkdtemp(join(temporary, 'berry-vendor-image-')))
    const mount = join(directory, 'mount')
    let attached = false
    let failure: {error: unknown} | undefined
    try {
      await mkdir(mount)
      // An interrupted attach reply does not prove that no mount was created.
      attached = true
      await this.#command('/usr/bin/hdiutil', ['attach', image, '-readonly', '-nobrowse', '-mountpoint', mount], signal)
      await this.#command('/usr/bin/ditto', ['--rsrc', '--extattr', join(mount, application), destination], signal)
    } catch (error) {failure = {error}}
    try {
      if (attached) {
        // Cancellation ends the copy, but cleanup gets its own terminal bound.
        await this.#command('/usr/bin/hdiutil', ['detach', mount], AbortSignal.timeout(30000))
        attached = false
      }
      await rm(directory, {recursive: true})
      this.#directory = undefined
    } catch (error) {
      throw new AggregateError(failure ? [failure.error, error] : [error],
        (attached ? 'The vendor image may still be mounted' : 'Vendor image cleanup failed')
        + '; preparation files are retained at ' + directory)
    }
    if (failure) throw failure.error
  }
}
