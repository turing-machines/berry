import {options} from '../../tests/fixtures/client-navigation.ts'
import type {DesktopSession} from '../windows/session.ts'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {readFile} from 'node:fs/promises'
import {setTimeout as delay} from 'node:timers/promises'

async function downloads(session: DesktopSession) {
  // Controlled iframe fixture exercises the evaluator's own download owner,
  // separately from the agent's private BrowserHost session.
  const site = createServer((request, response) => {
    if (request.url === '/file') {
      response.writeHead(200, {'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="report.txt"'})
      response.end('HTTP download'); return
    }
    response.setHeader('content-type', 'text/html')
    response.end(`<!doctype html><a href="/file">HTTP export</a>
      <button onclick="const a=document.createElement('a'); a.href=window.URL.createObjectURL(new Blob(['Blob download'])); a.download='report.txt'; a.click()">Blob export</button>`)
  })
  await new Promise<void>(resolve => site.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(site.address() as {port: number}).port}`
  try {
    await session.page.evaluate(url => {
      const frame = document.createElement('iframe'); frame.id = 'download-witness'; frame.src = url
      Object.assign(frame.style, {position: 'fixed', left: '0', bottom: '0', width: '400px', height: '160px', zIndex: '10000'})
      document.body.append(frame)
    }, url + '/')
    const frame = session.page.frameLocator('#download-witness')
    for (const name of ['HTTP', 'Blob'] as const) {
      const pending = session.page.waitForEvent('download')
      await frame.getByRole(name === 'HTTP' ? 'link' : 'button', {name: name + ' export', exact: true}).click()
      const download = await pending
      const path = await download.path()
      assert.ok(path)
      const data = await readFile(path)
      assert.equal(data.toString(), name + ' download')
      await session.evidence.save('downloads/' + name + '.txt', data, 'text/plain')
    }
    return url + '/file'
  } finally {
    await session.page.locator('#download-witness').evaluate(element => element.remove())
    site.closeAllConnections(); await new Promise<void>(resolve => site.close(() => resolve()))
  }
}

export default async function run(session: DesktopSession, input: {holdMs?: number} = {}) {
  if (input.holdMs !== undefined) {
    assert.ok(Number.isSafeInteger(input.holdMs) && input.holdMs >= 0 && input.holdMs <= 10000)
    // Give a concurrent isolated application an observable overlapping lifetime.
    await delay(input.holdMs, undefined, {signal: session.signal})
  }
  const httpDownload = await downloads(session)
  const {page, expect} = session
  const selection = {at: Date.now(), machineUrl: session.api.url, kind: 'selection'}
  await page.getByRole('button', {name: 'Agents', exact: true}).click()
  await page.getByRole('button', {name: 'Open assistant', exact: true}).click()
  const composer = page.getByRole('textbox', {name: 'Message', exact: true})
  await expect(composer).toBeEditable()
  // Client.launch reconnects the selected conversation and cancels obsolete
  // refreshAgents /machine reads. Retain the exact user action interval.
  await session.evidence.json('selection', {...selection, end: Date.now()})
  await composer.fill('READY'); await composer.press('Enter')
  const answer = page.getByText('assistant: READY', {exact: true})
  await expect(answer).toBeVisible()
  await composer.fill('Retained draft')
  const opened = session.app.waitForEvent('window')
  await options(page)
  await page.getByRole('menuitem', {name: 'Open in new window', exact: true}).click()
  const child = await opened
  await expect(child.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable()
  await expect(child.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('')
  await expect(child.getByRole('button', {name: 'Home', exact: true})).toHaveCount(0)
  await expect(child.getByText('assistant: READY', {exact: true})).toBeVisible()
  await child.close()
  await expect(composer).toHaveValue('Retained draft')
  await session.evidence.json('result', {answer: await answer.innerText(), isolatedDraft: await composer.inputValue() === 'Retained draft',
    instances: (await session.api.instances(session.signal)).length, httpDownload})
}
