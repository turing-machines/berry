import type {Json} from '../../machine/memory/value.ts'

export type AudioSource = Readonly<{executionId: string; recordId: string}>

// Display recognition is not admission. The host resolves the recorded source
// before exposing the actual live use, rather than trusting these identifiers.
export function audioInvitation(value: Json): boolean {
  return !!value && typeof value === 'object' && !Array.isArray(value) && 'type' in value && value.type === 'audio.ready'
    && ['call', 'component', 'resource', 'identity'].every(key => typeof (value as Readonly<Record<string, Json>>)[key] === 'string')
}

export type AudioState = Readonly<{
  phase: 'starting' | 'connected' | 'ended'
  muted: boolean
  message: string
  remote: 'not-requested' | 'pending' | 'admitted' | 'completed' | 'unconfirmed'
}>
