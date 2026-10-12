import assert from 'node:assert/strict'
import {readFile, writeFile, mkdir} from 'node:fs/promises'
import {resolve, join} from 'node:path'
import {createRequire} from 'node:module'
import {inspectCardRevisit} from '../evals/journeys/feed-retention.ts'

const [readyPath, output] = process.argv.slice(2)
const ready = JSON.parse(await readFile(readyPath, 'utf8'))
assert.equal(ready.externalModelRequests, 0)
const {chromium} = createRequire(resolve('clients/app/package.json'))('@playwright/test')
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${ready.debugPort}`)
const page = browser.contexts()[0].pages().find(page => page.url() === ready.windowURL)
assert.ok(page)
await page.emulateMedia({colorScheme: null}); await page.bringToFront(); await mkdir(output)
const result = await inspectCardRevisit(page)
await writeFile(join(output, 'revisit.json'), JSON.stringify({artifact: ready.artifact, ...result}, null, 2))
await page.screenshot({path: join(output, 'revisit.png')})
console.log(JSON.stringify({...result, samples: result.samples.length, heights: [...new Set(result.samples.map(sample => sample.height))], leftOpen: true}))
process.exit(0)
