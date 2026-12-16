import {valueOf} from './tools.ts'
export const findingsKey = 'findings'
export const sourcesKey = 'sources'
// A finding keeps its append position across concurrent saves inside the
// question's kernel-scoped State namespace.
export const findingId = index => 'finding-' + (index + 1)

// Atomic compare-and-swap via state_cas returns the live entry on mismatch
// without redundant state_read round-trips or error-string parsing.
export async function updateList(ctx, key, change) {
  let entry = await valueOf(ctx.call('state_read', {key}))
  for (;;) {
    const existing = entry.value ?? []
    const {items, result} = change(existing)
    if (items === existing) return result
    const reply = await valueOf(ctx.call('state_cas', {key, expectedVersion: entry.version, value: items}))
    if (reply.committed) return result
    entry = reply.entry
  }
}
