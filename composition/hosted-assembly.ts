import {parseYaml} from '../utils/yaml.ts'
import {readModelProfile} from '@berry/cloud-client/gateway'
import {isObject} from '../utils/object.ts'
import {modelConnection, modelDefaults, readModelRoles} from './model-defaults.ts'

/** Deployment selects concrete public model profiles before initializing a
 * machine. These defaults never edit an existing machine's saved ceiling. */
export function hostedDeclaration(assistant: string, profiles: unknown): string {
  if (!Array.isArray(profiles) || !profiles.length || profiles.length > 256) throw new Error('Supply the approved public model profiles')
  const models = profiles.map(readModelProfile)
  const connections = models.map(profile => 'berry-cloud-' + profile.revision.slice(7))
  if (new Set(connections).size !== connections.length) throw new Error('Hosted model profiles must be unique')
  if (!models.some(p => (p.profile === 'berry-cloud-chat-stream-v1' || p.profile === 'berry-cloud-responses-stream-v1') && p.tools && p.outputTokens >= 16384)
    || !models.some(p => (p.profile === 'berry-cloud-chat-request-v1' || p.profile === 'berry-cloud-responses-request-v1') && p.tools && p.outputTokens >= 16384)
    || !models.some(p => p.profile === 'berry-cloud-classification-v1')) throw new Error('The shared Assistant needs request, streaming and classification profiles')
  const value = parseYaml(assistant, 'Invalid Assistant declaration')
  if (!isObject(value) || !Array.isArray(value.permissions) || !isObject(value.packages)) throw new Error('Invalid Assistant declaration')
  const roles = isObject(value.models) && value.models.roles !== undefined ? readModelRoles(value.models.roles) : modelDefaults
  // Machine software remains the shared Assistant. Hosted defaults use its
  // portable tools and account providers; OS devices remain optional installs.
  const omitted = /^(?:berry\/(?:openrouter|anthropic|windows-audio|alsa-audio|webrtc-audio|cloud-call))$/
  return JSON.stringify({...value, models: {preference: connections},
    permissions: [...value.permissions.map(id => typeof id === 'string' ? modelConnection(id, roles) : id)
      .filter(id => typeof id === 'string' && !/^(openrouter-|anthropic-|windows-audio\.|alsa-audio\.|webrtc-audio\.)/.test(id)), ...connections],
    packages: Object.fromEntries(Object.entries(value.packages).filter(([name]) => !omitted.test(name)))})
}
