import {realpath, stat} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {SystemClock} from '../adapters/clock/system.ts'
import {bridgeEntry, bridgeIdentity} from '../adapters/acp/bridges/release.ts'
import {harnessProfiles} from '../adapters/acp/profiles.ts'
import type {ACPPlacement} from '../adapters/acp/account.ts'
import {readACPConfiguration, verifyACPRuntime, acpTimeout} from '../adapters/acp/configuration.ts'
import {ProcessAbsent} from '../adapters/computer/owner.ts'
import {ProcessOwners} from '../adapters/computer/process-owners.ts'
import {entrypointLaunch} from '../adapters/discovery/executables.ts'
import {readBoundedFile} from '../adapters/files/archive.ts'
import {systemEnvironment, systemVariables} from '../adapters/secrets/environment.ts'
import {Content} from '../runtime/memory/content.ts'
import type {Logger} from '../utils/log.ts'
import {hasKeys, isObject} from '../utils/object.ts'
import {decodeUtf8} from '../utils/utf8.ts'
import {ACPAccounts} from '../adapters/acp/accounts.ts'

// Command, native credential profile and project all come from the operator's
// selection. Discovery and conversation input cannot substitute another path.
export async function localACP(file: string | undefined, custody: string, signal: AbortSignal, log?: Logger): Promise<ACPAccounts> {
  if (!file) return new ACPAccounts([], log)
  const config: unknown = JSON.parse(decodeUtf8(await readBoundedFile(resolve(file), 1048576, signal)))
  if (!isObject(config) || !hasKeys(config, ['accounts']) || !Array.isArray(config.accounts) || config.accounts.length > 32)
    throw new Error('ACP configuration requires a bounded set of operator-selected accounts')
  const environment = systemEnvironment()
  const accounts: ACPPlacement[] = []
  for (const entry of config.accounts) {
    if (!isObject(entry) || !hasKeys(entry, ['id', 'title', 'configuration']) || typeof entry.id !== 'string' || !/^[A-Za-z][A-Za-z0-9._-]{0,127}$/.test(entry.id)
      || typeof entry.title !== 'string' || !entry.title.trim() || entry.title.length > 256) throw new Error('ACP account needs an exact identity, title and configuration')
    const selected = readACPConfiguration(entry.configuration)
    const reviewed = selected.runtime.candidate
    const profile = harnessProfiles.find(candidate => candidate.id === reviewed.profile)
    const connector = profile && bridgeEntry(profile)
    const cwd = await realpath(selected.cwd), home = await realpath(selected.home)
    if (!(await stat(cwd)).isDirectory() || !(await stat(home)).isDirectory()) throw new Error('ACP project and profile must be existing directories')
    // One physical profile keeps its writer claim when the operator changes
    // interaction grants or reviews a new version of the same native family.
    const scope = new Content({platform: process.platform, principal: process.getuid?.() ?? process.env.USERNAME ?? null,
      cwd, home, family: profile?.id ?? reviewed.resolved}, 65536).ref
    const moduleIdentity = connector ? bridgeIdentity(connector) : null
    const selection = new Content({review: selected, connector: moduleIdentity}, 65536).ref
    const directory = join(resolve(custody), 'acp-processes', scope.slice(7))
    const version = ProcessOwners.bindingVersion(ProcessOwners.identity('acp', undefined, undefined, directory))
    const owners = new ProcessOwners(directory, {package: 'acp', version, directory, environment}, new SystemClock(), log)
    const verify = async (project: string, stop: AbortSignal) => {
      if (project !== cwd || await realpath(selected.cwd) !== cwd || await realpath(selected.home) !== home)
        throw new Error('The selected ACP physical project or credential profile changed')
      if (connector && bridgeIdentity(connector) !== moduleIdentity) throw new Error('The reviewed ACP connector changed')
      await verifyACPRuntime(selected, cwd, stop, profile?.discovery)
    }
    accounts.push({id: entry.id, title: entry.title, cwd, scope, selection, duration: acpTimeout(selected),
      ...(profile?.bridge && {peer: {name: profile.bridge.package, version: profile.bridge.version},
        embeddedBlob: profile.embeddedResources.includes('blob')}),
      ...(selected.timeouts && {timeouts: selected.timeouts}),
      interaction: selected.session.interaction, authentication: selected.session.authentication, verify,
      async launch(id, project, stop) {
        await verify(project, stop)
        // Shipped ACP connectors receive the reviewed native program privately.
        // A directly ACP-speaking executable uses the same physical owner.
        if (connector && process.platform === 'win32' && /["%!^\r\n]/.test(reviewed.path))
          throw new Error('The selected native command path cannot be quoted by its installed ACP connector')
        const launch = connector ? {command: process.execPath, args: [connector]} : entrypointLaunch(reviewed, process.execPath)
        return owners.start(id, {...launch, role: 'service', cwd: project, timeout: acpTimeout(selected), bytes: 4 * 1048576, inputBytes: 4 * 1048576,
          inheritEnvironment: systemVariables}, [{name: 'HOME', value: home}, {name: 'USERPROFILE', value: home},
            ...(profile?.bridge ? [{name: profile.bridge.executableVariable, value: reviewed.path}] : [])], [], stop)
      },
      async ended(id, stop) {
        stop.throwIfAborted()
        let original
        try {original = await owners.attach(id)} catch (error) {
          if (error instanceof ProcessAbsent) return true
          throw error
        }
        try {return original.finished && !original.cleanupFailure && original.status.state === 'exited'}
        finally {await original.release?.()}
      },
      async retire(id, stop) {
        stop.throwIfAborted()
        let original
        try {original = await owners.attach(id)} catch (error) {
          if (error instanceof ProcessAbsent || await owners.termination(id)) return
          throw error
        }
        try {
          await original.stop()
          // A recorded command failure can reject done even though its exact
          // process has exited. Only the supervisor's terminal facts release it.
          await original.done.catch(() => {})
          if (!original.finished || original.cleanupFailure || original.status.state !== 'exited') throw new Error('Original ACP process termination is unconfirmed')
        } finally {await original.release?.()}
      },
    })
  }
  if (new Set(accounts.map(item => item.scope)).size !== accounts.length) throw new Error('Duplicate ACP physical account scope')
  return new ACPAccounts(accounts, log)
}
