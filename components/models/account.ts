import type {GatewayClient, ModelProfile} from '@berry/cloud-client/gateway'
import type {ModelAccess} from '../../machine/models/resource.ts'

/** Models the signed-in Cloud account opens, from its last saved discovery.
 * A component reaches one through its own connection for the same supplier
 * model when it holds no key of its own; Cloud then charges account credits.
 * Discovery and custody stay with the account: this snapshot performs no IO
 * and carries no key. */
export type AccountModels = Readonly<{
  source: string
  observedAt: string
  /** Offered and unexpired when the machine opened. */
  profiles: readonly ModelProfile[]
  gateway(send: typeof fetch): GatewayClient
  access(profile: ModelProfile): ModelAccess
  live: Readonly<{origin: string; enrollmentId: string; credential(signal: AbortSignal): Promise<string>}>
}>

/** The profile that funds one supplier model, or none. Two offers for the same
 * model need an operator decision and never route by first match. */
export function accountProfile<K extends ModelProfile['profile']>(models: AccountModels | undefined, kind: K, model: string,
  operation?: string): Extract<ModelProfile, {profile: K}> | undefined {
  const matches = (models?.profiles ?? []).filter(profile => profile.profile === kind && profile.model === model
    && (operation === undefined || 'operation' in profile && profile.operation === operation))
  return matches.length === 1 ? matches[0] as Extract<ModelProfile, {profile: K}> : undefined
}
