import {record, immutable} from './protocol.ts'
import {isIcons, type Icon} from '../machine/icon.ts'

// What differs between an added agent's reviewed setup and this computer now.
// `review` marks a change the person confirms in Agents; the others are already
// in effect and are shown only as a quiet record.
export type HarnessChange = Readonly<{review: boolean} & (
  // The approved installation updated itself; `at` is when its file changed.
  | {kind: 'updated'; at: number}
  // The approved command now starts another installation (resolved files).
  | {kind: 'moved'; from: string; to: string}
  // Berry's own connector for this agent changed with Berry.
  | {kind: 'connection'}
  // Berry ships a newer conversation setup; `access` is what it would add.
  | {kind: 'setup'; access: readonly Readonly<{id: string; title: string}>[]})>
export type HarnessCandidateView = Readonly<{id: string; title: string; description: string; icons?: readonly Icon[]; location: string; path: string; installed?: string; pending?: boolean; changes?: readonly HarnessChange[]}>
export type HarnessSnapshot = Readonly<{contract: 'harnesses-v1'; observedAt: number | null; attemptedAt: number | null; scanning: boolean; candidates: readonly HarnessCandidateView[]; unavailable: readonly string[]; incomplete: boolean}>
export type HarnessReview = Readonly<{candidate: string; title: string; location: string; path: string; workspace: string; review: string; installation: string; permissions: readonly string[]; application: 'next-host-open' | 'new-instances'; operation?: 'add' | 'update';
  changes?: readonly HarnessChange[]; access?: readonly string[]; tools?: readonly Readonly<{id: string; title: string; description: string}>[] }>

export function readHarnesses(value: unknown): HarnessSnapshot {
  const data = record(value, 'installed-agent discovery')
  if (data.contract !== 'harnesses-v1' || typeof data.scanning !== 'boolean' || typeof data.incomplete !== 'boolean'
    || data.observedAt !== null && (!Number.isSafeInteger(data.observedAt) || (data.observedAt as number) < 0)
    || data.attemptedAt !== null && (!Number.isSafeInteger(data.attemptedAt) || (data.attemptedAt as number) < 0)
    || !strings(data.unavailable, 32) || !Array.isArray(data.candidates) || data.candidates.length > 512)
    throw new Error('Unsupported installed-agent discovery')
  for (const candidate of data.candidates) {
    const item = record(candidate, 'detected agent')
    if (!['id', 'title', 'description', 'location', 'path'].every(key => text(item[key])) || item.icons !== undefined && !isIcons(item.icons) || item.installed !== undefined && !text(item.installed)
      || item.pending !== undefined && typeof item.pending !== 'boolean'
      || item.changes !== undefined && !changes(item.changes)) throw new Error('Invalid detected agent')
  }
  return immutable(data) as HarnessSnapshot
}

export function readHarnessReview(value: unknown): HarnessReview {
  const data = record(value, 'detected-agent review')
  if (!['next-host-open', 'new-instances'].includes(String(data.application)) || !['candidate', 'title', 'location', 'path', 'workspace', 'review', 'installation'].every(key => text(data[key]))
    || !strings(data.permissions, 272) || data.operation !== undefined && !['add', 'update'].includes(String(data.operation))
    || data.changes !== undefined && !changes(data.changes)
    || data.access !== undefined && (!strings(data.access, 256) || new Set(data.access).size !== data.access.length)
    || data.tools !== undefined && (!Array.isArray(data.tools) || data.tools.length > 256 || data.tools.some(tool => {
      const item = record(tool, 'available agent tool'); return !text(item.id) || !text(item.title) || typeof item.description !== 'string' || item.description.length > 1024
    }))) throw new Error('Unsupported installed-agent activation')
  return immutable(data) as HarnessReview
}

function changes(value: unknown): value is readonly HarnessChange[] {
  return Array.isArray(value) && value.length <= 4 && value.every(change => {
    const item = record(change, 'agent change')
    if (typeof item.review !== 'boolean') return false
    if (item.kind === 'updated') return Number.isSafeInteger(item.at)
    if (item.kind === 'moved') return text(item.from) && text(item.to)
    if (item.kind === 'setup') return Array.isArray(item.access) && item.access.length <= 272
      && item.access.every(access => {const tool = record(access, 'agent access'); return text(tool.id) && text(tool.title)})
    return item.kind === 'connection'
  })
}

function text(value: unknown): value is string {return typeof value === 'string' && value.length > 0 && value.length <= 4096}
function strings(value: unknown, limit: number): value is readonly string[] {return Array.isArray(value) && value.length <= limit && value.every(text)}
