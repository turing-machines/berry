import {address, name} from '../../history/name.ts'
import {PermissionDenied, Permissions} from '../../permissions/permissions.ts'
import {schedulingWeight} from '../../scheduler/run-queue.ts'
import type {Access} from '../access.ts'

type Grant = Pick<Access, 'scope' | 'creator' | 'deadline' | 'permissions' | 'sendTo' | 'weight' | 'manageSessions'>

// Admission and checkpoint inspection decode the same authority before an
// executor can use it. The journal records the exact granted destinations.
export class SessionAuthority {
  readonly value: Grant
  readonly permissions: Permissions

  static scope(scope: string | undefined): string {
    if (!scope) throw new PermissionDenied('Session has no delegated observation scope')
    return scope
  }

  constructor(access: Grant, byteLimit: number) {
    if (!Number.isSafeInteger(access.deadline)) throw new Error('Invalid session deadline')
    if (access.sendTo !== undefined && !Array.isArray(access.sendTo)) throw new Error('Invalid session delivery grant')
    if (access.manageSessions !== undefined && access.manageSessions !== true) throw new Error('Invalid session management grant')
    this.permissions = new Permissions(access.permissions, byteLimit)
    this.value = Object.freeze({deadline: access.deadline, permissions: this.permissions.bindings,
      ...(access.scope === undefined ? {} : {scope: name(access.scope)}),
      ...(access.creator === undefined ? {} : {creator: address(access.creator)}),
      ...(access.sendTo === undefined ? {} : {sendTo: Object.freeze(access.sendTo.map(name))}),
      ...(access.weight === undefined ? {} : {weight: schedulingWeight(access.weight)}),
      ...(access.manageSessions ? {manageSessions: true as const} : {})})
    Object.freeze(this)
  }

  withPermissions(extra: readonly string[], byteLimit: number): SessionAuthority {
    const merged = [...new Set([...this.permissions.bindings, ...extra])]
    if (merged.length === this.permissions.bindings.length) return this
    return new SessionAuthority({...this.value, permissions: merged}, byteLimit)
  }
}
