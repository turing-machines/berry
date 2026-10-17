import {createHash} from 'node:crypto'
import {cpSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {address} from '../../../machine/memory/value.ts'

export type BridgeCorrection = Readonly<{directory: string; source: string; remove: string; replacement: string; occurrences: number}>
type Profile = Readonly<{id: string; args: readonly string[];
  bridge: Readonly<{package: string; version: string; executableVariable: string}> | undefined; bridgeCorrection?: BridgeCorrection | undefined}>

// Pinned upstream 0.88.0 launches short-lived native auth probes at initialize
// and before every prompt. Claude's status command can start OAuth refresh and
// exit before persistence. Leave refresh with the actual, long-lived session.
export const claudeAuthCorrection: BridgeCorrection = Object.freeze({
  directory: 'dist-berry-session-auth-1',
  source: '790992f7c7387d78a5324fcfcbf9eb79a811ebd68eb3d6161a93de34b28327a0',
  remove: '        void this.probeCliAuthStatus();',
  replacement: '        // Berry: the live native session owns authentication; do not start a background CLI probe.',
  occurrences: 2,
})
const root = fileURLToPath(new URL('.', import.meta.url))
const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')

// The connector this distribution ships for the profile. A configuration keeps
// the identity it was reviewed with as its record; the connector itself is
// Berry's own code, updated with Berry and granting no further access.
export function bridgeIdentity(profile: Profile): string {
  const lock = readFileSync(join(root, 'package-lock.json'))
  return address({profile: profile.id, args: profile.args, bridge: profile.bridge ?? null,
    dependencies: 'sha256:' + digest(lock), ...(profile.bridgeCorrection ? {correction: profile.bridgeCorrection} : {})})
}

export function bridgeEntry(profile: Profile): string | undefined {
  if (!profile.bridge) return undefined
  const correction = profile.bridgeCorrection
  const path = join(root, 'node_modules', profile.bridge.package, correction ? correction.directory : 'dist')
  if (correction) {
    const parent = join(root, 'node_modules', profile.bridge.package, 'dist/acp-agent.js')
    if (digest(readFileSync(join(path, 'acp-agent.js'))) !== digest(correctedSource(readFileSync(parent, 'utf8'), correction)))
      throw new Error('The reviewed harness correction is missing or changed')
  }
  return join(path, 'index.js')
}

export function correctedSource(source: string, correction = claudeAuthCorrection): string {
  if (digest(source) !== correction.source || source.split(correction.remove).length - 1 !== correction.occurrences)
    throw new Error('The native auth correction requires its exact reviewed upstream source')
  return source.replaceAll(correction.remove, correction.replacement)
}

// A build action, never called by discovery, Add, or an agent turn. The original
// dist stays beside the corrected copy as its exact reviewed upstream source.
export function buildBridgeCorrections(directory = root): void {
  const packageRoot = join(directory, 'node_modules/@agentclientprotocol/claude-agent-acp')
  const source = correctedSource(readFileSync(join(packageRoot, 'dist/acp-agent.js'), 'utf8'))
  const destination = join(packageRoot, claudeAuthCorrection.directory)
  mkdirSync(destination, {recursive: true})
  cpSync(join(packageRoot, 'dist'), destination, {recursive: true})
  writeFileSync(join(destination, 'acp-agent.js'), source)
}
