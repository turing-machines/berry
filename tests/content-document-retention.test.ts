import {test} from 'node:test'
import {documentRetention} from '../evals/fixtures/document-retention.ts'
import {testLog} from './diagnostics.ts'

for (const nested of [false, true]) test(`late Tool documentation is retained with its preparation (${nested ? 'graph' : 'plain catalog'})`, async () => {
  await documentRetention(nested, path => import(new URL('../' + path, import.meta.url).href), testLog())
})
