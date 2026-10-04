import {readFileSync} from 'node:fs'
import {parseYaml} from '../utils/yaml.ts'
import {isObject} from '../utils/object.ts'
import type {SandboxConfiguration} from '../components/computer/sandbox.ts'
import type {MCPOptions} from '../components/mcp/client.ts'
import type {MailConfiguration} from '../components/mail/provider.ts'
import {readConnectionAccess} from './connection-access.ts'

export function hostConfiguration(environment: Readonly<Record<string, string | undefined>>) {
  const path = environment.BERRY_HOST_CONFIG
  const value = path ? parseYaml(readFileSync(path, 'utf8'), 'Invalid host capability configuration') : {}
  if (!isObject(value) || Object.keys(value).some(key => !['sandbox', 'mcp', 'mail', 'access'].includes(key))) throw new Error('Host capability configuration accepts sandbox, mcp, mail and access only')
  const dockerEnvironment = Object.fromEntries(['PATH', 'HOME', 'USERPROFILE', 'SystemRoot', 'TEMP', 'TMP', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH']
    .flatMap(key => environment[key] === undefined ? [] : [[key, environment[key]!]]))
  return {...(value.sandbox === undefined ? {} : {sandbox: value.sandbox as SandboxConfiguration}),
    ...(value.mcp === undefined ? {} : {mcp: value.mcp as MCPOptions}),
    ...(value.mail === undefined ? {} : {mail: value.mail as MailConfiguration[]}),
    ...(value.access === undefined ? {} : {access: readConnectionAccess(value.access)}), dockerEnvironment}
}
