import {randomBytes} from 'node:crypto'
import {mkdir, writeFile, rm, rmdir, unlink} from 'node:fs/promises'
import {join} from 'node:path'
import type {Clock} from '../../runtime/time/clock.ts'
import {Refusal} from '../refusal.ts'
import {OwnerUnavailable, ownerDatabase, ownerAllowance} from './owner.ts'

// Admission and collection exclude each other through the same private slot.
// The admitted worker may release its own token after startup; another caller
// can never remove a successor's reservation.
export class OwnerAdmission {
  static readonly inventory = 'admission.sqlite'
  // SQLite supplies a process-wide filesystem lock which the OS releases on
  // exit. No counts are persisted here. The individual owner records are the
  // inventory, including in-flight reservations whose outcome is still unknown.
  static async reserve<T>(directory: string, clock: Clock, operation: () => Promise<T>, signal = AbortSignal.any([])): Promise<T> {
    const path = join(directory, this.inventory)
    const db = ownerDatabase(path, true)
    const deadline = clock.now() + ownerAllowance
    try {
      for (;;) {
        signal.throwIfAborted()
        if (clock.now() >= deadline) throw new Refusal('Process admission is busy. No command was started.')
        try {db.exec('PRAGMA journal_mode=MEMORY; BEGIN IMMEDIATE'); break}
        catch (error) {
          if ((error as {errcode?: number}).errcode !== 5) throw error
          await clock.wait(20, signal)
        }
      }
      return await operation()
    } finally {db.close()}
  }
  readonly token = randomBytes(32).toString('hex')
  readonly #directory: string
  private constructor(directory: string) {this.#directory = directory}
  static async open(directory: string): Promise<OwnerAdmission> {
    const admission = new OwnerAdmission(directory), path = join(directory, 'starting')
    await mkdir(path, {mode: 0o700}).catch(() => {throw new OwnerUnavailable('Process owner admission is locked; no command was repeated')})
    try {await writeFile(join(path, admission.token), '', {mode: 0o600})}
    catch (error) {await rm(path, {recursive: true, force: true}); throw error}
    return admission
  }
  static async release(directory: string, token: string): Promise<void> {
    const path = join(directory, 'starting')
    // Unlink selects exactly one closer atomically. Reading a shared token and
    // then removing the directory could erase a successor admitted in between.
    try {await unlink(join(path, token))}
    catch (error) {if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error}
    await rmdir(path)
  }
  close(): Promise<void> {return OwnerAdmission.release(this.#directory, this.token)}
}
