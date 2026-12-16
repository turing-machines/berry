import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {cp, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright-core'
import {Agent} from 'undici'
import {runCli, selectRuntime} from '../../tests/fixtures/cli-process.ts'
import {Berry} from '../../sdk/client/api.ts'
import {frontmatter} from '../../utils/markdown.ts'

const live = process.argv.includes('--live')
if (live && process.argv.includes('--chat')) throw new Error('The chat scenario requires its controlled provider')
const cases = [
  ['html-word-count', 'read this twice', 3],
  ['react-initials', 'Ada Byron Lovelace', 'ABL'],
  ['vue-slug', 'Green Tea Guide', 'green-tea-guide'],
  ['jinja-reading-time', 'A short paragraph.', '1 min'],
  ['erb-sort', 'tea apple mint', 'apple, mint, tea'],
  ['express-frequency', 'Tea mint tea', 'tea: 2, mint: 1'],
  ['hono-headline', 'a cup of tea', 'A Cup Of Tea'],
  ['flask-acronym', 'Use HTTP with TLS', 'HTTP, TLS'],
  ['webrick-unique', 'tea mint tea', 'tea mint'],
  ['java-length', 'tea 🍵', 5],
]
const profile = await mkdtemp(join(tmpdir(), 'berry-web-'))
const reportGate = join(profile, 'report')
await mkdir(reportGate)
const env = {BERRY_CONFIG_DIR: profile, BERRY_AUTO_UPDATE: '0', BERRY_TEST_REPORT_GATE: reportGate,
  ...(!live && {BERRY_MODEL_PROVIDER: 'openrouter', BERRY_MODEL: 'minimax/minimax-m3', OPENROUTER_API_KEY: 'fixture',
  NODE_OPTIONS: '--import=' + new URL('../../tests/fixtures/web-chat-model.mjs', import.meta.url).href}),
  BERRY_CLI_ENTRY: fileURLToPath(new URL('../../cli/main.ts', import.meta.url))}
const resources = new AsyncDisposableStack()
resources.defer(() => rm(profile, {recursive: true, force: true}))
try {
  const signal = AbortSignal.timeout(live ? 15 * 60 * 1000 : 300000)
  const browser = await chromium.launch({channel: 'chromium', args: ['--host-resolver-rules=MAP app.berry.test 127.0.0.1', '--no-proxy-server']})
  resources.defer(() => browser.close())
  await selectRuntime(env, 'local')
  resources.defer(async () => {
    const stopped = await runCli(['runtime', 'stop'], env)
    if (stopped.code) throw new Error(stopped.errors)
  })
  if (!process.argv.includes('--chat')) {
    for (const [name, input, answer] of cases) {
      const cwd = fileURLToPath(new URL(name, import.meta.url))
      await selectRuntime(env, 'local', cwd)
      const opened = await runCli(['run', '.', '--json'], env, {cwd, signal})
      assert.equal(opened.code, 0, opened.errors)
      const {id, url} = JSON.parse(opened.output)
      const page = await browser.newPage()
      try {
        await page.goto(url)
        let expected = String(answer)
        if (!live && typeof answer === 'string') {
          const {entries} = JSON.parse(await readFile(join(cwd, 'berry.json'), 'utf8'))
          const prompt = frontmatter(await readFile(join(cwd, entries.work), 'utf8')).body.trim()
          expected = JSON.stringify([prompt, input])
        }
        await page.locator('[name=text]').fill(input)
        await page.locator('button').click()
        await page.waitForFunction(value => document.querySelector('output').textContent === value, expected, {timeout: 30000})
        console.log(name + ' passed')
      } finally {
        await page.close()
        const stopped = await runCli(['session', 'stop', id], env, {cwd, signal})
        assert.equal(stopped.code, 0, stopped.errors)
      }
    }
  }
  if (!live) {
    for (const persist of [false, true]) {
      await selectRuntime(env, 'local', fileURLToPath(new URL('../web-chat/', import.meta.url)))
      const chat = await runCli(['run', '.', '--json', ...(persist ? ['--persist'] : [])], env, {cwd: fileURLToPath(new URL('../web-chat/', import.meta.url)), signal})
      assert.equal(chat.code, 0, chat.errors)
      const {id, url} = JSON.parse(chat.output)
      assert.match(url, /^http:\/\/[a-f0-9]{48}\.apps\.localhost:\d+\/$/)
      const listed = await runCli(['session', 'list', '--json'], env, {signal})
      assert.ok(JSON.parse(listed.output).items.some(item => item.id === id && item.persist === persist))
      const page = await browser.newPage(persist ? {viewport: {width: 390, height: 844}, deviceScaleFactor: 1.5, colorScheme: 'dark'} : {})
      const errors = []
      page.on('pageerror', error => errors.push(error.message))
      try {
        // Lose the first acknowledgement after the runtime has accepted the input.
        const inputRequests = []
        if (!persist) {
          page.on('request', request => {
            if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/input') &&
              request.headers()['content-type'] === 'application/json') inputRequests.push(request.postDataJSON().requestId)
          })
          await page.addInitScript(() => {
            const send = window.fetch
            let drop = true
            window.fetch = async (input, options) => {
              const response = await send(input, options)
              if (drop && response.ok && options?.method === 'POST' && new URL(response.url).pathname.endsWith('/input')
                && typeof options.body === 'string' && JSON.parse(options.body).value === '**hello**') {
                drop = false
                await response.body?.cancel()
                throw new TypeError('Connection closed after accepting input')
              }
              return response
            }
          })
        }
        await page.goto(url)
        const access = new URLSearchParams(await page.locator('meta[name="berry-session"]').getAttribute('content'))
        assert.equal(access.get('session'), id)
        const send = async (message, expected, publication = false) => {
          await page.locator('textarea').fill(message)
          await page.getByRole('button', {name: 'Send', exact: true}).click()
          await page.waitForFunction(({expected, publication}) => {
            const entry = document.querySelector('article.assistant:last-child')
            return entry?.querySelector('[data-testid="message-bubble"]')?.textContent === expected
              || publication && Array.from(document.querySelectorAll('article.assistant .publication')).some(card => card.textContent.includes(expected))
          }, {expected, publication}, {timeout: 20000}).catch(async error => {
            throw new Error('Chat did not answer: ' + (await page.locator('#status').textContent()) + ' ' +
              (await page.locator('#messages').innerText()).slice(-800), {cause: error})
          })
        }
        await send('**hello**', 'hello')
        if (!persist) {
          assert.equal(await page.locator('textarea').inputValue(), '**hello**')
          await page.getByRole('button', {name: 'Send', exact: true}).click()
          await page.waitForFunction(() => document.querySelector('textarea').value === '')
          assert.ok(inputRequests[0])
          assert.deepEqual(inputRequests, [inputRequests[0], inputRequests[0]])
          assert.equal(await page.locator('article.user').count(), 1)
        }
        assert.equal(await page.locator('article.assistant strong').textContent(), 'hello')
        // Node and Chromium address the same app host with the same private
        // link. Resolve the launcher's per-app localhost name on loopback.
        const dispatcher = new Agent({connect: {family: 4, lookup: (_host, _options, found) => found(null, '127.0.0.1', 4)}})
        resources.defer(() => dispatcher.close())
        const client = new Berry({url: new URL(url).origin + '/.berry', token: access.get('token')}, undefined,
          (input, init) => fetch(input, {...init, dispatcher}))
        assert.equal((await client.readSession(id, signal)).id, id)
        await assert.rejects(client.history.readEntries(id, {limit: 1}, signal))
        if (persist) {
          const source = new URL('../web-chat/', import.meta.url)
          const updated = join(profile, 'examples', 'updated-chat')
          await cp(source, updated, {recursive: true})
          // Change only the terminal return. Preserve the original relative dependency graph.
          const manifest = JSON.parse(await readFile(join(updated, 'berry.json'), 'utf8'))
          for (const path of Object.values(manifest.dependencies)) {
            await cp(new URL(path, source), join(updated, path), {recursive: true})
          }
          const main = join(updated, 'MAIN.mjs')
          const original = await readFile(main, 'utf8')
          const updatedSource = original.replace('if (!reply) return null', "if (!reply) return 'Private return value'")
          assert.notEqual(updatedSource, original)
          await writeFile(main, updatedSource)
          await selectRuntime(env, 'local', updated)
          const next = await runCli(['run', '.', '--persist', '--json'], env, {cwd: updated, signal})
          assert.equal(next.code, 0, next.errors)
          const replacement = JSON.parse(next.output)
          assert.notEqual(new URL(replacement.url).origin, new URL(url).origin)
          assert.notEqual(replacement.id, id)
          const refused = await page.evaluate(async ({other, token}) =>
            (await fetch('/.berry/sessions/' + encodeURIComponent(other), {headers: {authorization: 'Bearer ' + token}})).status,
            {other: replacement.id, token: access.get('token')})
          assert.equal(refused, 403)
          const finished = await browser.newPage()
          try {
            // The session owns the browser origin. Deliver the outcome to an attached view.
            await Promise.all([
              finished.waitForResponse(response => response.headers()['content-type']?.includes('text/event-stream')),
              finished.goto(replacement.url),
            ])
            await finished.getByRole('textbox', {name: 'Message'}).fill('End this chat')
            await finished.getByRole('button', {name: 'Send', exact: true}).click()
            await finished.getByText('Session completed.', {exact: true}).waitFor()
            assert.deepEqual(await finished.locator('article.assistant').getByTestId('message-bubble').allTextContents(), ['Goodbye.'])
            const result = await runCli(['session', 'read', replacement.id, '--json'], env, {signal})
            assert.equal(result.code, 0, result.errors)
            assert.deepEqual(JSON.parse(result.output).call.outcome, {status: 'completed', value: 'Private return value'})
          } finally {await finished.close()}
          await page.reload()
          await page.locator('article.assistant').getByTestId('message-bubble').first().waitFor()
        }
        await send('again', 'hello / again')
        // Exercise both arrival orders through the composer and the same
        // pending read. The controlled worker waits for clarification in one run.
        const draft = page.getByRole('textbox', {name: 'Message'})
        const submit = page.getByRole('button', {name: 'Send', exact: true})
        await draft.fill(persist ? 'Prepare a report' : 'Prepare a report after clarification')
        await submit.click()
        await page.getByText('Preparing report', {exact: true}).waitFor()
        if (persist) await page.getByText('Report for all months.', {exact: true}).waitFor()
        else {
          await draft.fill('April only')
          await Promise.all([
            page.waitForResponse(response => response.request().method() === 'POST' &&
              new URL(response.url()).pathname.endsWith('/input') && response.ok()),
            submit.click(),
          ])
          await writeFile(join(reportGate, 'accepted'), '')
          await page.getByText('April only', {exact: true}).waitFor()
          await page.getByText('Report for April.', {exact: true}).waitFor()
          assert.equal(await page.getByText('Report for all months.', {exact: true}).count(), 0)
        }
        const upload = (name, content) => ({name, mimeType: 'text/plain', buffer: Buffer.from(content)})
        const picker = page.locator('input[type=file]')
        const strip = page.getByTestId('composer-attachments')
        const extra = Array.from({length: 8}, (_, i) => upload('unused-' + i + '.txt', 'extra'))
        const message = page.getByRole('textbox', {name: 'Message'})
        await message.focus()
        const composer = await page.locator('[data-composer]').boundingBox()
        const edge = {x: Math.ceil(composer.x + composer.width), y: Math.floor(composer.y + composer.height / 2), width: 3, height: 4}
        const pixels = clip => page.screenshot({clip})
        const ground = await pixels({...edge, x: edge.x + 6})
        assert.deepEqual(await pixels(edge), ground, 'The focus ring stays inside the composer')
        const choosing = page.waitForEvent('filechooser')
        await page.getByRole('button', {name: 'Attach files'}).click()
        await (await choosing).setFiles(extra)
        await strip.getByRole('button', {name: 'Open unused-0.txt'}).waitFor()
        assert.deepEqual(await pixels(edge), ground, 'Opening the attachment row leaves the outer edge clean')
        assert.ok(await strip.evaluate(el => el.scrollWidth > el.clientWidth))
        const sendFits = await page.getByRole('button', {name: 'Send', exact: true}).evaluate(el =>
          document.documentElement.scrollWidth === innerWidth && el.getBoundingClientRect().right <= innerWidth)
        assert.ok(sendFits, 'The attachment strip scrolls inside the composer and Send stays on screen')
        const preview = await strip.getByRole('button', {name: 'Open unused-0.txt'}).boundingBox()
        const remove = await strip.getByRole('button', {name: 'Remove unused-0.txt'}).boundingBox()
        assert.ok(preview.width === preview.height && remove.x >= preview.x + preview.width / 2
          && remove.x + remove.width <= preview.x + preview.width && remove.y >= preview.y
          && remove.y + remove.height <= preview.y + preview.height / 2, 'Remove is inside the upper-right corner of the square tile')
        for (const file of extra.reverse()) await strip.getByRole('button', {name: 'Remove ' + file.name}).click()
        await strip.waitFor({state: 'detached'})
        assert.deepEqual(await pixels(edge), ground, 'Removing the last attachment leaves the outer edge clean')
        await picker.setInputFiles(upload('notes.txt', 'The train leaves at 10:42.'))
        await send('Read my notes', 'The train leaves at 10:42.')
        await picker.setInputFiles([upload('first.txt', 'one'), upload('second.txt', 'two')])
        await send('', 'first.txt, second.txt')
        const clip = await readFile(new URL('../../tests/fixtures/attachment.mp4', import.meta.url))
        await picker.setInputFiles({name: 'clip.mp4', mimeType: 'video/mp4', buffer: clip})
        await send('', 'clip.mp4')
        const openVideo = page.locator('article.user').getByRole('button', {name: 'Open clip.mp4'})
        await openVideo.click()
        await page.waitForFunction(() => {
          const video = document.querySelector('dialog video')
          return video?.controls && video.videoWidth === 128 && video.videoHeight === 72
        }, undefined, {timeout: 20000}).catch(async error => {
          const dialog = page.getByRole('dialog')
          throw new Error('Video preview failed: ' + await dialog.innerText(), {cause: error})
        })
        await page.keyboard.press('Escape')
        await page.getByRole('dialog').waitFor({state: 'detached'})
        assert.ok(await openVideo.evaluate(button => button === document.activeElement))
        const jpeg = await page.screenshot({type: 'jpeg', scale: 'css', clip: {x: 0, y: 0, width: 32, height: 32}})
        await picker.setInputFiles([
          {name: 'sample.jpg', mimeType: 'image/jpeg', buffer: jpeg},
          {name: 'opaque.bin', mimeType: 'application/octet-stream', buffer: Buffer.from([0, 255])},
        ])
        const image = {name: 'Open sample.jpg'}
        await page.getByTestId('composer-attachments').getByRole('button', image).click()
        await page.getByRole('dialog').getByRole('img', {name: 'sample.jpg'}).waitFor()
        await page.getByRole('button', {name: 'Close sample.jpg'}).click()
        const originalRequest = page.waitForRequest(request => new URL(request.url()).pathname.endsWith('/file'))
        await send('Inspect mixed attachments', JSON.stringify({digest: createHash('sha256').update(jpeg).digest('hex'), omitted: ['application/octet-stream']}))
        const ref = new URL((await originalRequest).url()).searchParams.get('ref')
        for await (const event of client.streamSessionEvents(id, {includeInput: true}, signal)) {
          if (!event.position) continue
          await assert.rejects(client.history.readFile({sessionId: id, position: event.position, ref}, signal), /not supplied at this history position/)
          break
        }
        await picker.setInputFiles(fileURLToPath(new URL('../../tests/fixtures/documents/report.docx', import.meta.url)))
        await send('Open the Word document body', 'sha256:dc37a0242328d339c460f76390999a9b57f2028c3a0f9d1ff06541778ecc2f8c')
        await send('Make a checklist', 'Pack a bag', true)
        const checkbox = page.frameLocator('article iframe').getByRole('checkbox', {name: 'Pack a bag'})
        await checkbox.check()
        assert.equal(await checkbox.isChecked(), true)
        const appearance = page.frameLocator('article iframe').locator('html')
        for (const colorScheme of ['dark', 'light']) {
          await page.emulateMedia({colorScheme})
          await page.frameLocator('article iframe').locator(colorScheme === 'dark' ? ':root.dark' : ':root[data-inline=true]:not(.dark)').waitFor()
          assert.equal(await appearance.evaluate(root => getComputedStyle(root).getPropertyValue('--berry-spacing')),
            await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--berry-spacing')))
          assert.equal(await checkbox.isChecked(), true)
        }
        await appearance.evaluate(async root => {
          const matchesHeight = () => Math.ceil(root.ownerDocument.body.getBoundingClientRect().height) === innerHeight
          for (let i = 0; i < 60 && !matchesHeight(); i++) await new Promise(requestAnimationFrame)
          if (!matchesHeight()) throw new Error('The publication viewport must fit the form')
        })
        await page.reload()
        await checkbox.waitFor()
        assert.equal(await page.locator('article.user').getByText('notes.txt', {exact: true}).count(), 1)
        assert.equal(await page.locator('article.user').getByText(/^unused-\d+\.txt$/).count(), 0)
        const gallery = page.locator('article.user').getByTestId('attachment-gallery')
        await page.waitForFunction(() => document.querySelector('article.user img[alt="sample.jpg"]')?.naturalWidth === 32)
        await gallery.getByRole('button', image).click()
        const original = page.waitForEvent('download')
        await page.getByRole('dialog').getByRole('button', {name: 'Download original'}).click()
        const downloaded = await original
        assert.equal(downloaded.suggestedFilename(), 'sample.jpg')
        assert.deepEqual(await readFile(await downloaded.path()), jpeg)
        await page.getByRole('button', {name: 'Close sample.jpg'}).click()
        assert.deepEqual(await gallery.filter({hasText: 'first.txt'}).getByTestId('file-attachment').evaluateAll(cards => cards.map(card => card.getAttribute('aria-label'))), ['Open first.txt', 'Open second.txt'])
        await send('End this chat', 'Goodbye.')
        await page.getByRole('button', {name: 'Attach files'}).and(page.locator(':disabled,[aria-disabled="true"]')).waitFor()
        assert.deepEqual(errors, [])
        client.dispose()
        console.log('web-chat passed (' + (persist ? 'saved with reload' : 'memory') + ', shared CLI session)')
      } finally {await page.close()}
    }
  }
} finally {await resources.disposeAsync()}
