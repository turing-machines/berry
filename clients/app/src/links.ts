import {createContext, useContext} from 'react'
import type {ServiceView} from '../../../server/presentation.ts'
import type {Served} from './annotation.ts'
import {isObject} from '../../../utils/object.ts'

// A link in a message may lead to something this client presents itself, such
// as a site served on this machine. It then reads as that site's name and opens
// its view in Berry; every other link opens outside.
export type LinkDestination = Readonly<{title: string; open(): void}>
export type LinkResolver = (href: string) => LinkDestination | undefined

export const LinkDestinations = createContext<LinkResolver>(() => undefined)
export const useLinkDestination = (): LinkResolver => useContext(LinkDestinations)

const origin = (value: string) => {try {return new URL(value).origin} catch {return undefined}}

// The running service whose own address serves this link.
export function serviceAt(services: readonly ServiceView[], href: string): ServiceView | undefined {
  const target = origin(href)
  return target === undefined ? undefined
    : services.find(service => service.status === 'running' && !!service.observation?.url && origin(service.observation.url) === target)
}

// A path within the workspace, with `.` and `..` steps resolved.
const workspacePath = (...steps: readonly string[]) => {
  const parts: string[] = []
  for (const step of steps.flatMap(step => step.split('/'))) {
    if (step === '..') parts.pop()
    else if (step && step !== '.') parts.push(step)
  }
  return parts.join('/') || '.'
}

/** The workspace file a page of a service comes from: a process the workspace
 * runs serves its working directory's files at their paths; any other service
 * leaves it unknown, and says why. */
export function servedFile(services: readonly ServiceView[], href: string): Served | undefined {
  const service = serviceAt(services, href)
  if (!service) return undefined
  const configuration = service.configuration
  if (service.driver === 'process' && isObject(configuration)) {
    const path = decodeURIComponent(new URL(href).pathname)
    return {path: workspacePath(typeof configuration.cwd === 'string' ? configuration.cwd : '.', path) + (path.endsWith('/') && path !== '/' ? '/' : '')}
  }
  return {unknown: `The workspace file serving ${href} is not known: ${service.driver === 'http'
    ? 'its service serves an installed site, not a workspace directory' : 'its service names no workspace directory'}.`}
}
