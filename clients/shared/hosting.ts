import type {HostedMachine, HostingOffer, Machine} from '@berry/cloud-client/machines'
import type {Json} from '../../machine/memory/value.ts'

export type HostingSettings = Readonly<{
  data: {profile: HostingOffer | null; machines: readonly Machine[]; next: string | null; selected: HostedMachine | null} | null
  fresh: boolean
  message: string
  pending: {accountId: string; requestId: string; input: Record<string, Json>} | null
}>
