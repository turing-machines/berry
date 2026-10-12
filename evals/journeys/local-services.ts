import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import type {DesktopSession} from '../windows/session.ts'
import {buildComposition} from '../../native/build.ts'
import type {Json} from '../../machine/memory/value.ts'
import type {Service} from '../../machine/services.ts'

export default async function run(session: DesktopSession) {
  await session.connectLocal()
  const {page, expect, signal} = session
  await page.setViewportSize({width: 1440, height: 900})
  // Reuse a real packaged font already loaded by this renderer. No download,
  // fabricated font bytes or dependency on a third-party CDN is needed.
  const fontURL = await session.wait(() => page.evaluate(() => performance.getEntriesByType('resource').map(item => item.name).find(url => /\.(ttf|woff2?)(\?|$)/.test(url))), value => !!value)
  const font = Buffer.from(await (await fetch(fontURL!)).arrayBuffer())
  const hits: string[] = []
  const assets = createServer((request, response) => {
    hits.push(request.url!)
    response.setHeader('access-control-allow-origin', '*')
    if (request.url === '/font') {response.setHeader('content-type', 'font/ttf'); response.end(font)}
    else if (request.url === '/style.css') {response.setHeader('content-type', 'text/css'); response.end("@font-face{font-family:Witness;src:url('/font')}h1{color:rgb(20, 100, 180)}")}
    else if (request.url === '/script.js') {response.setHeader('content-type', 'text/javascript'); response.end('document.body.dataset.script="loaded"')}
    else {response.setHeader('content-type', 'text/plain'); response.end('external response')}
  })
  await new Promise<void>(resolve => assets.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(assets.address() as {port: number}).port}`
  try {
    const grants = ["machine.service.serve", "machine.service.replace", "machine.service.start", "machine.service.stop"]
    const source = `---\nname: service_witness\ndescription: Exercise explicitly selected service operations.\nlanguage: javascript\ninput: {type: object}\noutput: {type: object}\ntools: [${grants.join(', ')}]\n---\nexport default (input, tools) => tools[input.operation](input.args)`
    const root = (await session.api.prepare(await session.api.admit(buildComposition([{path: 'service_witness.md', content: source}], 'service_witness', [], grants), signal), grants, signal)).root
    let sequence = 0
    const call = async (operation: string, args: Json) => {
      const id = await session.api.invoke(root, 'service_witness', 'service-check-' + ++sequence, signal, {operation, args})
      const execution = await session.wait(() => session.api.inspect(id, signal), value => value.outcome !== null)
      assert.equal(execution.outcome!.status, 'completed', JSON.stringify(execution.outcome))
      return execution.outcome!.content as unknown as Service
    }
    const html = `<!doctype html><title>Local dependency witness</title><link rel="stylesheet" href="${origin}/style.css"><h1>Local dependencies</h1><script src="${origin}/script.js"></script><script>
      Promise.all([document.fonts.load('16px Witness'),fetch('${origin}/api').then(r=>r.text()),new Promise(resolve=>{const worker=new Worker(URL.createObjectURL(new Blob(['postMessage("worker ready")'],{type:'text/javascript'})));worker.onmessage=e=>{worker.terminate();resolve(e.data)}})]).then(([fonts,data,worker])=>{document.body.dataset.font=fonts[0].status;document.body.dataset.data=data;document.body.dataset.worker=worker}).catch(error=>document.body.dataset.error=error.message)
    </script>`
    const siteRoot = (await session.api.prepare(await session.api.admit(buildComposition([], null, [], [], [], [{uri: 'file:///index.html', mimeType: 'text/html', blob: Buffer.from(html).toString('base64')}]), signal), [], signal)).root
    const configuration = {name: 'Local website', root: siteRoot, index: 'file:///index.html'}
    const first = await call("machine.service.serve", configuration)
    const copy = await call("machine.service.serve", {...configuration, name: 'Independent website'})
    const services = async () => (await session.api.resource('services', signal) as {items: (Service & {observation?: {url?: string}})[]}).items
    const url = (await services()).find(item => item.id === first.id)!.observation!.url!
    await expect(page.getByRole('button', {name: 'Switch to Local website', exact: true})).toBeVisible()
    await page.getByRole('button', {name: 'Switch to Local website', exact: true}).click()
    const frame = page.frameLocator('iframe[title="Local website"]')
    await expect(frame.locator('body')).toHaveAttribute('data-font', 'loaded')
    await expect(frame.locator('body')).toHaveAttribute('data-script', 'loaded')
    await expect(frame.locator('body')).toHaveAttribute('data-data', 'external response')
    await expect(frame.locator('body')).toHaveAttribute('data-worker', 'worker ready')
    await expect(frame.locator('h1')).toHaveCSS('color', 'rgb(20, 100, 180)')
    await expect(frame.locator('body')).not.toHaveAttribute('data-error', /./)
    await session.evidence.json('dependencies', hits)
    await session.evidence.save('local-site.png', await page.screenshot(), 'image/png')
    const replacement = await call("machine.service.replace", {id: first.id, configuration})
    assert.equal(replacement.replaces, first.id)
    await assert.rejects(fetch(url))
    assert.equal((await services()).find(item => item.id === copy.id)!.status, 'running')
    // Wait for the client to observe the replacement before selecting the
    // identically titled successor; the old snapshot is intentionally retained
    // until the owner publishes its next observation.
    await expect(page.getByTestId('service-' + first.id).getByText('Stopped', {exact: true})).toBeVisible()
    await expect(page.getByTestId('service-' + replacement.id)).toBeVisible()
    await expect(page.getByTestId('taskbar').getByRole('button', {name: 'Switch to Local website', exact: true})).toHaveCount(1)
    await page.getByRole('button', {name: 'Switch to Local website', exact: true}).click()
    await expect(page.locator('iframe[title="Local website"]')).toHaveAttribute('src', (await services()).find(item => item.id === replacement.id)!.observation!.url!)
    await page.getByRole('button', {name: 'Stop service', exact: true}).click()
    await expect(page.getByRole('button', {name: 'Switch to Local website', exact: true})).toHaveCount(0)
    await expect(page.getByTestId('service-' + replacement.id)).toBeVisible()
    await expect(page.getByTestId('service-' + replacement.id).getByRole('button', {name: 'Open Local website', exact: true})).toHaveCount(0)
    await page.reload()
    await expect(page.getByTestId('taskbar').getByRole('button', {name: 'Switch to Local website', exact: true})).toHaveCount(0)
    await expect(page.getByTestId('taskbar').getByRole('button', {name: 'Switch to Independent website', exact: true})).toBeVisible()
    await session.evidence.save('stopped.png', await page.screenshot(), 'image/png')

    const reservation = createServer()
    await new Promise<void>(resolve => reservation.listen(0, '127.0.0.1', resolve))
    const port = (reservation.address() as {port: number}).port
    await new Promise<void>(resolve => reservation.close(() => resolve()))
    const processConfig = {name: 'Resident witness', command: process.execPath, args: ['-e', `require('node:http').createServer((q,r)=>r.end('original')).listen(${port},'127.0.0.1')`], url: `http://127.0.0.1:${port}/`, restore: false}
    const resident = await call("machine.service.start", processConfig)
    assert.equal(await (await fetch(processConfig.url)).text(), 'original')
    const successor = await call("machine.service.replace", {id: resident.id, configuration: {...processConfig, args: ['-e', processConfig.args[1]!.replace("'original'", "'replacement'")]}})
    assert.equal(successor.replaces, resident.id)
    assert.equal(await (await fetch(processConfig.url)).text(), 'replacement')
    await call("machine.service.stop", {id: successor.id})
    await assert.rejects(fetch(processConfig.url))
    await session.evidence.json('services', await services())
    await session.close(); await session.launch(); await session.attachLocal()
    const restored = await services()
    assert.equal(restored.find(item => item.id === copy.id)!.status, 'running')
    for (const id of [first.id, replacement.id, resident.id, successor.id]) assert.equal(restored.find(item => item.id === id)!.status, 'stopped')
    await expect(session.page.getByTestId('taskbar').getByRole('button', {name: 'Switch to Local website', exact: true})).toHaveCount(0)
    await session.api.resource('services', signal, {id: copy.id})
    await session.evidence.json('result', {external: true, replaced: true, independent: true, terminalHidden: true, historyRetained: true, samePort: true, restarted: true})
  } finally {assets.closeAllConnections(); await new Promise<void>(resolve => assets.close(() => resolve()))}
}
