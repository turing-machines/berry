import assert from 'node:assert/strict'
import type {DesktopSession} from '../windows/session.ts'
import {settings} from '../../tests/fixtures/client-navigation.ts'
import type {ComponentSnapshot} from '../../machine/components.ts'
import type {SecretsSnapshot} from '../../machine/secrets.ts'

export default async function run(session: DesktopSession) {
  await session.connectLocal()
  // Home needs a configured model binding even when the journey sends no input.
  // An unusable fixture key admits that binding without borrowing credentials.
  const components = await session.api.resource('components', session.signal) as ComponentSnapshot
  const secrets = await session.api.resource('secrets', session.signal) as SecretsSnapshot
  const vault = secrets.stores.find(item => item.id === 'vault')!, router = components.selections.find(item => item.id === 'openrouter')!
  await session.api.resource('secrets', session.signal, {action: 'create', store: vault.id, identity: vault.identity, revision: vault.revision,
    name: 'reset-presentation', value: 'unused-controlled-reset-key', uses: ['model:openrouter'], hint: 'Unused reset UI witness'})
  await session.api.resource('components', session.signal, {id: router.id, version: router.version,
    selection: {package: router.selection!.package.id, revision: router.selection!.package.revision, enabled: true, configuration: {secret: 'reset-presentation'}}})
  await session.close(); await session.launch(undefined, {credentials: false}); await session.attachLocal()
  const {page, expect, signal} = session
  const original = await session.api.info(signal)
  const missingResources: string[] = []
  page.on('response', response => {
    const path = new URL(response.url()).pathname
    if (response.status() === 404 && /^\/resources\/(services|schedules|notifications)$/.test(path)) missingResources.push(path)
  })
  const composer = page.getByRole('textbox', {name: 'Message', exact: true})
  await expect(composer).toBeEditable()
  await composer.fill('Reset presentation witness draft')
  await settings(page)
  const advanced = page.getByRole('button', {name: 'Advanced settings', exact: true})
  await advanced.click()
  await page.getByRole('button', {name: 'Connection details', exact: true}).click()
  await page.getByRole('button', {name: 'Reset machine', exact: true}).click()
  const geometries = []
  for (const width of [1180, 390]) {
    await page.setViewportSize({width, height: 600})
    const panels = await page.getByTestId('details-content').evaluateAll(nodes => nodes.map(node => {
      const style = getComputedStyle(node), bounds = node.getBoundingClientRect()
      return {label: node.getAttribute('aria-label'), overflowY: style.overflowY, overflowX: style.overflowX,
        height: node.clientHeight, contentHeight: node.scrollHeight, width: node.clientWidth, contentWidth: node.scrollWidth,
        left: bounds.left, right: bounds.right}
    }))
    assert.ok(panels.length >= 3, 'Settings sections and nested details share one group owner')
    for (const panel of panels) {
      assert.ok(!['auto', 'scroll'].includes(panel.overflowY), 'Disclosure cannot own vertical scrolling')
      assert.ok(!['auto', 'scroll'].includes(panel.overflowX), 'Disclosure cannot own horizontal scrolling')
      assert.ok(panel.contentHeight <= panel.height + 1, 'Expanded content cannot be clipped')
      assert.ok(panel.contentWidth <= panel.width + 1, 'Expanded content wraps within its group')
    }
    geometries.push({width, panels})
    await page.getByRole('button', {name: 'Erase and restart', exact: true}).scrollIntoViewIfNeeded()
    await session.evidence.save(`expanded-${width}.png`, await page.screenshot(), 'image/png')
  }
  await page.getByRole('button', {name: 'Cancel reset', exact: true}).click()
  assert.equal((await session.api.info(signal)).generation, original.generation)
  await page.setViewportSize({width: 1180, height: 900})
  let posts = 0
  const resetURL = session.api.url + '/reset'
  const screen = async () => {
    await expect(page.getByRole('progressbar', {name: 'Resetting machine…', exact: true})).toBeVisible()
    await expect(page.getByText('Resetting machine…', {exact: true})).toBeVisible()
    await expect(page.getByLabel('Berry', {exact: true})).toBeVisible()
    await expect(page.getByTestId('taskbar')).toHaveCount(0)
    await expect(page.getByRole('button', {name: 'Erase and restart', exact: true})).toHaveCount(0)
    const logo = await page.getByLabel('Berry', {exact: true}).boundingBox()
    assert.ok(logo && Math.abs(logo.x + logo.width / 2 - 590) < 2, 'Berry logo is horizontally centered')
  }
  // Hold the exact request to observe admission immediately, then refuse it.
  // This is a disposable evaluation profile; the installed user machine is never reset.
  let release!: () => void
  let gate = new Promise<void>(resolve => {release = resolve})
  await page.route(resetURL, async route => {
    posts++; await gate
    await route.fulfill({status: 403, contentType: 'application/json', body: JSON.stringify({error: 'Controlled reset refusal'})})
  })
  try {
    await page.getByRole('button', {name: 'Reset machine', exact: true}).click()
    await page.getByRole('button', {name: 'Erase and restart', exact: true}).click()
    await screen()
    await session.evidence.save('resetting.png', await page.screenshot(), 'image/png')
  } finally {release()}
  await expect(page.getByRole('alert').filter({hasText: 'Controlled reset refusal'})).toBeVisible()
  await expect(page.getByRole('progressbar', {name: 'Resetting machine…', exact: true})).toHaveCount(0)
  assert.equal(posts, 1, 'A refused destructive request is not retried')
  assert.equal((await session.api.info(signal)).generation, original.generation)
  await page.unroute(resetURL)
  await page.reload()
  await expect(composer).toBeEditable()
  await expect(composer).toHaveValue('Reset presentation witness draft')
  await settings(page); await advanced.click()
  await page.getByRole('button', {name: 'Reset machine', exact: true}).click()
  gate = new Promise<void>(resolve => {release = resolve})
  await page.route(resetURL, async route => {posts++; await gate; await route.continue()})
  let resetStarted = 0
  try {
    await page.getByRole('button', {name: 'Erase and restart', exact: true}).click()
    await screen()
  } finally {resetStarted = performance.now(); release()}
  await session.wait(async () => {try {return (await session.api.info(signal)).generation} catch {return original.generation}}, value => value > original.generation)
  await expect(composer).toBeEditable({timeout: 60000})
  await expect(composer).toHaveValue('')
  await expect(page.getByRole('progressbar', {name: 'Resetting machine…', exact: true})).toHaveCount(0)
  await session.evidence.json('reset-timing', {durationMs: performance.now() - resetStarted,
    boundary: 'released HTTP request through editable Home', beforeGeneration: original.generation,
    afterGeneration: (await session.api.info(signal)).generation})
  assert.equal(posts, 2, 'Exactly one request per explicit reset')
  await session.wait(() => session.api.info(signal), value => value.resources?.includes('usage') === true)
  const usage = await session.api.resource('usage', signal) as {completed: number; outstanding: number; unknown: number}
  assert.equal(usage.completed, 0); assert.equal(usage.outstanding, 0); assert.equal(usage.unknown, 0)
  assert.deepEqual(missingResources, [], 'Observers cannot carry retired resource channels into the new generation')
  await session.evidence.save('fresh-home.png', await page.screenshot(), 'image/png')
  await session.evidence.json('groups', geometries)
  await session.evidence.json('result', {groupsInFlow: true, responsive: true, cancelPreservesGeneration: true,
    immediateProgress: true, centeredLogo: true, exclusiveProgress: true, refusalVisible: true, refusedDraftRetained: true,
    automaticHome: true, freshDraft: true, singleDispatch: true, observersRetired: true})
}
