import {hasKeys, isObject} from '../../utils/object.ts'

// Only the original session and call identify the open device transport.
export type AudioInvitation = Readonly<{type: 'audio.ready'; session: string; call: string; deadline: number}>

export function isAudioInvitation(value: unknown): value is AudioInvitation {
  return isObject(value) && hasKeys(value, ['type', 'session', 'call', 'deadline']) && value.type === 'audio.ready'
    && typeof value.session === 'string' && !!value.session && typeof value.call === 'string' && !!value.call
    && Number.isSafeInteger(value.deadline) && Number(value.deadline) > 0
}
