import assert from 'node:assert/strict'
import type {DesktopSession} from '../windows/session.ts'
import {allAgents, history} from '../../tests/fixtures/client-navigation.ts'

// Only observation uses the direct API. Capturing, connecting, granting,
// installing, publishing and invoking all travel through the packaged client.
export default async function run(session: DesktopSession) {
  const {page, expect} = session
  await expect(page.getByRole('button', {name: 'Home', exact: true})).toBeVisible()
  const install = async (selector: string, names: string[]) => {
    await allAgents(page)
    await page.getByRole('button', {name: 'Install a bundle', exact: true}).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', {name: selector, exact: true}).click()
    for (const name of names) {
      const binding = name === 'vectors-embedding' ? 'localvectors-embedding' : name.replace('index.', 'notes.')
      await dialog.getByRole('button', {name: `Choose connection for ${name}`, exact: true}).click()
      await dialog.getByRole('textbox', {name: `Search connections for ${name}`, exact: true}).fill(binding)
      await dialog.getByRole('button', {name: new RegExp(' · ' + binding.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$')}).click()
      await expect(dialog.getByRole('button', {name: `Choose connection for ${name}`, exact: true})).toBeVisible()
      await dialog.getByRole('button', {name: `Choose connection for ${name}`, exact: true}).click()
    }
    const permissions = dialog.getByRole('checkbox')
    await expect.poll(() => permissions.count()).toBe(names.length)
    for (let index = 0; index < names.length; index++) {
      await expect(permissions.nth(index)).toBeEnabled()
      assert.equal(await permissions.nth(index).isChecked(), false, 'Connection choice never grants access')
      await permissions.nth(index).check()
    }
    await dialog.getByRole('button', {name: 'Review installation', exact: true}).click()
    await dialog.getByRole('button', {name: 'Install', exact: true}).click()
    await expect(dialog.getByRole('button', {name: 'Done', exact: true})).toBeVisible()
    await dialog.getByRole('button', {name: 'Done', exact: true}).click()
  }
  await install('berry/publish-recall@1', ['index.inspect', 'index.page', 'index.update'])
  await install('berry/index-semantic@2', ['index.inspect', 'index.page', 'index.update', 'vectors-embedding'])
  await install('berry/recall-semantic@2', ['index.inspect', 'index.search', 'vectors-embedding'])
  const preparations = await session.api.preparations(session.signal)
  assert.equal(preparations.filter(item => item.installation.connections).length, 3)
  for (const preparation of preparations) {
    assert.ok(!preparation.package?.agents, 'Callable libraries are not synthetic agents')
    assert.ok(preparation.installation.permissions.every(id => id.startsWith('notes.') || id === 'localvectors-embedding'))
  }
  const openCorpus = async () => {
    await history(page)
    await page.getByRole('button', {name: 'Tools', exact: true}).click()
    await page.getByRole('button', {name: 'Open Recall: memory', exact: true}).click()
    await expect(page.getByRole('button', {name: 'Browse saved passages', exact: true})).toBeEnabled()
  }
  const choose = async (name: string) => {
    await page.getByRole('button', {name: 'Load installed operations', exact: true}).click()
    await page.getByRole('button', {name, exact: true}).click()
  }
  const complete = async (entry: string) => {
    await expect(page.getByText(`${entry}: completed`, {exact: true})).toBeVisible({timeout: 45000})
    await page.getByRole('button', {name: 'Done with this result', exact: true}).click()
  }
  const originalText = 'Juniper station stores the amber emergency key inside locker seventeen.'
  await openCorpus()
  await choose('berry/publish-recall · publish_document')
  await page.getByRole('textbox', {name: 'Operation document', exact: true}).fill('client-note')
  await page.getByRole('textbox', {name: 'Operation revision', exact: true}).fill('note-v1')
  await page.getByRole('textbox', {name: 'Operation text', exact: true}).fill(originalText)
  const beforeClosedOpening = (await session.api.info(session.signal)).revision
  await page.evaluate(() => {
    const original = navigator.locks.request.bind(navigator.locks)
    const witness = {held: false, settled: false, release: () => {}, restore: () => {(navigator.locks as any).request = original}}
    ;(window as any).recallWriteWitness = witness
    ;(navigator.locks as any).request = async (name: string, ...args: any[]) => {
      if (name.includes('"retrieval"') && !witness.held) {
        witness.held = true
        await new Promise<void>(resolve => {witness.release = resolve})
        try {return await (original as any)(name, ...args)} finally {witness.settled = true}
      }
      return (original as any)(name, ...args)
    }
  })
  await page.getByRole('button', {name: 'Run selected operation', exact: true}).click()
  await expect.poll(() => page.evaluate(() => (window as any).recallWriteWitness.held)).toBe(true)
  await page.getByRole('button', {name: 'Close corpus', exact: true}).click()
  await page.evaluate(() => {const witness = (window as any).recallWriteWitness; witness.restore(); witness.release()})
  await expect.poll(() => page.evaluate(() => (window as any).recallWriteWitness.settled)).toBe(true)
  assert.equal((await session.api.info(session.signal)).revision, beforeClosedOpening, 'Closing before original-request retention prevents admission')
  await openCorpus()
  await choose('berry/publish-recall · publish_document')
  await page.getByRole('textbox', {name: 'Operation document', exact: true}).fill('client-note')
  await page.getByRole('textbox', {name: 'Operation revision', exact: true}).fill('note-v1')
  await page.getByRole('textbox', {name: 'Operation text', exact: true}).fill(originalText)
  await page.getByRole('button', {name: 'Run selected operation', exact: true}).click()
  await complete('publish_document')
  await expect(page.getByText('1 passages · 0 indexed · 1 awaiting indexing', {exact: true})).toBeVisible()
  await page.getByRole('textbox', {name: 'Search corpus', exact: true}).fill('amber')
  await page.getByRole('button', {name: 'Search by words', exact: true}).click()
  await expect(page.getByText(originalText, {exact: true})).toBeVisible()
  await session.evidence.save('published.png', await page.screenshot(), 'image/png')
  await choose('berry/index-semantic · index_semantic')
  await page.getByRole('button', {name: /^Use .+ space$/}).click()
  await page.getByRole('button', {name: 'Run selected operation', exact: true}).click()
  await complete('index_semantic')
  await expect(page.getByText('1 passages · 1 indexed · 0 awaiting indexing', {exact: true})).toBeVisible()
  await choose('berry/recall-semantic · recall_semantic')
  await page.getByRole('textbox', {name: 'Operation query', exact: true}).fill('Where is the emergency key?')
  let lost = false, acceptedId: string | undefined
  const openings: unknown[] = []
  await page.route('**/executions', async route => {
    if (route.request().method() !== 'POST') return route.continue()
    openings.push(route.request().postDataJSON())
    if (lost) return route.continue()
    const response = await route.fetch()
    assert.equal(response.ok(), true, 'The original request was accepted before response loss')
    const receipt = await response.json()
    acceptedId = receipt.executionId ?? receipt.id
    lost = true
    await route.abort('failed')
  })
  await page.getByRole('button', {name: 'Run selected operation', exact: true}).click()
  await expect(page.getByRole('button', {name: 'Resolve original request', exact: true})).toBeVisible()
  await page.getByRole('button', {name: 'Close corpus', exact: true}).click()
  await openCorpus()
  await page.getByRole('button', {name: 'Resolve original request', exact: true}).click()
  await expect(page.getByText('recall_semantic: completed', {exact: true})).toBeVisible({timeout: 45000})
  await expect(page.getByText(originalText, {exact: true})).toBeVisible()
  assert.ok(typeof acceptedId === 'string' && acceptedId.length > 0, 'The lost original response supplied an execution receipt')
  const operation = page.getByRole('button', {name: 'Done with this result', exact: true}).locator('..')
  // Passage details precede the operation's existing request/execution details.
  // Inspect the visible receipt instead of accepting the saved entry label alone.
  await operation.getByRole('button', {name: 'Technical details', exact: true}).last().click()
  await expect(operation.getByText(`Execution: ${acceptedId}`, {exact: false})).toBeVisible()
  assert.equal(openings.length, 2); assert.deepEqual(openings[0], openings[1])
  await page.unroute('**/executions')
  await session.evidence.save('semantic.png', await page.screenshot(), 'image/png')
  await page.getByRole('button', {name: 'Done with this result', exact: true}).click()
  await page.getByRole('button', {name: 'Close corpus', exact: true}).click()
  const before = (await session.api.info(session.signal)).revision
  await openCorpus()
  await page.getByRole('button', {name: 'Load installed operations', exact: true}).click()
  assert.equal((await session.api.info(session.signal)).revision, before, 'Reopening and observing do not invoke a model')
  await page.getByRole('button', {name: 'Browse saved passages', exact: true}).click()
  await page.getByRole('button', {name: 'Remove passage client-note:0', exact: true}).click()
  await expect(page.getByText('0 passages · 0 indexed · 0 awaiting indexing', {exact: true})).toBeVisible()
  await session.evidence.json('result', {published: true, indexed: true, semantic: true, retainedRequest: true, removed: true,
    closedBeforeAdmission: true, originalText, openings, ...(acceptedId ? {acceptedId} : {}), preparations})
}
