import {randomUUID} from 'node:crypto'
import type {ACPConnection} from './connection.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import {capture} from '../../runtime/memory/value.ts'

export type NativeSession = Readonly<{account: string; scope: string; nativeId: string; cwd: string}>
export function nativeSession(input: unknown): NativeSession {
  if (!isObject(input) || !hasKeys(input, ['account', 'scope', 'nativeId', 'cwd'])
    || typeof input.account !== 'string' || !input.account || input.account.length > 256
    || typeof input.scope !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(input.scope)
    || typeof input.nativeId !== 'string' || !input.nativeId || input.nativeId.length > 4096 || input.nativeId.includes('\0')
    || typeof input.cwd !== 'string' || !input.cwd || input.cwd.length > 8192 || input.cwd.includes('\0')) throw new Error('Invalid ACP native session')
  return capture(input, 65536) as NativeSession
}

// ACP cursors belong to the process that produced them. A local cursor is
// consumed only after its page is confirmed. Replacement and expiry release
// that process, and neither can authorize resuming a scan on a fresh peer.
export class NativeSessionScan {
  readonly #account: string
  readonly #scope: string
  readonly #cwd: string
  readonly #connect: (id: string, signal: AbortSignal) => Promise<ACPConnection>
  #scan: {connection: ACPConnection; cursor: string; next: string; until: number} | undefined
  #timer: ReturnType<typeof setTimeout> | undefined
  #busy = false
  constructor(account: string, scope: string, cwd: string, connect: (id: string, signal: AbortSignal) => Promise<ACPConnection>) {
    this.#account = account; this.#scope = scope; this.#cwd = cwd; this.#connect = connect
  }
  async page(id: string, cursor: string | undefined, signal: AbortSignal) {
    if (this.#busy) throw new Error('The ACP account already has an active inventory request')
    this.#busy = true
    try {
      const previous = this.#scan
      if (cursor !== undefined && (!previous || cursor !== previous.cursor || previous.until <= Date.now())) throw new Error('The ACP inventory cursor expired or belongs to another scan')
      if (cursor === undefined) await this.close()
      else clearTimeout(this.#timer)
      const connection = cursor === undefined ? await this.#connect(id, signal) : previous!.connection
      let retained = false
      try {
        const page = await connection.list(this.#cwd, cursor === undefined ? undefined : previous!.next, signal)
        const items = []
        if (page && (page.sessions.length > 512 || (page.nextCursor?.length ?? 0) > 8192)) throw new Error('ACP inventory page exceeds its allowance')
        for (const row of page?.sessions ?? []) {
          // A configured project grants only that real directory. Native peers
          // may return records outside their requested filter.
          if (row.cwd !== this.#cwd) continue
          items.push({session: nativeSession({account: this.#account, scope: this.#scope, cwd: row.cwd, nativeId: row.sessionId}),
            ...(row.title && {title: row.title.slice(0, 1024)}), ...(row.updatedAt && {updatedAt: row.updatedAt})})
        }
        const next = page?.nextCursor ? randomUUID() : null
        if (next && page?.nextCursor) {
          const until = previous && cursor ? previous.until : Date.now() + 300000
          this.#scan = {connection, cursor: next, next: page.nextCursor, until}
          this.#timer = setTimeout(() => {void this.close().catch(() => {})}, Math.max(1, Math.min(60000, until - Date.now())))
          this.#timer.unref()
          retained = true
        }
        return {supported: page !== null, items, next}
      } finally {if (!retained) await connection.close()}
    } finally {this.#busy = false}
  }
  retired(owner: string) {
    if (this.#scan?.connection.owner !== owner) return
    clearTimeout(this.#timer)
    this.#scan = undefined
  }
  async close() {await this.#scan?.connection.close()}
}
