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
    await History.erase(new FileStore(state), request, () => {
      const owners = state + '.processes'
      if (existsSync(owners)) {
        if (lstatSync(owners).isSymbolicLink() || !lstatSync(owners).isDirectory()) throw new Error('Reset process journals must be an owned directory')
        for (const name of readdirSync(owners)) {
          if (!/^[a-f0-9]{64}$/.test(name)) throw new Error('Reset found an unknown process owner entry')
          const directory = join(owners, name)
          if (lstatSync(directory).isSymbolicLink() || !lstatSync(directory).isDirectory()) throw new Error('Reset process owner must be a regular directory')
          const identity = JSON.parse(readFileSync(join(directory, 'owner.json'), 'utf8'))
          const journal = JSON.parse(readFileSync(join(directory, 'journal.json'), 'utf8'))
          if (journal.token !== identity.token || !journal.finished || journal.cleanupFailure || journal.observation?.state !== 'exited')
            throw new Error('Reset cannot erase an unconfirmed process owner; stop or reconcile its original resource first')
        }
        rmSync(owners, {recursive: true, force: true})
      }
      const workspace = join(this.#directory, 'workspace')
      if (existsSync(workspace)) {
        if (lstatSync(workspace).isSymbolicLink() || !lstatSync(workspace).isDirectory()) throw new Error('Reset workspace must be an owned directory')
        for (const name of readdirSync(workspace)) rmSync(join(workspace, name), { recursive: true, force: true })
      }
    })
    unlinkSync(file)
  }
}
