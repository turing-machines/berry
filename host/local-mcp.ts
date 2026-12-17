import {browserInstallTimeout, headlessBrowser} from '../adapters/browser/guest.ts'
import type {CredentialSource} from './credential-access.ts'
import {randomBytes} from 'node:crypto'
import {dirname, resolve} from 'node:path'
import {SystemClock} from '../adapters/clock/system.ts'
import type {MCPConfiguration} from '../adapters/mcp/configuration.ts'
import type {MCPAccess} from '../adapters/mcp/resource.ts'
import {configuredMCP} from './mcp-catalog.ts'
import {LocalComputerResource} from '../adapters/computer/resource.ts'
import type {DockerSandboxResource} from '../adapters/sandbox/resource.ts'
import {systemEnvironment} from '../adapters/secrets/environment.ts'
import {revisionKey, secretRevision} from '../adapters/secrets/revision.ts'
import type {Logger} from '../utils/log.ts'
import {MCPConnections} from '../adapters/mcp/connections.ts'

export type LocalMCPServer = Readonly<{configuration: MCPConfiguration; directory: string; credentials: CredentialSource; scope?: string}
  & Pick<MCPAccess, 'onDemand' | 'scopedContext' | 'callSetupMs'>>

// The placement selects each server's working directory and credential source.
// A private shell service never lends its credential to an operator config file.
export async function localMCP(path: string | undefined, credentials: CredentialSource,
  signal: AbortSignal, custody?: string, log?: Logger, supplied: readonly LocalMCPServer[] = [], browserDirectory?: string, sandbox?: DockerSandboxResource): Promise<MCPConnections> {
  const servers = [...supplied]
  if (path) {
    const file = resolve(path)
    for (const configuration of await configuredMCP(file, signal)) servers.push({configuration, directory: dirname(file), credentials})
  }
  if (browserDirectory && !servers.some(item => item.configuration.id === 'browser'))
    servers.push({configuration: sandbox ? headlessBrowser('/usr/local/bin/node', '/opt/berry/adapters/browser/server.mjs') : headlessBrowser(),
      directory: browserDirectory, credentials: {}, onDemand: true, scopedContext: true, callSetupMs: browserInstallTimeout})
  return connections(servers, log, custody, sandbox)
}

function connections(servers: readonly LocalMCPServer[], log?: Logger, custody?: string, sandbox?: DockerSandboxResource): MCPConnections {
  let key: Buffer | undefined
  const accounts = servers.map(({configuration, directory, credentials, scope, onDemand, scopedContext, callSetupMs}) => {
    const http = configuration.transport === 'http'
    if (http && configuration.authorization) throw new Error('This MCP account requires a managed OAuth supplier')
    const destination = http ? 'mcp:' + new URL(configuration.url).href : 'process'
    const entries = (http ? configuration.headers : configuration.environment) ?? []
    const secret: NonNullable<MCPAccess['secret']> = async (name, requested, stop) => {
      stop.throwIfAborted()
      const value = credentials[name]
      if (requested !== destination || !entries.some(entry => entry.secret === name) || !value)
        throw new Error('Selected MCP credential is unavailable')
      if (typeof value !== 'string') {
        if (value.destination !== destination) throw new Error('Selected MCP credential is not granted to this destination')
        return {value: await value.read(destination, stop), version: value.revision}
      }
      key ??= custody === undefined ? randomBytes(32) : revisionKey(custody)
      return {value, version: secretRevision(key, name, value)}
    }
    const access: MCPAccess = {scope: (scope ?? resolve(directory)) + '/' + configuration.id,
      ...(onDemand || sandbox && !http ? {onDemand: true} : {reconnect: true}), ...(scopedContext && {scopedContext}), ...(callSetupMs && {callSetupMs}), secret,
      ...(!http && {async stdio(stop: AbortSignal, environment: Readonly<Record<string, string>>) {
        if (!configuration.command) throw new Error('Local MCP stdio requires an operator-selected executable')
        const cwd = resolve(directory, configuration.cwd ?? '.')
        await sandbox?.open(stop)
        const computer = new LocalComputerResource(configuration.id, systemEnvironment(process.env, onDemand ? ['PLAYWRIGHT_BROWSERS_PATH'] : []), new SystemClock(), undefined, sandbox)
        return computer.start({command: configuration.command, args: configuration.args ?? [],
          cwd, bytes: 1048576, timeout: null}, Object.entries(environment).map(([name, value]) => ({name, value})), undefined, stop)
      }}),
    }
    return {configuration, access}
  })
  return new MCPConnections(accounts, log)
}
