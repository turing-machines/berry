import { existsSync, lstatSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { History } from '../machine/history/history.ts'
import { FileStore } from '../adapters/stores/file.ts'

// Only a dedicated desktop machine directory is owned here. A server's arbitrary
// project workspace is never implicitly granted to this destructive operation.
export class Reset {
  readonly #directory: string
  constructor(directory: string) { this.#directory = directory }
  get pending(): boolean { return existsSync(join(this.#directory, 'reset-pending.json')) }

  request(machineId: string, generation: number): void {
    writeFileSync(join(this.#directory, 'reset-pending.json'), JSON.stringify({ machineId, generation }),
      { flag: 'wx', mode: 0o600, flush: true })
  }

  async complete(): Promise<void> {
    if (!this.pending) return
    const file = join(this.#directory, 'reset-pending.json')
    const request = JSON.parse(readFileSync(file, 'utf8')) as { machineId: string; generation: number }
    if (typeof request.machineId !== 'string' || !Number.isSafeInteger(request.generation) || request.generation < 0) throw new Error('Invalid pending reset')
    const state = join(this.#directory, 'machine.sqlite')
    if (!existsSync(state)) throw new Error('Pending reset has no machine history')
    // Hold the journal's exclusive writer lock throughout destructive cleanup.
    const history = await History.open(new FileStore(state), () => { throw new Error('Pending reset has no machine identity') })
    try {
      if (history.machineId !== request.machineId || history.generation < request.generation) throw new Error('Pending reset does not match this machine')
      if (history.generation === request.generation) {
        const workspace = join(this.#directory, 'workspace')
        if (existsSync(workspace)) {
          if (lstatSync(workspace).isSymbolicLink() || !lstatSync(workspace).isDirectory()) throw new Error('Reset workspace must be an owned directory')
          for (const name of readdirSync(workspace)) rmSync(join(workspace, name), { recursive: true, force: true })
        }
        await history.reset(request.generation)
      }
      unlinkSync(file)
    } finally { await history.close() }
  }
}
