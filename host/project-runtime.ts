import {createHash} from 'node:crypto'
import {existsSync} from 'node:fs'
import {mkdir, readFile, realpath} from 'node:fs/promises'
import {dirname, join} from 'node:path'
import {manifestFilename} from './package-manifest.ts'
import {publishFile} from '../adapters/files/publish.ts'
import {operatorDirectory} from './operator-directory.ts'
import {runtimeAddress} from '../sdk/client/connection.ts'

export type Destination = 'local' | Readonly<{url: string}>

// The checkout identifies the project on this computer. Its source and bundles
// can be shared without carrying the operator's deployment destination.
export class ProjectRuntime {
  readonly #file: string
  #destination: unknown
  private constructor(file: string, destination?: unknown) {this.#file = file; this.#destination = destination}
  get destination(): Destination {
    const value = this.#destination
    if (value === undefined || value === 'local') return 'local'
    if (value && typeof value === 'object' && 'url' in value && Object.keys(value).length === 1
      && typeof value.url === 'string' && runtimeAddress(value.url) === value.url) return {url: value.url}
    throw new Error('Invalid project runtime selection. Choose berry runtime use local or a server URL.')
  }

  static async open(cwd: string) {
    const start = await realpath(cwd)
    let root = start
    while (!existsSync(join(root, manifestFilename)) && !existsSync(join(root, '.git'))) {
      const parent = dirname(root)
      if (parent === root) {root = start; break}
      root = parent
    }
    const file = join(operatorDirectory(), 'projects', createHash('sha256').update(root).digest('hex') + '.json')
    let value
    try {value = JSON.parse(await readFile(file, 'utf8'))}
    catch (error) {if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new ProjectRuntime(file); throw error}
    return new ProjectRuntime(file, value)
  }

  async select(destination: Destination, signal: AbortSignal) {
    await mkdir(dirname(this.#file), {recursive: true, mode: 0o700})
    // Concurrent first choices must agree. Each later choice replaces the whole destination atomically.
    const value = JSON.stringify(destination)
    try {await publishFile(this.#file, Buffer.from(value), this.#destination === undefined ? 'create' : 'replace', signal)}
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      if (await readFile(this.#file, 'utf8') !== value) throw new Error('Another terminal selected a different runtime for this project. Check berry runtime current')
    }
    this.#destination = destination
  }
}
