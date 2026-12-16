import {resolve} from 'node:path'
import {readBoundedFile} from '../adapters/files/archive.ts'
import {ResendMailbox, type ResendAccount} from '../adapters/mail/resend.ts'
import type {MailDirectory} from '../adapters/mail/mailbox.ts'
import {revisionKey, secretRevision} from '../adapters/secrets/revision.ts'
import {decodeUtf8} from '../utils/utf8.ts'

// Operator-selected mailbox names and private boot credentials establish a
// local sender. Only the configured Resend adapter can borrow its key.
export async function localResend(path: string, credentials: Readonly<Record<string, string | undefined>>,
  custody: string, signal: AbortSignal): Promise<MailDirectory> {
  path = resolve(path)
  const accounts: unknown = JSON.parse(decodeUtf8(await readBoundedFile(path, 65536, signal)))
  if (!Array.isArray(accounts) || accounts.length > 16) throw new Error('Configure up to 16 Resend mailboxes')
  const key = revisionKey(custody)
  const boxes = accounts.map((account: ResendAccount) => {
    if (!account || typeof account.secret !== 'string') throw new Error('Select a mailbox credential')
    const initial = credentials[account.secret]
    if (!initial) throw new Error('Selected Resend credential is unavailable')
    const revision = secretRevision(key, account.secret, initial)
    return new ResendMailbox(account, {revision, async read(signal) {
      signal.throwIfAborted()
      const current = credentials[account.secret]
      if (!current || secretRevision(key, account.secret, current) !== revision) throw new Error('Selected Resend credential changed')
      return current
    }})
  })
  if (new Set(boxes.map(box => box.configuration.id)).size !== boxes.length) throw new Error('Select distinct Resend mailbox IDs')
  return {id: 'resend', selection: boxes.map(box => ({id: box.id, revision: box.identity})), async list(signal) {
    signal.throwIfAborted()
    return boxes
  }}
}
