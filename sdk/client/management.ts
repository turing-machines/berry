import type {ModelChoice, ModelPreview, ModelSettings} from '../../server/model-settings.ts'
import type {Connections, ConnectionChange} from '../../server/provider-connections.ts'
import {managementPath, managementRoutes, routes, type DeploymentPage, type DeploymentRecord, type ManagementRoute, type PackageDetails, type PackagePage} from '../../server/routes.ts'
import {connection} from './connection.ts'
import type {Value} from '../../runtime/memory/value.ts'
import {boundedResponse} from '../../adapters/http/bounded-response.ts'
import {responseFailure, transportFailure} from '../../adapters/http/problem.ts'

export type RuntimeSecretSummary = Readonly<{name: string; uses: readonly string[]; hint: string; origin?: string}>

export type Management = Readonly<{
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
}>

type ManagementMethod = ManagementRoute | 'listModels' | 'setDefaultModel' | 'readRuntimeConfig' | 'updateRuntimeConfig'
function managementRoute(id: ManagementMethod, name?: string, deployment?: number) {
  if (id === 'readRuntimeConfig' || id === 'updateRuntimeConfig') return {...routes[id], maximum: 8192}
  if (id === 'listModels' || id === 'setDefaultModel') return {...routes[id], maximum: 524288}
  return {path: managementPath(id, name, deployment), method: managementRoutes[id][0], maximum: 524288}
}
export function directManagement(direct: string, token: string, signal: AbortSignal) {
  const target = connection({url: direct, token})
  return async (id: ManagementMethod, name?: string, body?: unknown, options?: {signal?: AbortSignal | undefined; query?: URLSearchParams; deployment?: number}): Promise<unknown> => {
    const route = managementRoute(id, name, options?.deployment)
    const lifetime = AbortSignal.any([signal, ...(options?.signal ? [options.signal] : []), AbortSignal.timeout(30000)])
    const transport = (error: unknown): never => {
      signal.throwIfAborted()
      throw transportFailure(lifetime.reason ?? error, 'runtime')
    }
    const response = await fetch(target.url + route.path + (options?.query ? '?' + options.query : ''), {method: route.method, signal: lifetime, redirect: 'error', cache: 'no-store',
      headers: {authorization: 'Bearer ' + token, ...body === undefined ? {} : {'content-type': body instanceof Uint8Array ? 'application/gzip' : 'application/json'}},
      ...body === undefined ? {} : {body: body instanceof Uint8Array ? Buffer.from(body) : JSON.stringify(body)}}).catch(transport)
    if (!response.ok) throw await responseFailure('runtime', response)
    const text = await boundedResponse(response, route.maximum, 'Response exceeds its published limit').text().catch(transport)
    try {return text ? JSON.parse(text) as unknown : null}
    catch {throw new Error('Invalid JSON response')}
  }
}

export function managementClient(request: ReturnType<typeof directManagement>): Management {
  function manage<T>(id: ManagementMethod, name: string | undefined, signal: AbortSignal | undefined, options?: {deployment?: number; query?: URLSearchParams; body?: unknown}) {
    return request(id, name, options?.body, {signal, ...options}) as Promise<T>
  }

  return {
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
      return manage('readRuntimeConfig', undefined, signal)
    },
    updateRuntimeConfig(expected: number, config: Value, signal?: AbortSignal) {
      return manage('updateRuntimeConfig', undefined, signal, {body: {expected, config}})
    },
    previewGenerationModel(signal?: AbortSignal) {
      return manage<ModelPreview>('listModels', undefined, signal, {body: {view: 'preview', kind: 'generation'}})
    },
    listRuntimeModels(filter?: {kind?: string; provider?: string}, signal?: AbortSignal) {
      return manage<ModelSettings>('listModels', undefined, signal, {body: {view: 'settings', ...filter}})
    },
    selectRuntimeModel(choice: ModelChoice, signal?: AbortSignal) {
      return manage<ModelSettings>('setDefaultModel', undefined, signal, {body: {view: 'settings', ...choice}})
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
  }
}
