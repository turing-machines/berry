import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {randomUUID} from 'node:crypto'
import {readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import type {DesktopSession} from '../windows/session.ts'
import {buildComposition} from '../../native/build.ts'
import {History} from '../../machine/history/history.ts'
import {State} from '../../machine/history/state.ts'
import {FileStore} from '../../adapters/stores/file.ts'
import {address, type Json} from '../../machine/memory/value.ts'
import type {Service} from '../../machine/services.ts'

export default async function run(session: DesktopSession) {
  await session.connectLocal()
  const {signal, expect} = session
  const reservation = createServer()
  await new Promise<void>(resolve => reservation.listen(0, '127.0.0.1', resolve))
  const port = (reservation.address() as {port: number}).port
  await new Promise<void>(resolve => reservation.close(() => resolve()))
  const permissions = ['machine.service.start']
  const source = `---
name: website
description: Start one ordinary private website.
language: javascript
input: {type: object}
output: {type: object}
tools: [machine.service.start]
---
export default (input, tools) => tools['machine.service.start'](input)`
  const root = (await session.api.prepare(await session.api.admit(buildComposition([{path: 'website.md', content: source}], 'website', [], permissions), signal), permissions, signal)).root
  const url = `http://127.0.0.1:${port}/`
  const execution = await session.api.invoke(root, 'website', 'website-restore', signal, {name: 'Restored website', command: process.execPath,
    args: ['-e', `require('node:http').createServer((q,r)=>{r.setHeader('content-type','text/html');r.end('<!doctype html><h1>Still my private website</h1>')}).listen(${port},'127.0.0.1')`], url, restore: true})
  const completed = await session.wait(() => session.api.inspect(execution, signal), value => !!value.outcome)
  assert.equal(completed.outcome!.status, 'completed', JSON.stringify(completed.outcome))
  const service = completed.outcome!.content as unknown as Service
  const services = async () => (await session.api.resource('services', signal) as {items: Service[]}).items
  const store = join(session.profile, 'machine', 'machine.sqlite')
  const owner = join(store + '.processes', address(service.id).slice(7)), identityPath = join(owner, 'owner.json'), journalPath = join(owner, 'journal.json')
  const identity = JSON.parse(await readFile(identityPath, 'utf8')), journal = await readFile(journalPath, 'utf8')
  assert.ok(identity.boot?.host && identity.boot?.boot, 'The actual packaged Windows launch captures its kernel boot identity')
  await expect(session.page.getByRole('button', {name: 'Switch to Restored website', exact: true})).toBeVisible()
  await session.page.getByRole('button', {name: 'Switch to Restored website', exact: true}).click()
  await expect(session.page.frameLocator('iframe[title="Restored website"]').getByRole('heading', {name: 'Still my private website'})).toBeVisible()
  await session.close()
  const retired = (port: number) => session.wait(async () => {
    try {await fetch(`http://127.0.0.1:${port}/`, {signal: AbortSignal.timeout(500)}); return false}
    catch {return true}
  }, Boolean)
  await retired(identity.port)
  const restoreIntent = async () => {
    const history = await History.open(new FileStore(store), () => assert.fail('Original machine required'))
    try {
      const state = new State(history), held = await state.get('machine.services', 'entries')
      await state.set('machine.services', 'entries', held.version, (held.value as unknown as Service[]).map(item => item.id === service.id
        ? {...item, status: 'running', desired: 'running'} : item) as unknown as Json)
    } finally {await history.close()}
  }
  await restoreIntent()
  // The former child was joined. Reconstruct only this disposable profile's
  // missing completion evidence; no user machine or OS is restarted.
  const previousBoot = randomUUID(), previous = JSON.stringify({...identity, boot: {...identity.boot, boot: previousBoot}})
  await writeFile(identityPath, previous); await writeFile(journalPath, journal)
  await session.launch(undefined, {credentials: false}); await session.attachLocal(false)
  const restored = await session.wait(services, items => items.find(item => item.id === service.id)?.status === 'running')
  assert.equal(restored.find(item => item.id === service.id)!.incarnation, 1)
  assert.match(await (await fetch(url, {signal})).text(), /Still my private website/)
  assert.equal(await readFile(identityPath, 'utf8'), previous)
  assert.equal(await readFile(journalPath, 'utf8'), journal)
  await session.page.getByRole('button', {name: 'Switch to Restored website', exact: true}).click()
  await expect(session.page.frameLocator('iframe[title="Restored website"]').getByRole('heading')).toBeVisible()
  await session.evidence.save('restored.png', await session.page.screenshot(), 'image/png')
  // A predecessor without boot evidence stays unknown until an explicit,
  // retained operator observation. Reconciliation itself cannot launch it.
  await session.close(); await restoreIntent()
  const currentOwner = join(store + '.processes', address(service.id + '/incarnation/1').slice(7))
  const {boot: _, ...predecessor} = JSON.parse(await readFile(join(currentOwner, 'owner.json'), 'utf8'))
  await retired(predecessor.port)
  const ended = JSON.parse(await readFile(join(currentOwner, 'journal.json'), 'utf8'))
  await writeFile(join(currentOwner, 'owner.json'), JSON.stringify(predecessor))
  await writeFile(join(currentOwner, 'journal.json'), JSON.stringify({...ended, finished: false, observation: {...ended.observation, state: 'running', exitCode: null}}))
  await session.launch(undefined, {credentials: false}); await session.attachLocal(false)
  await session.wait(services, items => items.find(item => item.id === service.id)?.status === 'unknown')
  await session.api.resource('services', signal, {action: 'reconcile', id: service.id, incarnation: 1, reason: 'Controlled predecessor: original process joined before its terminal receipt was removed'})
  assert.equal((await services()).find(item => item.id === service.id)!.status, 'stopped')
  await assert.rejects(fetch(url, {signal: AbortSignal.timeout(1000)}))
  await session.api.resource('services', signal, {action: 'resume', id: service.id})
  const resumed = (await services()).find(item => item.id === service.id)!
  assert.equal(resumed.incarnation, 2); assert.equal(resumed.status, 'running')
  assert.match(await (await fetch(url, {signal})).text(), /Still my private website/)
  await session.evidence.json('result', {bootRestored: true, originalReceipts: true, rendered: true, predecessorRefused: true,
    reconciledWithoutLaunch: true, explicitResume: true, id: service.id, incarnation: resumed.incarnation})
  await session.api.resource('services', signal, {id: service.id})
}
