import type {RuntimeOperation} from '../runtime/control/client.ts'
import table from './routes.json' with {type: 'json'}
// Both language SDKs consume the listener's published mapping. A session ID
// occupies one URL segment, including IDs that contain slashes.
for (const route of Object.values(table)) Object.freeze(route)
export const routes = Object.freeze(table satisfies Record<RuntimeOperation, {method: string; path: string}>)
export type RouteId = keyof typeof routes
export type ObservationId = {[K in RouteId]: 'observation' extends keyof (typeof routes)[K] ? K : never}[RouteId]
type ManagementId = {[K in RouteId]: 'management' extends keyof (typeof routes)[K] ? K : never}[RouteId]
export function isManagement(id: string): id is ManagementId {
  const route = Object.hasOwn(routes, id) && routes[id as RouteId]
  return !!route && 'management' in route && route.management === true
}
// These operations can be served from the original retained journal even
// when this placement has released its writer.
export function isObservation(id: string): id is ObservationId {
  const route = Object.hasOwn(routes, id) && routes[id as RouteId]
  return !!route && 'observation' in route && route.observation === true
}
const paths = Object.entries(routes).map(([id, {method, path}]) =>
  ({id: id as RouteId, method, segments: path.split('/')}))

export function routePath(id: RouteId, session?: string): string {
  const path = routes[id].path
  if (!path.includes(':session')) return path
  if (!session) throw new Error('Session identity is required')
  return path.replace(':session', () => encodeURIComponent(session))
}

export function matchRoute(method: string, path: string): {id: RouteId; session: string; view?: string; search?: string} | undefined {
  if (path.includes('#')) return
  const query = path.indexOf('?'), parts = (query < 0 ? path : path.slice(0, query)).split('/')
  for (const route of paths) {
    if (route.segments.includes(':view')) {
      if (method === route.method && parts[1] === route.segments[1] && /^[a-f0-9]{64}$/.test(parts[2] ?? '') && parts.length >= 4)
        return {id: route.id, view: parts[2]!, session: ''}
      continue
    }
    if (route.method !== method || route.segments.length !== parts.length || query >= 0 && route.id !== 'audio' && route.id !== 'history.readFile' && route.id !== 'stopCurrentChildCall' && route.id !== 'streamSessionEvents') continue
    if (route.segments.every((segment, index) => segment === ':session' ? !!parts[index] : segment === parts[index])) {
      const index = route.segments.indexOf(':session')
      if (index < 0) return {id: route.id, session: ''}
      try {return {id: route.id, session: decodeURIComponent(parts[index]!), ...(query >= 0 && {search: path.slice(query + 1)})}}
      catch {return}
    }
  }
}

// An HTTP start receipt can transfer its original port attachment to a client.
export const sessionPortHeader = 'x-berry-port-token'
export function isPortOperation(id: string) {
  return id === 'streamSessionEvents' || id === 'writeSessionInput' || id === 'stopCurrentChildCall'
    || id === 'listSessionModels' || id === 'configureSession'
}
export function isPortToken(value: unknown): value is string {return typeof value === 'string' && /^ports\.[\w-]{43}$/.test(value)}

export const eventHeartbeatMs = 15000
export const transferIdleMs = 2 * eventHeartbeatMs

export function isSessionViewOperation(id: RouteId) {
  return isPortOperation(id) || id === 'readSession' || id === 'history.readEntries' || id === 'history.readValue' || id === 'history.readFile'
}


export type PackageRecord = Readonly<{
  name: string
  activeDigest: string
  updatedAt: number
}>

export type DeploymentRecord = Readonly<{
  id: number
  name: string
  digest: string
  createdAt: number
}>

export type PackageDetails = PackageRecord & Readonly<{
  description?: string
  main?: string
  entries: Readonly<Record<string, string>>
  dependencies?: Readonly<Record<string, string>>
  runner?: string
  ui?: string
}>
export type PackagePage = Readonly<{items: readonly PackageDetails[]; next: string | null}>
export type DeploymentPage = Readonly<{items: readonly (DeploymentRecord & {active: boolean})[]; next: number | null}>

// Mounted under the same prefix as session operations on every placement.
export const managementRoutes = {
  'packages.putBlob': ['POST', '/packages'],
  'packages.list': ['GET', '/packages'],
  'packages.get': ['GET', '/packages/:name'],
  'packages.deploy': ['PUT', '/packages/:name'],
  'packages.remove': ['DELETE', '/packages/:name'],
  'packages.history': ['GET', '/packages/:name/deployments'],
  'packages.deleteDeployment': ['DELETE', '/packages/:name/deployments/:deployment'],
  'packages.rollback': ['POST', '/packages/:name/rollback'],
  'connections.login': ['POST', '/providers/:name/login'],
  'connections.poll': ['GET', '/providers/:name/login'],
  'connections.cancel': ['DELETE', '/providers/:name/login'],
  'connections.list': ['GET', '/providers/:name/connections'],
  'connections.change': ['POST', '/providers/:name/connections'],
  'secrets.list': ['GET', '/secrets'],
  'secrets.set': ['PUT', '/secrets/:name'],
} as const

export type ManagementRoute = keyof typeof managementRoutes

export function managementPath(id: ManagementRoute, name?: string, deployment?: number) {
  return managementRoutes[id][1].replace(/:(name|deployment)/g, (_, key) => {
    const value = key === 'name' ? name : deployment
    if (value === undefined || value === '') throw new Error('Missing management path parameter ' + key)
    return encodeURIComponent(value)
  })
}

const managementPaths = Object.entries(managementRoutes).map(([id, [method, path]]) =>
  ({id: id as ManagementRoute, method, segments: path.split('/')}))

export function matchManagement(method: string, url: string) {
  const [pathname, search] = url.split('?', 2)
  const parts = pathname!.replace(/\/$/, '').split('/')
  for (const {id, method: verb, segments} of managementPaths) {
    if (verb !== method || parts.length !== segments.length) continue
    if (!segments.every((segment, index) => segment.startsWith(':') ? !!parts[index] : segment === parts[index])) continue
    let name = ''
    try {if (segments.includes(':name')) name = decodeURIComponent(parts[segments.indexOf(':name')]!)}
    catch {return}
    const deploymentId = Number(parts[segments.indexOf(':deployment')])
    if (segments.includes(':deployment') && (!Number.isSafeInteger(deploymentId) || deploymentId < 1)) return
    return {id, name, deploymentId, query: new URLSearchParams(search)}
  }
}
