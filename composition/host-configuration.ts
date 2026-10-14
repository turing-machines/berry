import {readFileSync} from 'node:fs'
import {parseYaml} from '../utils/yaml.ts'
import {isObject} from '../utils/object.ts'
import type {SandboxConfiguration} from '../components/sandbox/contract.ts'
import {readConnectionAccess} from './connection-access.ts'

export function hostConfiguration(environment: Readonly<Record<string, string | undefined>>) {
  const workspaceIdentity = environment.BERRY_WORKSPACE_IDENTITY
  if (workspaceIdentity !== undefined && (workspaceIdentity.length !== 71 || !/^sha256:[a-f0-9]{64}$/.test(workspaceIdentity))) throw new Error('Invalid host workspace identity')
  const path = environment.BERRY_HOST_CONFIG
  const value = path ? parseYaml(readFileSync(path, 'utf8'), 'Invalid host capability configuration') : {}
  if (!isObject(value) || Object.keys(value).some(key => !['sandbox', 'access'].includes(key))) throw new Error('Host constraints accept sandbox and access only. Configure installed packages in the machine packages list.')
  const dockerEnvironment = Object.fromEntries(['PATH', 'HOME', 'USERPROFILE', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH']
    .flatMap(key => environment[key] === undefined ? [] : [[key, environment[key]!]]))
  return {...(workspaceIdentity === undefined ? {} : {workspaceIdentity}),
    ...(value.sandbox === undefined ? {} : {sandbox: value.sandbox as SandboxConfiguration}),
    ...(value.access === undefined ? {} : {access: readConnectionAccess(value.access)}), dockerEnvironment}
}
