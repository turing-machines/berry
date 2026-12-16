import {Content} from '../../runtime/memory/content.ts'
import type {Write} from '../../runtime/history/store.ts'

// Bound one storage batch independently of a host's session policy. Even a
// full SQLite frame-key selection binds two parameters per entry.
export const maxBatchEntries = 4096

// Evaluate these predicates against the heads locked by the physical writer.
export function advanceJournal(commit: Pick<Write, 'generation' | 'expected' | 'claim' | 'base'>, previous: number, owner: number) {
  if (commit.expected !== null && commit.expected !== previous) throw new Error('Journal revision conflict')
  if (commit.generation !== owner) throw new Error('Activation generation conflict')
  if (commit.base) {
    if (previous || owner || !commit.claim || commit.expected !== 0) throw new Error('A branch requires a new journal')
    previous = commit.base.revision
  }
  if (previous === Number.MAX_SAFE_INTEGER || commit.claim && owner === Number.MAX_SAFE_INTEGER) throw new Error('Journal identities are exhausted')
  return {revision: previous + 1, generation: owner + Number(commit.claim)}
}

export function advanceNamespace(expected: number | null, version: number) {
  if (expected !== null && expected !== version) throw new Error('State namespace revision conflict')
  if (version === Number.MAX_SAFE_INTEGER) throw new Error('State revisions are exhausted')
  return version + 1
}

export function storedContent(ref: unknown, json: unknown, limit: number): Content {
  if (typeof json !== 'string') throw new Error('Stored content is unavailable or exceeds byte limit')
  const content = new Content(JSON.parse(json), limit)
  if (content.ref !== ref) throw new Error('Stored content identity mismatch')
  return content
}
