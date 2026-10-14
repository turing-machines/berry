import assert from 'node:assert/strict'
import {readFile, writeFile} from 'node:fs/promises'
import {join, dirname} from 'node:path'
import {pathToFileURL} from 'node:url'
import {randomBytes} from 'node:crypto'
import type {DesktopSession} from '../windows/session.ts'
import {harnessSessionMachine} from '../../tests/fixtures/harness-session-machine.ts'
import {Host} from '../../composition/host.ts'
import type {HostChannel} from '../../server/channel.ts'
import type {Json} from '../../machine/memory/value.ts'
import {verifyACPRuntime} from '../../components/acp/configuration.ts'
import {errorDiagnostic} from '../../utils/error.ts'

export default async function run(session: DesktopSession) {
  await session.connectLocal()
  const local = session.api
  const account: HostChannel = {name: 'account', read: async signal => await local.resource('account', signal) as Json,
    send: async (value, signal) => await local.resource('account', signal, value) as Json,
    async *subscribe(signal) {for await (const value of local.observe('account', signal)) yield value as Json}}
  const packaged = await import(pathToFileURL(join(dirname(process.execPath), '../host/adapters/code/javascript.ts')).href)
  const f = await harnessSessionMachine(new packaged.JavaScript())
  const file = join(f.home, 'sessions.json'), native = JSON.parse(await readFile(file, 'utf8'))
  native[0].messages = [...Array.from({length: 1200}, (_, index) => ({role: index % 2 ? 'assistant' : 'user',
    text: `Retained native message ${index}`})), ...native[0].messages]
  await writeFile(file, JSON.stringify(native))
  const token = randomBytes(32).toString('hex'), host = new Host(f.machine, {token, entry: f.entry, executionId: f.id,
    limits: f.limits, clientOrigin: new URL(session.page.url()).origin}, f.clock, [account, f.ui.resource])
  const {page, expect} = session, errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await session.connectRemote({url: await host.listen(), token, sameHost: true})
    const main = page.locator('#workspace-main').first(), dock = page.locator('#workspace-dock').first()
    const composer = main.getByRole('textbox', {name: 'Message', exact: true})
    await composer.fill('List recent'); await main.getByRole('button', {name: 'Send', exact: true}).click()
    await expect(main.getByText('Recent: Original project', {exact: false})).toBeVisible({timeout: 45000})
    await composer.fill('Open the selected one'); await main.getByRole('button', {name: 'Send', exact: true}).click()
    await expect(dock.getByText('The original decision is strawberry.', {exact: true})).toBeVisible({timeout: 45000})
    await expect(dock.locator('[data-imported="true"]:visible').getByTestId('message-bubble').first()).toBeVisible()
    await expect(dock.getByRole('button', {name: /^(Earlier messages|More history|Previous history|Later messages)$/})).toHaveCount(0)
    const feed = dock.getByTestId('conversation-history'), seen = new Set<number>(), samples: unknown[] = []
    let first = Infinity
    for (let step = 0; step < 2000; step++) {
      const sample = await feed.evaluate(node => {
        const view = node.getBoundingClientRect()
        const rows = [...node.querySelectorAll<HTMLElement>('[data-imported="true"]')].filter(row => {
          const box = row.getBoundingClientRect()
          return getComputedStyle(row).visibility === 'visible' && box.bottom > view.top && box.top < view.bottom
        })
        return {top: node.scrollTop, rows: rows.map(row => ({id: row.dataset.messageId!, ordinal: Number(row.dataset.ordinal),
          role: row.querySelector<HTMLElement>('[data-testid="feed-entry"]')!.dataset.role,
          bubble: !!row.querySelector('[data-testid="message-bubble"]')}))}
      })
      for (const row of sample.rows) {
        const ordinal = row.ordinal
        assert.ok(row.bubble, 'Every imported message uses the common message bubble')
        assert.equal(row.role, ordinal < 1200 ? ordinal % 2 ? 'assistant' : 'user' : ordinal === 1200 ? 'user' : 'assistant')
        seen.add(ordinal); first = Math.min(first, ordinal)
      }
      if (step % 20 === 0) samples.push({step, top: sample.top, first, seen: seen.size})
      if (first === 0 && sample.top <= 1) break
      assert.ok(step < 1999, 'Scrolling must reach the original first message')
      await feed.dispatchEvent('wheel', {deltaY: -400})
      await feed.evaluate(node => {node.scrollTop = Math.max(0, node.scrollTop - Math.max(100, node.clientHeight * .6))})
      await page.waitForTimeout(35)
    }
    assert.equal(seen.size, 1203, 'Every original native message must be presented without a paging button')
    assert.equal((await f.trace()).some(item => item.method === 'session/prompt'), false, 'Scrolling never sends a native prompt')
    await session.evidence.json('scroll-samples', samples)
    await session.evidence.save('first-message.png', await page.screenshot(), 'image/png')
    await feed.dispatchEvent('wheel', {deltaY: 450})
    await feed.evaluate(node => {node.scrollTop += 450})
    await page.waitForTimeout(500)
    const anchor = await feed.evaluate(node => {
      const view = node.getBoundingClientRect()
      const row = [...node.querySelectorAll<HTMLElement>('[data-imported="true"]')].find(row => {
        const box = row.getBoundingClientRect()
        return getComputedStyle(row).visibility === 'visible' && box.bottom > view.top && box.top < view.bottom
      })!
      return {id: row.dataset.messageId!, offset: view.top - row.getBoundingClientRect().top}
    })
    await page.addInitScript(anchor => {
      const frames: number[] = []; Object.assign(window, {__nativeReadingFrames: frames})
      const observe = () => {
        const feed = document.querySelector('#workspace-dock [data-testid="conversation-history"]')
        const row = feed && [...feed.querySelectorAll<HTMLElement>('[data-message-id]')].find(row => row.dataset.messageId === anchor.id)
        if (feed && row && getComputedStyle(row).visibility === 'visible') {
          const view = feed.getBoundingClientRect(), box = row.getBoundingClientRect()
          if (box.bottom > view.top && box.top < view.bottom) frames.push(view.top - box.top)
        }
        if (frames.length < 180) requestAnimationFrame(observe)
      }
      requestAnimationFrame(observe)
    }, anchor)
    await page.reload()
    await expect.poll(() => page.evaluate(() => (window as any).__nativeReadingFrames.length), {timeout: 15000}).toBeGreaterThan(30)
    const frames = await page.evaluate(() => (window as any).__nativeReadingFrames as number[])
    await session.evidence.json('reading-restoration', {anchor, frames})
    assert.ok(frames.every(offset => Math.abs(offset - anchor.offset) <= 3), 'Every painted native bookmark keeps its original offset')
    await dock.getByRole('button', {name: 'Latest messages', exact: true}).click()
    await expect(dock.getByText('The original decision is strawberry.', {exact: true})).toBeVisible()
    const selected = dock.getByRole('textbox', {name: 'Message', exact: true})
    try {await verifyACPRuntime(f.configuration, f.configuration.cwd, session.signal)}
    catch (error) {await session.evidence.json('runtime-refusal', {selected: f.configuration.runtime, error: errorDiagnostic(error)}); throw error}
    await selected.fill('Continue after scrolling'); await dock.getByRole('button', {name: 'Send', exact: true}).click()
    await expect(dock.getByText('Continued Original project after 1203 retained messages: Continue after scrolling', {exact: true})).toBeVisible({timeout: 45000})
    const prompts = (await f.trace()).filter(item => item.method === 'session/prompt')
    assert.equal(prompts.length, 1); assert.equal(prompts[0].params.sessionId, 'outside-berry')
    assert.deepEqual(errors, [])
    await session.evidence.json('result', {messages: seen.size, commonStyle: true, automaticPaging: true, noReplay: true, errors})
  } finally {
    try {await session.evidence.save('fixture-history.bundle', await f.machine.export(), 'application/json'); await session.capture()}
    finally {await session.close(); await host.close(); await f.close()}
  }
}
