import {copyFile, writeFile} from 'node:fs/promises'
import {problemLayout} from '../adapters/http/problem-body.ts'
import {sessionPortHeader} from '../server/routes.ts'
import {defaultResponseBytes} from '../sdk/client/connection.ts'
import {defaultSearchLimit, historySearchOperation} from '../runtime/control/history-search.ts'
import {historyPageSchema} from '../runtime/control/history-page.ts'
import {admissionFields} from '../runtime/control/access.ts'
import {receiptSchema} from '../runtime/history/receipt.ts'
import {retryNoticeLayout} from '../runtime/control/call/notices.ts'
import {progressNoticeLayout} from '../runtime/control/call/notices.ts'
import {activityNoticeLayout} from '../runtime/control/call/notices.ts'
import {sessionObservationSchema} from '../runtime/control/session/summary.ts'
import {sessionPageSchema} from '../runtime/control/session-page.ts'
import {outcomeSchema} from '../runtime/control/outcome.ts'

// Project the runtime's record layouts for clients which cannot execute its
// schema compiler (Python and browsers with a restrictive script policy).
export function observationLayout() {
  const page = sessionPageSchema.properties, summary = page.items.items
  const {entries, next, revision} = historyPageSchema.properties
  const search = historySearchOperation.output.properties
  return {transport: {sessionPortHeader, defaultResponseBytes}, admission: Object.keys(admissionFields), receipt: {fields: receiptSchema.required, minRevision: receiptSchema.properties.revision.minimum},
    call: {fields: sessionObservationSchema.properties.call.required}, search: {fields: historySearchOperation.output.required, match: search.matches.items.required,
    coverage: search.coverage.items.required, excerptLength: search.matches.items.properties.excerpt.maxLength,
    defaultLimit: defaultSearchLimit}, session: {fields: summary.required, pageFields: sessionPageSchema.required, statuses: summary.properties.status.enum,
    minRevision: summary.properties.revision.minimum, minGeneration: summary.properties.generation.minimum,
    minTimestamp: summary.properties.createdAt.minimum, maxInteger: summary.properties.createdAt.maximum,
    limit: page.items.maxItems, cursorLength: page.next.anyOf[1].maxLength},
    outcome: {fields: outcomeSchema.required, statuses: outcomeSchema.properties.status.enum}, retry: retryNoticeLayout, progress: progressNoticeLayout, activity: activityNoticeLayout, problem: problemLayout,
    history: {fields: historyPageSchema.required, minRevision: revision.minimum, limit: entries.maxItems, cursorLength: next.anyOf[0].maxLength,
      records: Object.fromEntries(entries.items.oneOf.map(({required, properties}) => [properties.type.const, required]))}}
}

if (import.meta.main) {
  const target = new URL('../sdk/python/berry/observations.json', import.meta.url)
  if (process.argv[2] !== '--write') throw new Error('Use --write to regenerate SDK observation layouts')
  await copyFile(new URL('../server/routes.json', import.meta.url), new URL('routes.json', target))
  await writeFile(target, JSON.stringify(observationLayout(), null, 2) + '\n')
}
