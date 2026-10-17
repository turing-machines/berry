import {randomUUID} from 'node:crypto'
import type {Mailbox, MailboxAccess, MailActivity} from '@berry/cloud-client/mailboxes'

/** Controlled HTTP peer. SQL ownership, concurrency and authorization have separate Cloud tests. */
export class MailDirectoryPeer {
  readonly accountId: string
  readonly boxes: Mailbox[] = []
  readonly access: MailboxAccess[] = []
  readonly requests: {path: string; method: string; input: any}[] = []
  readonly machines: {id: string; accountId: string; kind: 'local' | 'hosted'}[] = []
  drop = false
  unavailable = false
  foreign = false
  malformed = false
  activity: MailActivity | null = null
  delivery: 'not-connected' | 'connected' = 'not-connected'
  constructor(accountId: string) {this.accountId = accountId}
  handle(path: string, method: string, input: any) {
    this.requests.push({path, method, input})
    const ok = (body: unknown) => {
      const drop = method !== 'GET' && this.drop
      if (drop) this.drop = false
      return {status: 200, body, drop}
    }
    const fail = (status: number, code: string, message: string) => ({status, body: {error: {code, message}}, drop: false})
    if (this.unavailable) return {status: 404, body: {}, drop: false}
    if (path === '/api/services/account/v1/machines' && method === 'GET') return ok(this.machines)
    const activity = /^\/api\/services\/account\/v1\/mailboxes\/([^/]+)\/activity$/.exec(path)
    if (activity && method === 'GET' && this.boxes.some(box => box.id === activity[1])) return ok(this.activity ?? {
      mailboxId: activity[1], incoming: [], outgoing: [], limit: 50, meaning: 'Controlled recent delivery observations'})
    if (path === '/api/services/account/v1/mailboxes' && method === 'GET') return ok({domain: 'mail.example.test', delivery: this.delivery,
      mailboxes: this.boxes.map(box => this.foreign ? {...box, accountId: randomUUID()} : box), access: this.access})
    if (path === '/api/services/account/v1/mailboxes/default' || path === '/api/services/account/v1/mailboxes' && method === 'POST') {
      let box = this.boxes.find(box => path.endsWith('/default') ? box.isDefault : box.id === input.id)
      if (!box) {
        const id = path.endsWith('/default') ? randomUUID() : input.id, handle = 'berry-' + id.slice(0, 8)
        box = {id, accountId: this.accountId, domain: 'mail.example.test', handle, address: `${handle}@mail.example.test`,
          aliases: [], isDefault: path.endsWith('/default'), revision: '1', createdAt: new Date().toISOString()}
        this.boxes.push(box)
      }
      return ok(this.malformed ? {...box, address: 'invalid'} : box)
    }
    const match = /^\/api\/services\/account\/v1\/mailboxes\/([^/]+)\/(name|access\/([^/]+))$/.exec(path)
    const box = this.boxes.find(box => box.id === match?.[1])
    if (!match || !box) return fail(404, 'absent', 'Mailbox not found')
    if (match[2] === 'name') {
      if (input.handle === 'support') return fail(400, 'invalid', 'This mail name is reserved for Berry services or generated addresses')
      if (input.expectedRevision !== box.revision && !(BigInt(input.expectedRevision) + 1n === BigInt(box.revision) && box.handle === input.handle)) {
        return fail(409, 'conflict', 'Mailbox changed; inspect its current name and revision before renaming')
      }
      let renamed = box
      if (box.handle !== input.handle) {
        renamed = {...box, handle: input.handle, address: `${input.handle}@${box.domain}`, aliases: [...box.aliases, box.address], revision: String(BigInt(box.revision) + 1n)}
        this.boxes[this.boxes.indexOf(box)] = renamed
      }
      return ok(renamed)
    }
    const permission = this.access.find(item => item.mailboxId === box.id && item.machineId === match[3]), revision = permission?.revision ?? '0'
    if (revision !== input.expectedRevision && !(BigInt(input.expectedRevision) + 1n === BigInt(revision) && permission?.mode === input.mode)) {
      return fail(409, 'conflict', 'Mailbox access changed; refresh and review the current permission')
    }
    if (permission?.mode === input.mode) return ok(permission)
    const changed = {mailboxId: box.id, machineId: match[3]!, mode: input.mode, revision: String(BigInt(revision) + 1n)}
    if (permission) this.access[this.access.indexOf(permission)] = changed
    else this.access.push(changed)
    return ok(changed)
  }
}
