import {Content} from '../../runtime/memory/content.ts'
import type {Contract} from '../../runtime/linking/contract.ts'

// The host supplies one exact credential use. Its identity is safe to retain;
// its value is read only for dispatch and never enters a binding or model input.
export interface ModelAccess {
  readonly identity: string
  key(signal: AbortSignal): Promise<string>
}

export const modelAccessRefused = {status: 'failed', value: {
  error: 'The runtime could not obtain the credential for the selected model. Check the provider credential configured for this runtime and its access grant before trying again.',
}} as const

export function modelConfiguration(selected: object, access: ModelAccess, contract: Contract, bytes: number): Content {
  if (Object.hasOwn(selected, 'access')) throw new Error('Model configuration cannot select credential access')
  const body = new Content({...selected, access: access.identity}, bytes)
  contract.input(body.value)
  return body
}
