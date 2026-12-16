import {Content} from '../../runtime/memory/content.ts'
import type {Value} from '../../runtime/memory/value.ts'
import type {State} from '../../runtime/history/state.ts'
import type {Receipt} from '../../runtime/history/receipt.ts'
import type {Mailbox, MailContext} from './mailbox.ts'

type Cursor = Readonly<{inbox: string; initial: string | null; after: string | null
  pending: Readonly<{id: string; message: Value}> | null}>
export type MailDestination = Readonly<{identity: string; accept(message: Value, request: string, signal: AbortSignal): Promise<Receipt>}>

// Retain the exact correspondence before input admission. A lost reply is
// reconciled with the recipient's own receipt using the same request and bytes.
export async function receiveMail(state: State, mailbox: string, box: Mailbox, destination: MailDestination, initial: string | undefined, ctx: MailContext) {
  const inbox = box.inbox
  if (!inbox) throw new Error('The selected mailbox does not grant inbox access')
  const key = new Content({mailbox, recipient: destination.identity}, 8192).ref
  const held = (await state.read([key])).entries[0]!
  let version = held.version
  let cursor: Cursor = version ? held.value as Cursor : {inbox: inbox.identity, initial: initial ?? null, after: initial ?? null, pending: null}
  if (cursor.inbox !== inbox.identity) throw new Error('The selected inbox differs from the original correspondence source')
  if (initial !== undefined && initial !== cursor.initial) throw new Error('The initial inbox boundary has changed')
  async function save(next: Cursor) {
    ctx.signal.throwIfAborted()
    const request = new Content({call: ctx.id, key, version}, 8192).ref
    const receipt = await state.write({request, expected: null, changes: [{key, version, value: next}]})
    version = await state.committedVersion(key, receipt.revision, ctx.signal)
    cursor = next
  }
  const admitted: Receipt[] = []
  async function acceptPending() {
    const pending = cursor.pending
    if (!pending) return
    const request = new Content({cursor: key, event: pending.id}, 8192).ref
    ctx.signal.throwIfAborted()
    admitted.push(await destination.accept(pending.message, request, ctx.signal))
    await save({...cursor, after: pending.id, pending: null})
  }
  if (!version) await save(cursor)
  await acceptPending()
  const page = await inbox.scan(cursor.after ?? undefined, ctx.signal)
  if (page.ids.length > 500 || new Set(page.ids).size !== page.ids.length || page.ids.some(id => !id)
    || page.cursor !== (page.ids.at(-1) ?? cursor.after)) throw new Error('Incomplete inbox coverage')
  for (const id of page.ids) {
    ctx.signal.throwIfAborted()
    const message = await inbox.read(id, ctx.signal)
    if (message === null) await save({...cursor, after: id})
    else {
      await save({...cursor, pending: {id, message}})
      await acceptPending()
    }
  }
  return {checked: page.ids.length, cursor: cursor.after, admitted}
}
