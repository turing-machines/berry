import {createContext, useContext} from 'react'
import type {ServiceView} from '../../../server/presentation.ts'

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
