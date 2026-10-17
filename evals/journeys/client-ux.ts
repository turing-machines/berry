import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {dirname, resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import type {DesktopSession} from '../windows/session.ts'
import type {HostChannel} from '../../server/channel.ts'
import type {Json} from '../../machine/memory/value.ts'
import {Api} from '../../clients/shared/api.ts'
import {clientUXFixture, installableBundle, diagramSource, notesIcon} from '../../tests/fixtures/client-ux.ts'
import {allAgents, history} from '../../tests/fixtures/client-navigation.ts'
import {inlineUIFixture} from '../../tests/fixtures/inline-ui.ts'
import {Host} from '../../composition/host.ts'
import {workspaceChromeUI} from '../../tests/fixtures/workspace-chrome-ui.ts'

export default async function run(session: DesktopSession) {
  const {page, expect} = session
  await session.connectLocal()
  const local = session.api
  // Reuse the trial's real, verified account channel. This fixture controls
  // computation only; it introduces no sign-in bypass into the shipped client.
  const account: HostChannel = {name: 'account', read: async signal => await local.resource('account', signal) as Json,
    send: async (value, signal) => await local.resource('account', signal, value) as Json,
    async *subscribe(signal) {for await (const value of local.observe('account', signal)) yield value as Json}}
  const token = randomUUID() + randomUUID(), f = await clientUXFixture(account, new URL(page.url()).origin, token)
  const api = new Api({url: f.url, token}, fetch)
  try {
    await session.connectRemote({url: f.url, token, sameHost: true})
    await page.setViewportSize({width: 1180, height: 900})
    const composer = page.getByRole('textbox', {name: 'Message', exact: true})
    // Every section starts on the conversation home of the controlled machine,
    // at the reference window size and colour scheme, with nothing left open.
    const section = session.sections(async () => {
      await page.emulateMedia({colorScheme: null})
      await page.setViewportSize({width: 1180, height: 900})
      await page.reload()
      await page.getByRole('button', {name: 'Home', exact: true}).click({timeout: 30000})
      await expect(composer).toBeEditable()
    })
    const openLong = async () => {
      await history(page)
      await page.getByTestId('instance-' + f.long).getByRole('button', {name: /^Open /}).click()
      await expect(composer).toBeEditable()
    }
    const list = page.locator('[data-testid="conversation-history"]:visible')
    let readingSettlement = 0
    const settleReading = async () => {
      let previous = NaN, stable = 0
      const samples: number[] = []
      try {await expect.poll(async () => {
        const top = await list.evaluate(node => node.scrollTop)
        samples.push(top); stable = Math.abs(top - previous) < 1 ? stable + 1 : 0; previous = top
        return stable
      }, {timeout: 15000, intervals: [100]}).toBeGreaterThanOrEqual(4)}
      finally {await session.evidence.json('reading-settlement-' + ++readingSettlement, samples)}
    }
    let settlement = 0
    const bottom = async () => {
      let stable = 0
      const samples: {at: number; gap: number}[] = [], started = performance.now()
      try {await expect.poll(async () => {
        const gap = await list.evaluate(node => -node.scrollTop)
        samples.push({at: performance.now() - started, gap})
        stable = Math.abs(gap) <= 3 ? stable + 1 : 0
        return stable
      }, {timeout: 15000, intervals: [100]}).toBeGreaterThanOrEqual(3)}
      finally {await session.evidence.json('scroll-settlement-' + ++settlement, samples)}
    }
    let noAutoStart = false, anchorRestored = false, rows: number | undefined, retained: number | undefined
    let historyOpenMs: number | undefined, bookmarkReopenMs: number | undefined
    const questionPassed = await section('First question', async () => {
      await session.step('Open the conversation home', async () => {
        await expect(composer).toBeEditable()
        await workspaceChromeUI(page, expect)
      })
      const chrome = await page.locator('#window-bar').evaluate(node => ({drag: getComputedStyle(node).getPropertyValue('-webkit-app-region'),
        title: document.title, safeWidth: node.firstElementChild!.getBoundingClientRect().width, width: node.getBoundingClientRect().width}))
      assert.equal(chrome.drag, 'drag')
      assert.ok(chrome.safeWidth < chrome.width - 80, 'Native caption controls have their own reserved area')
      assert.equal(await session.app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().find((window: {getTitle(): string}) => window.getTitle() === 'chat · Berry')?.getTitle()), 'chat · Berry')
      await session.evidence.json('window-chrome', chrome)
      await session.evidence.save('welcome.png', await page.screenshot(), 'image/png')
      await session.step('Choose a suggested question', async () => {
        await page.getByRole('button', {name: 'What can you help me with?', exact: true}).click()
        await expect(composer).toHaveValue('What can you help me with?')
      })
      assert.equal((await f.machine.status(f.home)).portCursor, 0, 'Suggestions only fill a draft')
      await session.step('Send the question', async () => {
        await page.getByRole('button', {name: 'Send', exact: true}).click()
        await expect(page.getByRole('heading', {name: 'A readable answer', exact: true})).toBeVisible()
        await expect(page.getByRole('table')).toBeVisible()
        await expect(page.getByRole('link', {name: 'reference', exact: true})).toHaveAttribute('href', 'https://example.com/')
      })
      assert.equal(await page.evaluate(() => (window as unknown as {unsafeMarkdown?: boolean}).unsafeMarkdown), undefined)
      await session.step('Copy code from the answer', async () => {
        await page.getByRole('button', {name: 'Copy code', exact: true}).click()
        await expect(page.getByText('Copied', {exact: true})).toBeVisible()
      })
      const clipboard = await session.app.evaluate(({clipboard}) => clipboard.readText())
      assert.equal(clipboard.replace(/\r\n/g, '\n'), 'const greeting = "Hello, Berry"\nconsole.log(greeting)\n')
      await session.evidence.save('prose.png', await page.screenshot(), 'image/png')
    })
    const installationPassed = await section('Installation', async () => {
      await session.step('Open Agents', async () => {
        await allAgents(page)
        await expect(page.getByRole('button', {name: 'Add agent', exact: true})).toBeVisible()
      })
      const choose = async (bytes: Uint8Array, first = true) => {
        if (first) await page.getByRole('button', {name: 'Add agent', exact: true}).click()
        const picker = page.waitForEvent('filechooser')
        await page.getByRole('button', {name: 'Choose file', exact: true}).click()
        await (await picker).setFiles({name: 'example.bundle', mimeType: 'application/json', buffer: Buffer.from(bytes)})
      }
      const before = f.machine.executions.length
      // Installed means authorized: a bundle receives what it requires, without an access step.
      await session.step('Choose a bundle file', async () => {
        await choose(installableBundle())
        await expect(page.getByRole('button', {name: 'Install', exact: true})).toBeEnabled()
      })
      assert.equal(f.machine.selections.length, 1)
      await session.evidence.save('install.png', await page.screenshot(), 'image/png')
      await session.step('Install the bundle', async () => {
        await page.getByRole('button', {name: 'Install', exact: true}).click()
        await expect(page.getByRole('button', {name: 'Open Personal notes', exact: true}).first()).toBeVisible()
      })
      assert.equal(f.machine.executions.length, before)
      noAutoStart = f.machine.executions.length === before
      await session.evidence.json('installed', f.machine.selections)
      await session.step('Open the installed agent', async () => {
        await page.getByRole('button', {name: 'Done', exact: true}).click()
        await page.getByRole('button', {name: 'Open Personal notes', exact: true}).click()
        await expect(composer).toBeEditable()
      })
      assert.equal(f.machine.executions.length, before + 1, 'Explicit Open starts exactly one installed agent instance')
      // The package's own icon represents its agent, as an application icon on a taskbar.
      await expect(page.getByTestId('taskbar').getByRole('button', {name: 'Switch to Personal notes', exact: true}).locator(`img[src="${notesIcon}"]`)).toHaveCount(1)
      await expect(page.locator('[data-testid="conversation-welcome"]:visible')).toHaveCount(0)
      await expect(page.getByRole('button', {name: 'What can you help me with?', exact: true})).toHaveCount(0)
      await session.step('Choose a library bundle', async () => {
        await allAgents(page)
        await choose(installableBundle(false, true))
        await expect(page.getByText(/This is a reusable library/)).toBeVisible()
      })
      await session.step('Install the library', async () => {
        await page.getByRole('button', {name: 'Install', exact: true}).click()
        await expect(page.getByRole('dialog', {name: 'Installed', exact: true})).toBeVisible()
      })
      const library = f.machine.installations.find(item => item.package?.name === 'test/library')!
      assert.ok(library)
      assert.deepEqual(library.installation.permissions, ['model'])
      assert.deepEqual(library.agents, {})
      assert.equal(f.machine.executions.length, before + 1, 'Preparing a callable library does not invoke it')
      await session.step('Choose a bundle that needs setup', async () => {
        await page.getByRole('button', {name: 'Done', exact: true}).click()
        await choose(installableBundle(true))
        await expect(page.getByText(/You can add it now/)).toBeVisible()
      })
      await session.step('Leave and resume the pending installation', async () => {
        await page.getByRole('button', {name: 'Close add an agent', exact: true}).click()
        await page.getByRole('button', {name: 'Home', exact: true}).click()
        await allAgents(page)
        await page.getByRole('button', {name: 'Finish installation', exact: true}).click()
        await expect(page.getByText(/You can add it now/)).toBeVisible()
      })
      const beforeDeferred = f.machine.executions.length
      await session.step('Install with setup pending', async () => {
        await page.getByRole('button', {name: 'Install', exact: true}).click()
        await expect(page.getByRole('dialog', {name: 'One more step', exact: true})).toBeVisible()
      })
      await session.step('Return to the agent list', async () => {
        await page.getByRole('button', {name: 'Later', exact: true}).click()
        await expect(page.getByRole('button', {name: 'Open Research assistant', exact: true})).toBeVisible()
      })
      assert.equal(f.machine.executions.length, beforeDeferred)
      const pending = f.machine.pendingInstallations
      assert.equal(pending.length, 1)
      assert.deepEqual(pending[0]!.selection.permissions, ['missing_capability', 'model'])
      await f.machine.prepareRequestedInstallations()
      assert.match(f.machine.pendingInstallations[0]!.reason, /exceeds the machine grant/)
      assert.equal(f.machine.executions.length, beforeDeferred)
      await session.evidence.json('pending-installation', f.machine.pendingInstallations)
      await session.evidence.save('pending-installation.png', await page.screenshot(), 'image/png')
    })
    const readingPassed = await section('Long conversation', async () => {
      await session.step('Write a draft while reading', () => composer.fill('Preserved while reading'))
      await session.step('Open History', async () => {
        await history(page)
        await expect(page.getByTestId('instance-' + f.long)).toBeVisible()
      })
      historyOpenMs = await session.step('Open a long conversation', async () => {
        const openingStarted = performance.now()
        await page.getByTestId('instance-' + f.long).getByRole('button', {name: /^Open /}).click()
        await expect(page.getByText('Saved answer 899', {exact: false})).toBeVisible({timeout: 15000})
        return performance.now() - openingStarted
      })
      const rendered = await page.locator('[data-testid="conversation-message"]:visible').count()
      rows = rendered
      // The conversation holds at most 240 messages and trims to its latest 180.
      assert.ok(rendered <= 240, `Expected a bounded window, rendered ${rendered} rows`)
      const previousFirst = Number(await page.locator('[data-testid="conversation-message"]:visible').first().getAttribute('data-position'))
      await session.step('Scroll back through earlier messages', async () => {
        await list.hover(); await page.mouse.wheel(0, -100000); await settleReading()
        await expect(page.getByRole('button', {name: 'Earlier messages', exact: true})).toHaveCount(0)
        await expect.poll(async () => Number(await page.locator('[data-testid="conversation-message"]:visible').first().getAttribute('data-position'))).toBeLessThan(previousFirst)
        await page.mouse.wheel(0, 900); await settleReading()
      })
      const readAnchor = () => list.evaluate(list => {
        const top = list.getBoundingClientRect().top
        const node = [...list.querySelectorAll<HTMLElement>('[data-testid="conversation-message"]')].find(node => getComputedStyle(node).visibility === 'visible'
          && node.getBoundingClientRect().bottom > top + 1 && node.getBoundingClientRect().top < list.getBoundingClientRect().bottom)!
        return {text: node.textContent!.match(/Saved answer \d+/)![0], id: node.getAttribute('data-message-id'),
          position: Number(node.getAttribute('data-position')), offset: top - node.getBoundingClientRect().top}
      })
      let anchor = await readAnchor(), bookmarkStable = 0
      try {await expect.poll(async () => {
        // Measured rows can settle after scrollTop. Compare the persisted
        // bookmark to the actual current row, then require stable geometry.
        const actual = await readAnchor()
        const matches = await page.evaluate(({instance, anchor}) => {
          const entry = Object.entries(localStorage).find(([key]) => key.endsWith('/instances/' + instance))
          const saved = entry && JSON.parse(entry[1]).anchor
          return saved?.id === anchor.id && saved.position === anchor.position && Math.abs(saved.offset - anchor.offset) <= 2
        }, {instance: f.long, anchor: actual})
        bookmarkStable = matches && actual.id === anchor.id && Math.abs(actual.offset - anchor.offset) <= 1 ? bookmarkStable + 1 : 0
        anchor = actual
        return bookmarkStable
      }, {timeout: 10000, intervals: [100]}).toBeGreaterThanOrEqual(4)} catch (error) {
        await session.evidence.json('bookmark-save-failure', {anchor, actual: await readAnchor(), saved: await page.evaluate(instance => {
          const entry = Object.entries(localStorage).find(([key]) => key.endsWith('/instances/' + instance))
          return entry ? JSON.parse(entry[1]).anchor : null
        }, f.long)})
        throw error
      }
      await session.evidence.json('reading-before', {anchor, bookmarks: await page.evaluate(id => Object.entries(localStorage).filter(([key]) => key.includes(id)), f.machine.id)})
      await session.step('Return home with the draft kept', async () => {
        await page.getByRole('button', {name: 'Home', exact: true}).click()
        await expect(composer).toHaveValue('Preserved while reading')
      })
      anchorRestored = true
      bookmarkReopenMs = await session.step('Reopen the conversation at the saved position', async () => {
        await history(page)
        const restoringStarted = performance.now()
        await page.getByTestId('instance-' + f.long).getByRole('button', {name: /^Open /}).click()
        try {
          await expect(page.getByText(anchor.text, {exact: false})).toBeVisible()
          await expect.poll(async () => page.locator('[data-testid="conversation-message"]:visible').evaluateAll((nodes, text) => {
            const list = document.querySelector('[data-testid="conversation-history"]')!, node = nodes.find(node => node.textContent!.includes(text))!
            return list.getBoundingClientRect().top - node.getBoundingClientRect().top
          }, anchor.text)).toBeCloseTo(anchor.offset, -1)
        } catch (error) {anchorRestored = false; await session.evidence.json('anchor-failure', {anchor, error: String(error)})}
        return performance.now() - restoringStarted
      })
      await session.evidence.save('reading.png', await page.screenshot(), 'image/png')
      retained = (await api.history(f.long, session.signal)).total
      // Local input overrides a restored bookmark and catches up an older window.
      await session.step('Send from the saved position', async () => {
        await composer.fill('Follow from saved history')
        await page.getByRole('button', {name: 'Send', exact: true}).click()
        await expect(page.getByText('Follow from saved history', {exact: true})).toBeVisible()
        await bottom()
      })
      await session.step('Scroll up while reading', async () => {
        await list.hover(); await page.mouse.wheel(0, -700)
        await expect(page.getByRole('button', {name: 'Latest messages', exact: true})).toBeVisible()
      })
      await session.step('Send with the Enter key', async () => {
        await composer.fill('Follow keyboard submission')
        await composer.press('Enter')
        await expect(page.getByText('Follow keyboard submission', {exact: true})).toBeVisible()
        await bottom()
      })
      await session.step('Scroll up to read again', async () => {
        await list.hover(); await page.mouse.wheel(0, -700)
        await expect(page.getByRole('button', {name: 'Latest messages', exact: true})).toBeVisible()
        await settleReading()
      })
      // The message being read stays where it is on screen, whatever the scroll offset does.
      const reading = await readAnchor()
      const tail = await api.history(f.long, session.signal)
      await api.send(tail.execution.id, {id: 'external-input', content: 'An update while reading'}, session.signal)
      await expect.poll(async () => (await api.history(f.long, session.signal)).total).toBeGreaterThan(tail.total + 1)
      const still = await readAnchor()
      assert.ok(still.id === reading.id && Math.abs(still.offset - reading.offset) < 10, 'Incoming output preserves deliberate reading')
      await session.step('Jump to the latest messages', async () => {
        await page.getByRole('button', {name: 'Latest messages', exact: true}).click()
        await bottom()
      })
      await session.evidence.json('history-window', await api.history(f.long, session.signal))
      await session.evidence.json('scroll', {sendFromBookmark: true, keyboardSend: true, retainedReading: true,
        latestGap: await list.evaluate(node => -node.scrollTop)})
    })
    const diagramsPassed = await section('Diagrams', async () => {
      await openLong()
      const leaks: string[] = []
      page.on('request', request => {if (request.url().includes('diagram.invalid')) leaks.push(request.url())})
      const diagrams = page.getByRole('figure', {name: 'Mermaid diagram', exact: true})
      await session.step('Ask for diagrams', async () => {
        await composer.fill('Show diagrams')
        await page.getByRole('button', {name: 'Send', exact: true}).click()
        await expect(diagrams).toHaveCount(5)
        await bottom()
      })
      // Keep the pointer over the embedded document: moving it to the list gutter
      // would conceal a race between native scroll chaining and postMessage.
      const wheelStart = await list.evaluate(node => node.scrollTop)
      await list.evaluate(node => {
        const events: unknown[] = []
        Object.assign(window, {diagramScrollEvents: events})
        const save = (event: string, detail?: unknown) => {if (events.length < 64) events.push({at: performance.now(), event, top: node.scrollTop, end: node.scrollHeight - node.clientHeight, detail})}
        node.addEventListener('scroll', () => save('scroll'))
        node.addEventListener('wheel', () => save('wheel'), {capture: true})
        node.addEventListener('berry:reading', event => save('reading', event instanceof CustomEvent ? event.detail : null))
        window.addEventListener('message', event => {if (event.data?.status) save('message', {status: event.data.status, scrollY: event.data.scrollY})})
        const bounds = node.getBoundingClientRect(), hit = document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2)
        save('before-wheel', hit?.tagName)
      })
      await session.step('Scroll over a diagram', async () => {
        await list.hover(); await page.mouse.wheel(0, -300)
        try {await expect(page.getByRole('button', {name: 'Latest messages', exact: true})).toBeVisible()}
        finally {await session.evidence.json('diagram-wheel-trace', await page.evaluate(() => (window as unknown as {diagramScrollEvents: unknown[]}).diagramScrollEvents))}
      })
      await session.evidence.json('diagram-wheel', {before: wheelStart, after: await list.evaluate(node => node.scrollTop)})
      const first = diagrams.nth(0), frame = first.frameLocator('iframe')
      await session.step('Read the diagrams', async () => {
        await first.scrollIntoViewIfNeeded()
        await expect(frame.locator('svg')).toBeVisible()
        await expect(frame.locator('svg')).toHaveAttribute('aria-roledescription', /flowchart/)
        await expect(frame.locator('svg')).toContainText('Incoming email')
        // The diagram document scrolls with the host's bars in the host's colors.
        const bars = await frame.locator('html').evaluate(node => ({
          rules: [...node.ownerDocument.querySelectorAll('style')].filter(style => style.textContent!.includes('::-webkit-scrollbar-thumb{')).length,
          thumb: getComputedStyle(node).getPropertyValue('--berry-scrollbar-thumb').trim()}))
        assert.ok(bars.rules === 1 && /^#[0-9a-f]{6}$/i.test(bars.thumb), `Diagram scrollbars: ${JSON.stringify(bars)}`)
        await diagrams.nth(1).scrollIntoViewIfNeeded()
        await expect(diagrams.nth(1).frameLocator('iframe').locator('svg')).toContainText(/Assemble\s*context/)
        await diagrams.nth(2).scrollIntoViewIfNeeded()
        await expect(diagrams.nth(2).frameLocator('iframe').locator('svg')).toContainText(/Safe\s*text/)
        assert.equal(await diagrams.nth(2).frameLocator('iframe').locator('a[href], script, img').count(), 2, 'Only the two trusted document scripts are present')
        await diagrams.nth(3).scrollIntoViewIfNeeded()
        await expect(diagrams.nth(3).frameLocator('iframe').getByRole('status')).toContainText('could not be rendered')
        await expect(diagrams.nth(4).getByText('The diagram will appear when the answer is complete.')).toBeVisible()
      })
      const jump = page.getByRole('button', {name: 'Latest messages', exact: true})
      await session.step('Return to the end of the diagrams', async () => {
        if (await jump.isVisible()) await jump.click()
        await bottom()
      })
      // Asynchronous diagram sizing must not pull a following feed away from its end.
      await session.evidence.json('diagram-scroll', {gap: await list.evaluate(node => -node.scrollTop)})
      await session.step('Scroll over a diagram that could not render', async () => {
        await diagrams.nth(3).frameLocator('iframe').getByRole('status').hover()
        await page.mouse.wheel(0, -300)
        await expect(jump).toBeVisible()
      })
      await session.evidence.json('ready-diagram-wheel', {gap: await list.evaluate(node => -node.scrollTop)})
      await session.step('Show and copy the diagram source', async () => {
        await list.hover({position: {x: 5, y: 100}}); await page.mouse.wheel(0, -700)
        await first.scrollIntoViewIfNeeded()
        await first.getByRole('button', {name: 'Source', exact: true}).click()
        await expect(first.getByLabel('Mermaid source')).toHaveText(diagramSource)
        await first.getByRole('button', {name: 'Copy diagram source', exact: true}).click()
        await expect.poll(async () => (await session.app.evaluate(({clipboard}) => clipboard.readText())).replace(/\r\n/g, '\n')).toBe(diagramSource)
      })
      const dialog = page.getByRole('dialog', {name: 'Diagram', exact: true}), enlarged = dialog.frameLocator('iframe')
      await session.step('Expand and zoom the diagram', async () => {
        await first.getByRole('button', {name: 'Diagram', exact: true}).click()
        await first.getByRole('button', {name: 'Expand diagram', exact: true}).click()
        await expect(enlarged.locator('svg')).toBeVisible()
        const originalWidth = await enlarged.locator('svg').evaluate(node => node.getBoundingClientRect().width)
        await enlarged.getByRole('button', {name: 'Zoom in', exact: true}).click()
        await expect.poll(() => enlarged.locator('svg').evaluate(node => node.getBoundingClientRect().width)).toBeGreaterThan(originalWidth)
        await enlarged.getByRole('button', {name: 'Fit', exact: true}).click()
      })
      await enlarged.locator('body').evaluate(node=>{node.dataset.presentationWitness='retained-document'})
      await session.evidence.save('diagram.png', await page.screenshot(), 'image/png')
      await session.step('View the diagram in dark mode', async () => {
        await page.emulateMedia({colorScheme: 'dark'})
        await expect(enlarged.locator('body')).toHaveCSS('background-color', 'rgb(41, 36, 40)')
        await expect(enlarged.locator('svg')).toBeVisible()
        await expect(enlarged.locator('body')).toHaveAttribute('data-presentation-witness','retained-document')
      })
      await session.evidence.save('diagram-dark.png', await page.screenshot(), 'image/png')
      await session.step('Return to light mode', async () => {
        await page.emulateMedia({colorScheme: 'light'})
        await session.evidence.json('diagram-light-transition', {dialog: await dialog.count(), top: await list.evaluate(node => node.scrollTop)})
        await expect(enlarged.locator('body')).toHaveCSS('background-color', 'rgb(255, 255, 255)')
        await expect(enlarged.locator('body')).toHaveAttribute('data-presentation-witness','retained-document')
      })
      await enlarged.getByRole('button', {name: 'Fit', exact: true}).focus()
      await expect(enlarged.getByRole('button', {name: 'Fit', exact: true})).toBeFocused()
      await session.step('Close the diagram with Escape', async () => {
        // Escape removes the focused cross-process frame. Chromium can close the
        // dialog without acknowledging Playwright's unbounded keydown request.
        // Deliver the real key pair through the packaged window's native input.
        const nativeWindow = await session.app.browserWindow(page)
        try {
          await nativeWindow.evaluate(window => {
            window.focus()
            window.webContents.sendInputEvent({type: 'keyDown', keyCode: 'Escape'})
            window.webContents.sendInputEvent({type: 'keyUp', keyCode: 'Escape'})
          })
        } finally {await nativeWindow.dispose()}
        await expect(dialog).toHaveCount(0)
        await expect(first.getByRole('button', {name: 'Expand diagram', exact: true})).toBeFocused()
      })
      await session.evidence.json('diagram-escape', {nativeInput: true, closed: true, focusRestored: true})
      await session.step('View the diagram on a narrow screen', async () => {
        await page.setViewportSize({width: 390, height: 844})
        await first.scrollIntoViewIfNeeded()
        await expect.poll(() => first.evaluate(node => node.getBoundingClientRect().width)).toBeLessThan(390)
      })
      await session.evidence.save('diagram-narrow.png', await page.screenshot(), 'image/png')
      await page.setViewportSize({width: 1180, height: 900})
      assert.deepEqual(leaks, [])
      await session.evidence.json('diagrams', {inline: true, source: true, copy: true, expand: true, zoom: true, narrow: true,
        malformed: true, incomplete: true, passive: true, outgoingRequests: leaks})
    })
    const attachmentsPassed = await section('Attachments', async () => {
      await openLong()
      await session.step('Attach three files', async () => {
        const picker = page.waitForEvent('filechooser')
        await page.getByRole('button', {name: 'Attach files', exact: true}).click()
        await (await picker).setFiles([
          {name: 'Reading notes.txt', mimeType: 'text/plain', buffer: Buffer.from('A retained attachment preview.')},
          {name: 'Monthly budget.xlsx', mimeType: 'application/octet-stream', buffer: Buffer.from('Controlled card metadata; no spreadsheet preview is claimed.')},
          {name: 'Project sources.zip', mimeType: 'application/octet-stream', buffer: Buffer.from('Controlled archive card metadata.')},
        ])
        await expect(page.getByRole('button', {name: 'Remove Reading notes.txt', exact: true})).toBeVisible()
      })
      const inputCards = page.locator('[data-testid="feed-entry"][data-role="user"]').getByTestId('file-attachment')
      const cards = page.locator('[data-testid="feed-entry"][data-role="assistant"]').getByTestId('file-attachment')
      await session.step('Send the files', async () => {
        await composer.fill('Keep these files together')
        await page.getByRole('button', {name: 'Send', exact: true}).click()
        await expect(inputCards).toHaveCount(3)
        await expect(cards).toHaveCount(3)
        await expect(cards.nth(0)).toContainText('TXT · 30 B')
        await expect(cards.nth(1)).toContainText('XLSX')
        await expect(cards.nth(2)).toContainText('ZIP')
      })
      await session.step('Open an attached file', async () => {
        await list.hover({position: {x: 5, y: 100}}); await page.mouse.wheel(0, -700)
        await cards.nth(0).click()
        await expect(page.getByText('A retained attachment preview.', {exact: true})).toBeVisible()
        await expect(page.getByRole('button', {name: 'Download file', exact: true})).toBeVisible()
      })
      await session.step('View attachments on a narrow screen', async () => {
        await page.getByRole('button', {name: 'Close viewer', exact: true}).click()
        await page.setViewportSize({width: 390, height: 844})
        await cards.nth(1).scrollIntoViewIfNeeded()
        await expect.poll(() => cards.nth(1).evaluate(node => node.getBoundingClientRect().width)).toBeLessThan(390)
      })
      await session.evidence.save('attachments.png', await page.screenshot(), 'image/png')
      await page.setViewportSize({width: 1180, height: 900})
    })
    // It returns the client to the controlled machine only when it passes, so it stays the last section.
    const formPassed = await section('Form in the conversation', async () => {
      // Use the accepted artifact's local compute owner. A cold Worker loading
      // QuickJS through the WSL source share can exhaust its ordinary two-second
      // compute bound before fixture code starts. Do not relax that runtime bound.
      const runtime = resolve(dirname(process.execPath), '../host/adapters/code/javascript.ts')
      const {JavaScript} = await import(pathToFileURL(runtime).href)
      const code = new JavaScript()
      await session.evidence.json('inline-runtime', {path: runtime, version: code.version})
      const inline = await inlineUIFixture(code)
      const inlineHost = new Host(inline.machine, {token, clientOrigin: new URL(page.url()).origin,
        entry: inline.entry, executionId: inline.executionId, limits: inline.limits}, inline.clock, [account, inline.ui.resource])
      try {
        await session.connectRemote({url: await inlineHost.listen(), token, sameHost: true})
        await expect(composer).toBeEditable()
        const frame = page.frameLocator('iframe[title="Conversation form"]')
        await session.step('Ask for a form in the conversation', async () => {
          await composer.fill('Show a note form here in the conversation')
          await page.getByRole('button', {name: 'Send', exact: true}).click()
          await expect(frame.getByLabel('Note', {exact: true})).toBeVisible({timeout: 15000})
        })
        await session.step('Save a note in the form', async () => {
          await frame.getByLabel('Note', {exact: true}).fill('Saved inline')
          await frame.getByRole('button', {name: 'Save note', exact: true}).click()
          await expect(frame.locator('#status')).toContainText('Saved inline')
        })
        // Messages from an unrelated window cannot resize this publication.
        const form = page.locator('iframe[title="Conversation form"]'), height = (await form.boundingBox())!.height
        await form.evaluate(node => {window.dispatchEvent(new MessageEvent('message', {source: window,
          origin: new URL((node as HTMLIFrameElement).src).origin, data: {protocol: 'berry.ui.resize/1', height: 900}}))})
        assert.equal((await form.boundingBox())!.height, height)
        await session.evidence.save('inline.png', await page.screenshot(), 'image/png')
        await session.step('Reload the app', async () => {
          await page.reload()
          await expect(page.getByRole('button', {name: 'Open Conversation form', exact: true})).toBeVisible()
          await expect(page.locator('iframe[title="Conversation form"]')).toHaveCount(0)
        })
        // A document that is not shown in the conversation opens beside it.
        await session.step('Open the form beside the conversation', async () => {
          await page.getByRole('button', {name: 'Open Conversation form', exact: true}).click()
          await expect(page.locator('#workspace-dock').frameLocator('iframe[title="Conversation form"]').getByLabel('Note', {exact: true})).toBeVisible()
          await expect(page.getByTestId('conversation-history').locator('iframe[title="Conversation form"]')).toHaveCount(0)
        })
        assert.deepEqual((await inline.machine.state!.get('user', 'inline-notes')).value, ['Saved inline'])
        await session.evidence.save('inline-history.bundle', await inline.machine.export(), 'application/json')
        await session.connectRemote({url: f.url, token, sameHost: true})
      } finally {
        await session.evidence.save('inline-final-history.bundle', await inline.machine.export(), 'application/json')
        await inlineHost.close(); await inline.close()
      }
    })
    await session.evidence.json('result', {windowChrome: questionPassed, optionalWelcome: questionPassed, welcome: questionPassed, prose: questionPassed,
      safeHtml: questionPassed, codeCopied: questionPassed, anchorRestored: readingPassed && anchorRestored,
      earlier: readingPassed, latest: readingPassed, install: installationPassed, library: installationPassed, pendingSetup: installationPassed,
      noAutoStart: installationPassed && noAutoStart, inlineUI: formPassed, sendScroll: readingPassed, latestScroll: readingPassed, retainedReading: readingPassed,
      diagrams: diagramsPassed, attachments: attachmentsPassed, rows, retained, historyOpenMs, bookmarkReopenMs})
  } catch (error) {
    await session.evidence.save('journey-failure.png', await page.screenshot(), 'image/png')
    await session.evidence.json('journey-scroll', await page.locator('[data-testid="conversation-history"]:visible').evaluateAll(nodes => nodes.map(node => ({top: node.scrollTop, height: node.scrollHeight, viewport: node.clientHeight,
      text: node.textContent?.slice(-6000)}))))
    await session.evidence.json('journey-bookmarks', await page.evaluate(id => Object.entries(localStorage).filter(([key]) => key.includes(id)), f.machine.id))
    await session.evidence.json('journey-error', {error: String(error), stack: error instanceof Error ? error.stack : undefined})
    throw error
  } finally {
    await session.evidence.save('controlled-history.bundle', await f.machine.export(), 'application/json')
    // Return capture ownership to the trial's packaged local machine.
    try {
      const local = page.getByRole('button', {name: 'Use local machine', exact: true})
      if (await local.isVisible()) await local.click()
      await session.attachLocal()
    } finally {await f.server.close()}
  }
}
