import type {ModelChoice, ModelPreview, ModelSettings} from '../../server/model-settings.ts'
import type {Connections, ConnectionChange} from '../../server/provider-connections.ts'
import {randomUUID} from 'node:crypto'
import {primaryCallId} from '../../runtime/control/call/id.ts'
import type {PortObservation} from '../../runtime/control/session/output.ts'
import type {Receipt} from '../../runtime/history/receipt.ts'
import type {Value} from '../../runtime/memory/value.ts'
import type {SessionConfiguration, SessionConfigureRequest, SessionEvent, SessionModelsView} from '../../server/protocol.ts'
import {managementPath, managementRoutes, routePath, routes, type DeploymentPage, type DeploymentRecord, type ManagementRoute, type PackageDetails, type PackagePage} from '../../server/routes.ts'
import {Berry} from '../client/api.ts'

export type RuntimeSecretSummary = Readonly<{name: string; uses: readonly string[]; hint: string; origin?: string}>

export type TerminalSession = Readonly<{
  id: string
  shortId: string
  primaryCall: string
  api: Berry
  signal: AbortSignal
  send(value: Value, timeoutMs?: number): Promise<Receipt>
  stream(options?: PortObservation): AsyncIterable<SessionEvent>
  interrupt(callId?: string, timeoutMs?: number): Promise<void>
  listModels(timeoutMs?: number): Promise<SessionModelsView>
  configure(update: SessionConfigureRequest, timeoutMs?: number): Promise<SessionConfiguration>
  listPackages(limit?: number, after?: string, signal?: AbortSignal): Promise<PackagePage>
  readPackage(name: string, signal?: AbortSignal): Promise<PackageDetails>
  listPackageDeployments(name: string, limit?: number, before?: number, signal?: AbortSignal): Promise<DeploymentPage>
  deletePackageDeployment(name: string, deploymentId: number, signal?: AbortSignal): Promise<{name: string; deploymentId: number; deleted: boolean}>
  rollbackPackage(name: string, deploymentId: number, signal?: AbortSignal): Promise<DeploymentRecord>
  removePackage(name: string, signal?: AbortSignal): Promise<{name: string; removed: boolean}>
  readRuntimeConfig(signal?: AbortSignal): Promise<{revision: number; config: Value}>
  updateRuntimeConfig(expected: number, config: Value, signal?: AbortSignal): Promise<{revision: number; config: Value}>
  previewGenerationModel(signal?: AbortSignal): Promise<ModelPreview>
  listRuntimeModels(filter?: {kind?: string; provider?: string}, signal?: AbortSignal): Promise<ModelSettings>
  selectRuntimeModel(choice: ModelChoice, signal?: AbortSignal): Promise<ModelSettings>
  providerLogin(provider: string, revision: string, id?: string, signal?: AbortSignal): Promise<{loginId: string; url: string}>
  providerLoginStatus(provider: string, id: string, signal?: AbortSignal): Promise<{status: string; error?: string}>
  providerLoginCancel(provider: string, id: string): Promise<{cancelled: boolean}>
  providerConnections(provider: string, signal?: AbortSignal): Promise<Connections>
  changeConnection(provider: string, revision: string, change: ConnectionChange, signal?: AbortSignal): Promise<Connections>
  listSecrets(signal?: AbortSignal): Promise<{revision: string; items: readonly RuntimeSecretSummary[]}>
  setSecret(name: string, value: string | null, signal?: AbortSignal): Promise<{name: string}>
  dispose(): void
}>

// Host-launched terminal presentations receive scoped runtime coordinates in
// their environment, mirroring browserSession() for web presentations.
export function terminalSession(env: Readonly<Record<string, string | undefined>> = process.env): TerminalSession {
  const url = env.BERRY_SESSION_API_URL || env.BERRY_RUNTIME_URL
  const token = env.BERRY_SERVER_TOKEN
  const id = env.BERRY_SESSION_ID
  if (!url || !token || !id) throw new Error('Terminal session coordinates are unavailable in this environment')
  const api = new Berry({url, token})
  const lifetime = new AbortController()
  const primaryCall = primaryCallId(id)
  const shortId = id.replace(/^sha256:/, '').slice(0, 12)
  let sending: Promise<unknown> = Promise.resolve()
  const base = url.replace(/\/+$/, '')

  async function control<T>(method: string, path: string, payload?: unknown, signal?: AbortSignal, timeoutMs = 15000): Promise<T> {
    const stop = AbortSignal.any([lifetime.signal, ...(signal ? [signal] : []), AbortSignal.timeout(timeoutMs)])
    const response = await fetch(base + path, {
      method, redirect: 'error', signal: stop,
      headers: {
        authorization: 'Bearer ' + token,
        accept: 'application/json',
        ...(payload !== undefined && {'content-type': 'application/json'}),
      },
      ...(payload !== undefined && {body: JSON.stringify(payload)}),
    })
    if (!response.ok) {
      let message = 'Runtime request failed (HTTP ' + response.status + ')'
      try {
        const body = await response.json() as {error?: {message?: string} | string; message?: string}
        if (typeof body?.message === 'string') message = body.message
        else if (typeof body?.error === 'string') message = body.error
        else if (typeof body?.error?.message === 'string') message = body.error.message
      } catch {}
      throw new Error(message)
    }
    return await response.json() as T
  }

  function manage<T>(id: ManagementRoute, name: string | undefined, signal: AbortSignal | undefined, options?: {deployment?: number; query?: URLSearchParams; body?: unknown}) {
    const path = managementPath(id, name, options?.deployment)
    return control<T>(managementRoutes[id][0], options?.query ? path + '?' + options.query : path, options?.body, signal)
  }

  return Object.freeze({
    id,
    shortId,
    primaryCall,
    api,
    signal: lifetime.signal,
    send(value: Value, timeoutMs = 60000): Promise<Receipt> {
      const requestId = randomUUID()
      const delivery = sending.catch(() => {}).then(() => api.writeSessionInput(id, {value, requestId},
        AbortSignal.any([lifetime.signal, AbortSignal.timeout(timeoutMs)])).catch(error => {
        throw new Error('Input could not be confirmed (request ' + requestId + '): '
          + (error instanceof Error ? error.message : String(error)), {cause: error})
      }))
      sending = delivery
      return delivery
    },
    stream(options: PortObservation = {includeInput: true}): AsyncIterable<SessionEvent> {
      return api.streamSessionEvents(id, options, lifetime.signal)
    },
    interrupt(callId?: string, timeoutMs = 5000): Promise<void> {
      return api.stopCurrentChildCall(id, callId, AbortSignal.any([lifetime.signal, AbortSignal.timeout(timeoutMs)]))
    },
    listModels(timeoutMs = 15000): Promise<SessionModelsView> {
      return api.listSessionModels(id, AbortSignal.any([lifetime.signal, AbortSignal.timeout(timeoutMs)]))
    },
    configure(update: SessionConfigureRequest, timeoutMs = 15000): Promise<SessionConfiguration> {
      return api.configureSession(id, update, AbortSignal.any([lifetime.signal, AbortSignal.timeout(timeoutMs)]))
    },
    listPackages(limit = 100, after?: string, signal?: AbortSignal) {
      const query = new URLSearchParams({limit: String(limit), ...(after ? {after} : {})})
      return manage<PackagePage>('packages.list', undefined, signal, {query})
    },
    readPackage(name: string, signal?: AbortSignal) {
      return manage<PackageDetails>('packages.get', name, signal)
    },
    listPackageDeployments(name: string, limit = 25, before?: number, signal?: AbortSignal) {
      const query = new URLSearchParams({limit: String(limit), ...(before !== undefined ? {before: String(before)} : {})})
      return manage<DeploymentPage>('packages.history', name, signal, {query})
    },
    deletePackageDeployment(name: string, deploymentId: number, signal?: AbortSignal) {
      return manage<{name: string; deploymentId: number; deleted: boolean}>('packages.deleteDeployment', name, signal, {deployment: deploymentId})
    },
    rollbackPackage(name: string, deploymentId: number, signal?: AbortSignal) {
      return manage<DeploymentRecord>('packages.rollback', name, signal, {body: {deploymentId}})
    },
    removePackage(name: string, signal?: AbortSignal) {
      return manage<{name: string; removed: boolean}>('packages.remove', name, signal)
    },
    readRuntimeConfig(signal?: AbortSignal) {
      return control<{revision: number; config: Value}>(routes.readRuntimeConfig.method, routePath('readRuntimeConfig'), undefined, signal)
    },
    updateRuntimeConfig(expected: number, config: Value, signal?: AbortSignal) {
      return control<{revision: number; config: Value}>(routes.updateRuntimeConfig.method, routePath('updateRuntimeConfig'), {expected, config}, signal)
    },
    previewGenerationModel(signal?: AbortSignal) {
      return control<ModelPreview>(routes.listModels.method, routePath('listModels'), {view: 'preview', kind: 'generation'}, signal)
    },
    listRuntimeModels(filter?: {kind?: string; provider?: string}, signal?: AbortSignal) {
      return control<ModelSettings>(routes.listModels.method, routePath('listModels'), {view: 'settings', ...filter}, signal)
    },
    selectRuntimeModel(choice: ModelChoice, signal?: AbortSignal) {
      return control<ModelSettings>(routes.setDefaultModel.method, routePath('setDefaultModel'), {view: 'settings', ...choice}, signal)
    },
    providerLogin(provider, revision, id, signal) {
      return manage('connections.login', provider, signal, {body: {revision, ...(id && {id})}})
    },
    providerLoginStatus(provider, id, signal) {
      return manage('connections.poll', provider, signal, {query: new URLSearchParams({id})})
    },
    providerLoginCancel(provider, id) {
      return manage('connections.cancel', provider, undefined, {query: new URLSearchParams({id})})
    },
    providerConnections(provider, signal) {
      return manage<Connections>('connections.list', provider, signal)
    },
    changeConnection(provider, revision, change, signal) {
      return manage<Connections>('connections.change', provider, signal, {body: {revision, ...change}})
    },
    listSecrets(signal?: AbortSignal) {
      return manage<{revision: string; items: readonly RuntimeSecretSummary[]}>('secrets.list', undefined, signal)
    },
    setSecret(name: string, value: string | null, signal?: AbortSignal) {
      return manage<{name: string}>('secrets.set', name, signal, {body: {value}})
    },
    dispose(): void {
      lifetime.abort()
      api.dispose()
    },
  })
}
