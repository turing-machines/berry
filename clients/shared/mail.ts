import type {MailDirectory, MailActivity} from '@berry/cloud-client/mailboxes'
import type {Json} from '../../machine/memory/value.ts'

/** Mail settings observed through the account channel, not an inbox or an access grant. */
export type MailSettings = Readonly<{
  data: {directory: MailDirectory; machines: {id: string; kind: 'local' | 'hosted'}[]; thisMachineId: string; activity?: MailActivity} | null
  fresh: boolean
  message: string
  pending: {requestId: string; input: Record<string, Json>} | null
}>
