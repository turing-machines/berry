import {BrowserLogin} from './browser-login.ts'
import {chatGPTIssuer, chatGPTLogin} from '../adapters/models/openai/sign-in.ts'
import {timingSafeEqual} from 'node:crypto'
import type {IncomingMessage} from 'node:http'
import {agUI} from '../adapters/ag-ui/channel.ts'
import type {AudioResource} from '../adapters/realtime-audio/audio.ts'
import {runtimeSettings} from './runtime-operations.ts'
import {isModelKind} from '../runtime/models/kind.ts'
import {isDigest} from '../runtime/memory/reference.ts'
import type {Value} from '../runtime/memory/value.ts'
import {bearer, checkOrigin} from '../server/admission.ts'
import {http} from '../server/http.ts'
import type {RequestHandler, UpgradeHandler} from '../server/listener.ts'
import {PortAttachments, type PortAttachOptions, type SessionGrants} from '../server/port-attachments.ts'
import {audioUpgrade} from '../server/realtime-audio.ts'
import {body, HTTPError, queryArguments} from '../server/request.ts'
import {packageRunId, packageListId, packageReadId, packageHistoryId, packageDeployId, packageRollbackId, packageRemoveId} from './package-operations.ts'
import {isManagement, matchManagement, matchRoute, type ManagementRoute} from '../server/routes.ts'
import {hasKeys, isObject} from '../utils/object.ts'
import type {ConnectionChange} from '../server/provider-connections.ts'
import {type LocalModels, runtimeModelDestinations} from './local-models.ts'
import {ModelAccessRequired} from './models.ts'
import {ModelUnavailable} from './models.ts'
import type {OperatorCredentials} from './operator-credentials.ts'
import type {PackageStoreLimits} from './package-store.ts'
import type {RuntimeHost} from './runtime-host.ts'

export type RuntimeAccess = Readonly<{
  runtime: string
  scope: string
  token: string
  managementToken: string
  clientOrigin?: string
}>

const packageGrants: Partial<Record<ManagementRoute, string>> = {
  'packages.list': packageListId, 'packages.get': packageReadId, 'packages.history': packageHistoryId,
  'packages.putBlob': packageDeployId, 'packages.deploy': packageDeployId, 'packages.rollback': packageRollbackId,
  'packages.remove': packageRemoveId, 'packages.deleteDeployment': packageRemoveId,
}
function pageNumber(value: string | undefined) {
  if (value === undefined) return undefined
  const number = Number(value)
  if (!Number.isSafeInteger(number) || number < 1) throw new HTTPError(400, 'Expected a positive integer page argument')
  return number
}

function matches(value: string, expected: string) {
  const a = Buffer.from(value), b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

function hostModelRefusal(error: unknown): never {
  if (error instanceof ModelAccessRequired || error instanceof ModelUnavailable) {
    throw new HTTPError(error.cause ? 503 : 400, error.message, error.reason)
  }
  throw error
}

async function readRawBody(request: IncomingMessage, maxBytes: number): Promise<Uint8Array> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of request) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer)
    total += buf.byteLength
    if (total > maxBytes) throw new HTTPError(413, 'Request body exceeds package byte limit')
    chunks.push(buf)
  }
  return Buffer.concat(chunks)
}

export type LocalOperator = Readonly<{
  onCredentialsChanged?: (signal: AbortSignal) => Promise<void>
  openBrowser?: (url: string, signal: AbortSignal) => Promise<void>
  models: LocalModels
}>

export function runtimeServer(
  host: RuntimeHost,
  access: RuntimeAccess,
  limits: PackageStoreLimits,
  lifetime: AbortSignal,
  audio?: AudioResource,
  credentials?: OperatorCredentials,
  operator?: LocalOperator,
) {
  if (access.token === access.managementToken) throw new Error('Runtime management needs an independent credential')
  const signIn = new BrowserLogin<boolean>()
  lifetime.addEventListener('abort', () => signIn.cancel(), {once: true})
  const connect = (token: string) => matches(token, access.token)
    ? host.connect(access.scope, Number.MAX_SAFE_INTEGER) : undefined
  const hasGrant = (callerSession: string, operation: string, sig: AbortSignal, manage = false, grants?: SessionGrants) =>
    grants
      ? Promise.resolve(grants.permissions.has(operation) && (!manage || grants.manageSessions))
      : host.sessionHasGrant(callerSession, operation, sig, manage)
  const attachments = new PortAttachments(lifetime, async (callerSession, routeId, targetSession, sig, grants) => {
    if (targetSession === callerSession && !grants) return true
    if (routeId === 'listSessions' || routeId === 'readSession' || routeId === 'streamSessionEvents'
      || routeId === 'history.readEntries' || routeId === 'history.readValue' || routeId === 'history.readFile'
      || routeId === 'history.searchEntries' || routeId === 'listSessionModels') {
      return hasGrant(callerSession, 'session_list', sig, false, grants)
    }
    if (routeId === 'startSession') return hasGrant(callerSession, packageRunId, sig, true, grants)
    if (routeId === 'stopSession' || routeId === 'stopCurrentChildCall' || routeId === 'configureSession') {
      return hasGrant(callerSession, 'session_stop', sig, true, grants)
    }
    if (routeId === 'deleteSession') return hasGrant(callerSession, 'session_delete', sig, true, grants)
    if (routeId === 'renameSession') return hasGrant(callerSession, 'session_rename', sig, true, grants)
    if (routeId === 'writeSessionInput' || routeId === 'closeSessionInput' || routeId === 'openSessionView') {
      return hasGrant(callerSession, 'session_send', sig, true, grants)
    }
    return false
  })
  const sessions = http({
    connect,
    protocol: agUI,
    attachments,
    views: host.views,
    requestBytes: limits.maxArchiveBytes,
    ...(access.clientOrigin && {clientOrigin: access.clientOrigin}),
  })

  const handle: RequestHandler = async (request, response, port) => {
    try {
      lifetime.throwIfAborted()
      const method = request.method === 'OPTIONS' ? String(request.headers['access-control-request-method'] ?? '') : (request.method ?? '')
      const url = request.url ?? ''
      const route = matchRoute(method, url)
      const management = matchManagement(method, url)
      const setting = route && isManagement(route.id) ? runtimeSettings[route.id] : undefined
      if (!setting && !management) {
        return await sessions(request, response, port)
      }
      if (checkOrigin(request, response, port, url, access.clientOrigin, true)) return
      const credential = bearer(request)
      const portAttachment = attachments.get(credential)
      const signal = AbortSignal.any([lifetime, AbortSignal.timeout(30000)])
      if (!portAttachment && !matches(credential, access.managementToken)) {
        throw new HTTPError(403, 'Runtime management access is required')
      }
      if (portAttachment && setting) {
        if (!await hasGrant(portAttachment.session, setting.id, signal, setting.write, portAttachment.grants)) {
          throw new HTTPError(403, 'Session has no grant for ' + setting.id)
        }
      } else if (portAttachment && operator && (management?.id.startsWith('connections.') || management?.id === 'secrets.list' || management?.id === 'secrets.set')) {
        // Operator credentials belong to the local placement. A terminal must
        // already hold the session's runtime configuration management grant.
        const update = runtimeSettings.updateRuntimeConfig
        if (!await hasGrant(portAttachment.session, update.id, signal, update.write, portAttachment.grants)) {
          throw new HTTPError(403, 'Session has no grant for ' + update.id)
        }
      } else if (portAttachment) {
        const grant = management && packageGrants[management.id]
        if (!grant || !await hasGrant(portAttachment.session, grant, signal, method !== 'GET', portAttachment.grants)) throw new HTTPError(403, 'Runtime management access is outside this session grant')
      }

      let result: unknown
      if (management?.id === 'connections.login' || management?.id === 'connections.poll' || management?.id === 'connections.cancel') {
        const provider = operator?.models.connectionOptions(management.name)
        if (!credentials || !operator || provider?.login !== 'chatgpt') throw new HTTPError(400, 'This provider does not offer ChatGPT sign-in')
        if (management.id === 'connections.login') {
          const data = await body(request, 2048)
          if (!isObject(data) || typeof data.revision !== 'string' || data.id !== undefined && typeof data.id !== 'string') throw new HTTPError(400, 'Invalid sign-in request')
          const {id, revision} = data
          result = await signIn.start(chatGPTIssuer, signal, async (stop, show) => {
            await credentials.connections(provider.key, provider.destination, stop, async manager => {
              if ((await manager.list()).revision !== revision) throw new Error('Connections changed. Reopen the provider.')
              const prior = typeof id === 'string' ? await manager.account(id) : undefined
              const login = await chatGPTLogin(manager.vault.storeIdentity, prior)
              const cancel = () => login.close()
              stop.addEventListener('abort', cancel, {once: true})
              try {
                stop.throwIfAborted()
                show(login.url)
                void operator.openBrowser?.(login.url, stop).catch(() => {})
                const account = await login.authenticated
                stop.throwIfAborted()
                await manager.change({action: 'add', label: account.label}, revision, account, stop)
                await operator.onCredentialsChanged?.(stop)
              } finally {stop.removeEventListener('abort', cancel); login.close()}
            })
            return true
          })
        } else {
          const id = management.query.get('id')
          if (!id) throw new HTTPError(400, 'Missing sign-in identifier')
          result = management.id === 'connections.poll' ? signIn.status(id) : {cancelled: signIn.cancel(id)}
          if (!result) throw new HTTPError(404, 'Sign-in expired')
        }
      } else if (management?.id === 'connections.list' || management?.id === 'connections.change') {
        if (!credentials || !operator) throw new HTTPError(503, 'Provider connections are unavailable')
        const provider = operator.models.connectionOptions(management.name)
        const data = management.id === 'connections.change' ? await body(request, 32768) : undefined
        if (data !== undefined && (!isObject(data) || typeof data.revision !== 'string' || typeof data.action !== 'string'
          || !['add', 'replace', 'activate', 'rename', 'remove'].includes(data.action)
          || ['id', 'label', 'value'].some(key => data[key] !== undefined && typeof data[key] !== 'string'))) throw new HTTPError(400, 'Invalid connection change')
        const roster = await credentials.connections(provider.key, provider.destination, signal, async manager => {
          if (isObject(data)) {
            try {await manager.change(data as ConnectionChange, String(data.revision), undefined, signal)}
            catch (error) {throw new HTTPError(409, error instanceof Error ? error.message : 'Connection changed')}
            await operator.onCredentialsChanged?.(signal)
          }
          return manager.list()
        })
        const {providers: [source]} = await operator.models.catalog(signal, undefined, management.name)
        result = {...roster, connected: source!.connected, reason: source!.reason, keyUrl: provider.keyUrl, login: provider.login}
      } else if (management?.id === 'secrets.list') {
        const snapshot = credentials ? await credentials.list(signal) : {revision: '', entries: []}
        result = {revision: snapshot.revision, items: snapshot.entries}
      } else if (management?.id === 'secrets.set') {
        if (!credentials) throw new HTTPError(503, 'Runtime secret custody is unavailable')
        const data = await body(request, 16384)
        if (!isObject(data) || !hasKeys(data, ['value']) || (data.value !== null && typeof data.value !== 'string')) {
          throw new HTTPError(400, 'Expected a credential value or null')
        }
        await credentials.setEnvironment(management.name, data.value, signal, runtimeModelDestinations.get(management.name))
        await operator?.onCredentialsChanged?.(signal)
        result = {name: management.name}
      } else if (management) {
        const query = queryArguments(management.query.toString())
        if (management.id === 'packages.list') {
          result = await host.listPackageDetails({after: query.after ?? null, limit: pageNumber(query.limit) ?? 50}, signal)
        } else if (management.id === 'packages.get') {
          const details = await host.inspectPackage(management.name, signal)
          if (!details) throw new HTTPError(404, `Package not found: ${management.name}`)
          result = details
        } else if (management.id === 'packages.remove') {
          result = {name: management.name, removed: host.removePackage(management.name)}
        } else if (management.id === 'packages.history') {
          result = host.packageHistory(management.name, {before: pageNumber(query.before) ?? null, limit: pageNumber(query.limit) ?? 25})
        } else if (management.id === 'packages.deleteDeployment') {
          try {
            const deleted = host.deletePackageDeployment(management.name, management.deploymentId)
            result = {name: management.name, deploymentId: management.deploymentId, deleted}
          } catch (error) {
            throw new HTTPError(409, error instanceof Error ? error.message : 'Cannot delete deployment')
          }
        } else if (management.id === 'packages.rollback') {
          const data = await body(request, 4096)
          if (!isObject(data) || !Number.isSafeInteger(data.deploymentId) || Number(data.deploymentId) < 1) {
            throw new HTTPError(400, 'Expected { deploymentId }')
          }
          result = await host.rollback(management.name, Number(data.deploymentId), signal)
        } else if (management.id === 'packages.deploy') {
          try {
            if (String(request.headers['content-type']).includes('application/json')) {
              const data = await body(request, 8192)
              if (!isObject(data) || !isDigest(data.digest)) throw new HTTPError(400, 'Expected a package digest')
              result = await host.deploy(management.name, data.digest, signal)
            } else {
              result = await host.deploy(management.name, await readRawBody(request, limits.maxArchiveBytes), signal)
            }
          } catch (error) {
            throw error instanceof HTTPError ? error : new HTTPError(400, error instanceof Error ? error.message : 'Package deployment failed')
          }
        } else if (management.id === 'packages.putBlob') {
          const bytes = await readRawBody(request, limits.maxArchiveBytes)
          try {result = {sha256: (await host.store.put(bytes, signal)).sha256}}
          catch (error) {throw new HTTPError(400, error instanceof Error ? error.message : 'Invalid package archive')}
        }
      } else if (setting) {
        const id = route?.id
        const modelRequest = id === 'listModels' || id === 'setDefaultModel'
        const data = method === 'GET' ? {} : await body(request, modelRequest ? 4096 : 8192)
        if (!isObject(data)) throw new HTTPError(400, 'Expected a settings object')
        if (id === 'listModels' && data.view === 'preview') {
          if (!hasKeys(data, ['view', 'kind']) || !isModelKind(data.kind)) throw new HTTPError(400, 'Expected a model kind for preview')
          result = await host.previewModel(signal, data.kind)
        } else if (modelRequest) {
          const {view, ...args} = data
          const operation = runtimeSettings[id]
          const settings = await operation.run(host, operation.read(args as Value), signal)
          result = view === 'settings' ? settings : id === 'listModels' ? settings.models
            : settings.models[0]
        } else {
          result = await setting.run(host, setting.read(data as Value), signal)
        }
      } else {
        throw new HTTPError(404, 'Unknown management operation')
      }

      response.writeHead(200, {'content-type': 'application/json', 'cache-control': 'no-store'}).end(JSON.stringify(result))
    } catch (error) {hostModelRefusal(error)}
  }

  const realtime = audio && audioUpgrade(audio, connect, lifetime, access.clientOrigin)
  const upgrade: UpgradeHandler = async (request, socket, head, port) => {
    lifetime.throwIfAborted()
    const view = matchRoute('GET', request.url ?? '')?.view
    if (view) {
      const client = connect(bearer(request))
      if (!client) throw new HTTPError(403, 'Original session access is required')
      try {await host.views.upgrade(view, client, request, socket, head, port)}
      finally {client.dispose()}
    } else if (realtime) await realtime(request, socket, head, port)
    else throw new HTTPError(404, 'Unknown WebSocket operation')
  }

  const attachPorts = (session: string, workspace: Parameters<RuntimeHost['connect']>[2], options?: PortAttachOptions) => {
    const open = () => host.connect(access.scope, Number.MAX_SAFE_INTEGER, workspace)
    return attachments.attach(open, session, options)
  }
  const closePorts = (token: string) => attachments.close(token)
  return {handle, upgrade, attachPorts, closePorts}
}
