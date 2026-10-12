import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { presentationFixture } from '../tests/fixtures/presentation.ts'
import { Host } from '../composition/host.ts'
import {buildComposition} from '../native/build.ts'
import {html} from '../tests/fixtures/presentation.ts'

const directory = mkdtempSync(join(tmpdir(), 'berry-presentation-ui-'))
console.log(`UI foundation acceptance: ${directory}`)
const fixture = await presentationFixture()
const published = await fixture.publish()
const interfaceRoot = await fixture.machine.prepare(buildComposition(fixture.sources, 'save', ['read_notes'], ["machine.state.read", "machine.state.write"], [],
  [{uri: 'file:///index.html', mimeType: 'text/html', blob: Buffer.from(html).toString('base64')}],
  [{name: 'notes', title: 'Packaged notes', fallback: 'Notes from an installed interface.', format: 'html', index: 'file:///index.html', entry: 'save', actions: fixture.configuration.actions.map(({root,...action})=>action)}]), ["machine.state.read", "machine.state.write"])
await fixture.machine.selectInstallation('notes', 0, interfaceRoot)
const {serveAssets} = await import(new URL('../clients/desktop/assets.mjs', import.meta.url).href)
const assets = await serveAssets(resolve('clients/app/dist'), 0)
const token = randomBytes(32).toString('hex')
const host = new Host(fixture.machine, {token, entry: fixture.entry, executionId: published.executionId, clientOrigin: assets.url,
  limits: {calls: 16, steps: 48, concurrency: 1, timeout: 30000}}, fixture.clock, [fixture.ui.resource])
try {
  const machine = await host.listen(), configuration = join(directory, 'configuration.json')
  writeFileSync(configuration, JSON.stringify({client: assets.url, machine, token, artifacts: directory}), {mode: 0o600})
  const child = spawn(process.execPath, ['clients/app/scripts/presentation.mjs', configuration], {stdio: 'inherit', timeout: 120000})
  const status = await new Promise<number | null>((resolve, reject) => {child.once('error', reject); child.once('exit', resolve)})
  assert.equal(status, 0)
  assert.deepEqual((await fixture.machine.state!.get('user', 'ui-notes')).value, ['from conversation', 'from page'])
  assert.equal(fixture.machine.executions.length, 5, 'One publisher, two saves and two reads; no rendering inference')
  console.log('PASS: shared UI in conversation and Resources, isolated HTML, lost acknowledgement/browser restart/new origin, durable notes, no inference')
} finally {await host.close(); await fixture.close(); await assets.close()}
