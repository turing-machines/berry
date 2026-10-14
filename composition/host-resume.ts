import {address, type Json} from '../machine/memory/value.ts'
import {hasKeys, isObject} from '../utils/object.ts'
import type {HostStart, HostAnnouncement} from './run-host.ts'

export type HostResumePoint = Readonly<{machineId: string; wakeAt?: number; account?: NonNullable<HostAnnouncement['account']>}>
export const hostResumeKey = 'host-resume'

export function resumeFingerprint(source: string, start: Omit<HostStart, 'bundle'> & Partial<Pick<HostStart, 'bundle'>>): string {
  const {bundle: _bundle, token: _token, bind: _bind, clientOrigin: _origin, port: _port,
    components: {keyProtection, codePool: _code, ...components}, ...settings} = start
  return address({source, components, settings, protection: keyProtection?.id ?? null})
}

// This is only a scheduling hint at a validated durable head. Its account must
// be the one previously confirmed by the actual hosted account component.
export function resumePoint(saved: Readonly<{machineId: string; value: Json}> | undefined,
  fingerprint: string, account?: NonNullable<HostAnnouncement['account']>): HostResumePoint | undefined {
  const point = saved?.value
  if (!isObject(point) || !hasKeys(point, ['version', 'fingerprint', 'machineId'], ['wakeAt', 'account'])
    || point.version !== 1 || point.fingerprint !== fingerprint
    || typeof point.machineId !== 'string' || point.machineId !== saved!.machineId || !/^[a-zA-Z0-9-]{1,128}$/.test(point.machineId)
    || point.wakeAt !== undefined && (typeof point.wakeAt !== 'number' || !Number.isSafeInteger(point.wakeAt) || point.wakeAt < 0)) return
  if (account ? point.account === undefined || address(point.account) !== address(account) : point.account !== undefined) return
  return {machineId: point.machineId, ...(point.wakeAt === undefined ? {} : {wakeAt: point.wakeAt}), ...(account ? {account} : {})}
}
