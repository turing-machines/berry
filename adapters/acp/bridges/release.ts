import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'

type Profile = Readonly<{id: string; bridge: Readonly<{package: string; version: string}> | undefined}>
export const bridgeDirectory = fileURLToPath(new URL('.', import.meta.url))

// Every placement runs the same executable module for its reviewed profile.
// The grant identifies the actual code the provider will launch.
export function bridgeEntry(profile: Profile, directory = bridgeDirectory): string | undefined {
  return profile.bridge ? join(directory, 'dist', profile.id + '.mjs') : undefined
}
export function bridgeIdentity(entry: string): string {
  return 'sha256:' + createHash('sha256').update(readFileSync(entry)).digest('hex')
}
