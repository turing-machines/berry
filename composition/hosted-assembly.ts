import {parseYaml} from '../utils/yaml.ts'
import {isObject} from '../utils/object.ts'

/** The shared Assistant for hosted machines. OpenRouter reaches Cloud models
 * through the signed-in account at runtime, so no model profile is compiled in.
 * Devices of the user's own computer and key-only providers are left out. */
export function hostedDeclaration(assistant: string): string {
  const value = parseYaml(assistant, 'Invalid Assistant declaration')
  if (!isObject(value) || !Array.isArray(value.permissions) || !isObject(value.packages)) throw new Error('Invalid Assistant declaration')
  const omitted = /^(?:berry\/(?:anthropic|windows-audio|alsa-audio|webrtc-audio|cloud-call))$/
  return JSON.stringify({...value,
    permissions: value.permissions.filter(id => typeof id !== 'string' || !/^(anthropic-|windows-audio\.|alsa-audio\.|webrtc-audio\.)/.test(id)),
    packages: Object.fromEntries(Object.entries(value.packages).filter(([name]) => !omitted.test(name)))})
}
