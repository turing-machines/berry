import {PermissionDenied} from '../permissions/permissions.ts'
import type {Content} from '../memory/content.ts'
import {isObject} from '../../utils/object.ts'
import type {Call, CallView} from './call/call.ts'

export const threadExposure = {enum: ['output', 'duplex']} as const
export type ThreadExposure = typeof threadExposure.enum[number]
export type ThreadRecord = Readonly<{parent: string | null; call: string; expose?: ThreadExposure}>

export function savedThread({value}: Content): ThreadRecord {
  if (!isObject(value) || typeof value.call !== 'string' || value.parent !== null && typeof value.parent !== 'string'
    || value.expose !== undefined && !threadExposure.enum.some(mode => mode === value.expose))
    throw new Error('Invalid retained thread')
  return value as ThreadRecord
}

export type ThreadView = Readonly<{id: string; parent: string | null; call: CallView}>

export class Thread {
  readonly record: ThreadRecord
  readonly root: Call

  static identify(session: string, sequence: number): string {return `${session}/thread/${sequence}`}

  static primaryId(session: string): string {return Thread.identify(session, 1)}

  static primarySession(id: string): string | undefined {
    const suffix = Thread.primaryId('')
    if (id.endsWith(suffix)) return id.slice(0, -suffix.length)
  }

  static input(record?: ThreadRecord): string {
    if (record?.expose !== 'duplex') throw new PermissionDenied('This thread has no published input')
    return record.call
  }

  constructor(parent: string | null, call: Call, expose?: ThreadExposure) {
    this.record = Object.freeze({parent, call: call.id, ...(expose && {expose})})
    this.root = call
    Object.freeze(this)
  }

  get view(): ThreadView {
    return Object.freeze({id: this.root.threadId, parent: this.record.parent, call: this.root.view})
  }
}
