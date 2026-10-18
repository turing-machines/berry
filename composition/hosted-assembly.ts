import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {parseYaml} from '../utils/yaml.ts'
import {isObject} from '../utils/object.ts'
import {buildAssembly} from './assembly.ts'

/** The shared Assistant for hosted machines. OpenRouter reaches Cloud models
 * through the signed-in account at runtime, so no model profile is compiled in.
 * Devices of the user's own computer and key-only providers are left out, as
 * is the Docker daemon, which would run containers beside other machines.
 * Programs and the browser run in the machine's sandbox. */
export function hostedDeclaration(assistant: string): string {
  const value = parseYaml(assistant, 'Invalid Assistant declaration')
  if (!isObject(value) || !Array.isArray(value.permissions) || !isObject(value.packages)) throw new Error('Invalid Assistant declaration')
  const omitted = /^(?:berry\/(?:anthropic|windows-audio|alsa-audio|webrtc-audio|cloud-call|docker-services))$/
  return JSON.stringify({...value,
    permissions: value.permissions.filter(id => typeof id !== 'string' || !/^(anthropic-|windows-audio\.|alsa-audio\.|webrtc-audio\.)/.test(id)),
    packages: Object.fromEntries(Object.entries(value.packages).filter(([name]) => !omitted.test(name)))})
}

/** The one hosted declaration: derived from the desktop Assistant, never authored twice. */
export async function readHostedDeclaration(): Promise<string> {
  return hostedDeclaration(await readFile(new URL('../assemblies/assistant/machine.yaml', import.meta.url), 'utf8')) + '\n'
}

/** Compile the hosted declaration with the same public compiler as desktop packaging. */
export async function buildHostedAssembly(): Promise<Uint8Array> {
  const root = await mkdtemp(join(tmpdir(), 'berry-hosted-assembly-'))
  try {
    const path = join(root, 'machine.yaml')
    await writeFile(path, await readHostedDeclaration())
    return await buildAssembly(path)
  } finally {await rm(root, {recursive: true, force: true})}
}
