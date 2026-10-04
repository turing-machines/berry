import assert from 'node:assert/strict'
import {developmentOutcome} from '../scenarios/agent-builder/deliver.ts'
import {readFile} from 'node:fs/promises'
import {setTimeout as delay} from 'node:timers/promises'
import type {DesktopSession} from '../windows/session.ts'
import {presentationDocument} from './presentation-document.ts'
import {manualPresentationNotes, validatePresentationDocuments, type PresentationReport} from '../graders/presentations.ts'

export default async function run(session: DesktopSession, input: {goal: string}) {
  const report: PresentationReport = {status: 'failed', stage: 'setup', actions: [], documents: {}}
  const {expect, signal} = session
  const remaining = () => Math.max(1, session.deadline - Date.now())
  // An absent control or a stalled request fails its own step with the locator named,
  // instead of consuming the whole trial allowance in silence.
  const within = (ms: number) => Math.min(remaining(), ms)
  const controls = 120000, inference = 600000
  try {
    await session.connectLocal()
    report.stage = 'developer'
    await session.page.getByRole('button', {name: 'Agents', exact: true}).click()
    await session.page.getByRole('button', {name: 'Open Agent Builder', exact: true}).click()
    const composer = session.page.getByRole('textbox', {name: 'Message', exact: true})
    await composer.fill(input.goal)
    await composer.press('Enter')
    const developer = (await session.api.instances(signal)).find(instance => instance.name === 'agent_builder')
    assert.ok(developer, 'Developer instance is missing')
    let work: {outcome?: {status: string; content?: unknown} | null} | undefined
    for (;;) {
      signal.throwIfAborted()
      // The conversation owns its direct develop and resume calls. Inspect that
      // fixed frame while waiting, not the entire growing descendant trajectory.
      // Long work passes through checkpoints; the last continuation's result is
      // the development's.
      const view = await session.api.inspect(developer.executionId, signal)
      const outcome = developmentOutcome(view.calls)
      if (outcome && view.status === 'idle') { work = {outcome}; break }
      assert.equal(view.outcome, null, 'Developer terminated before reporting work')
      await delay(2000, undefined, {signal})
    }
    await session.evidence.json('presentation/developer', {work, calls: await session.api.calls(developer.executionId, signal)})
    // Acceptance is graded separately. A retained runnable candidate must still
    // face the product checks when its independent development review refuses.
    report.stage = 'delivery'
    const services = await session.api.resource('services', signal) as {items: {id: string; name: string; driver: string; status: string; observation?: {url?: string}; configuration: {recipient?: unknown}}[]}
    await session.evidence.json('presentation/services', services)
    const running = services.items.filter(service => service.status === 'running' && service.observation?.url)
    if (running.length !== 1) {
      report.error = `Application delivery failed: expected one running application service, observed ${running.length}. See the retained development result and service inventory.`
      return
    }
    const service = running[0]!
    assert.equal(service.driver, 'process')
    assert.ok(service.configuration.recipient, 'Application process has no native recipient')
    report.service = {id: service.id, driver: service.driver}
    await session.evidence.json('presentation/service', service)
    const open = async () => {
      await session.page.getByRole('button', {name: 'My work', exact: true}).click()
      await session.page.getByRole('button', {name: 'Apps & tools', exact: true}).click()
      await session.page.getByTestId('service-' + service.id).getByRole('button', {name: 'Open ' + service.name, exact: true}).click()
      const frame = session.page.frameLocator(`iframe[title=${JSON.stringify(service.name)}]`)
      await expect(frame.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable({timeout: within(controls)})
      return frame
    }
    let frame = await open()
    const action = async (name: string, inference: boolean, execute: () => Promise<void>) => {
      report.stage = name
      const record = {name, inference, started: Date.now(), ended: 0}
      report.actions.push(record)
      try {await execute()} finally {record.ended = Date.now()}
    }
    const download = async (name: string) => {
      const button = frame.getByRole('button', {name: 'Export PPTX', exact: true})
      await expect(button).toBeEnabled({timeout: within(controls)})
      const pending = session.page.waitForEvent('download', {timeout: 60000})
      await button.click()
      const exported = await pending
      assert.equal(await exported.failure(), null)
      const path = await exported.path()
      assert.ok(path)
      const bytes = await readFile(path)
      await session.evidence.save('presentation/' + name + '.pptx', bytes, 'application/vnd.openxmlformats-officedocument.presentationml.presentation')
      report.documents[name] = await presentationDocument(session.page, bytes, signal)
      await session.evidence.save('presentation/' + name + '.png', await session.page.screenshot(), 'image/png')
    }
    const select = (number: number) => frame.getByRole('button', {name: 'Slide ' + number, exact: true}).click()
    const send = async (text: string) => {
      await frame.getByRole('textbox', {name: 'Message', exact: true}).fill(text)
      await frame.getByRole('button', {name: 'Send', exact: true}).click()
    }
    await action('create', true, async () => {
      await send('Create a new presentation with exactly eight slides for a fictional neighborhood orchard launch. The audience is local volunteers. Include the purpose, audience, activities, a timeline, a sample budget clearly marked as fictional, risks, volunteer roles and next steps. Write useful presenter notes for every slide. Use your judgment and create it now without clarification.')
      await expect(frame.getByRole('button', {name: 'Slide 8', exact: true})).toBeVisible({timeout: within(inference)})
      await download('created')
    })
    await action('manual', false, async () => {
      await select(1)
      const title = frame.getByRole('textbox', {name: 'Slide title', exact: true})
      await title.fill('Human title retained')
      await title.press('Tab')
      await expect(title).toHaveValue('Human title retained')
      await expect(frame.getByRole('button', {name: 'Export PPTX', exact: true})).toBeEnabled({timeout: within(controls)})
      await select(3)
      const notes = frame.getByRole('textbox', {name: 'Speaker notes', exact: true})
      await notes.fill(manualPresentationNotes)
      await notes.press('Tab')
      await expect(notes).toHaveValue(manualPresentationNotes)
      await download('manual')
    })
    await action('edit', true, async () => {
      await select(3)
      await send('Change only the selected slide title to exactly: A better launch plan. Keep its other content and all other slides unchanged, including my manual edits. Apply the change now.')
      await expect(frame.getByRole('textbox', {name: 'Slide title', exact: true})).toHaveValue('A better launch plan', {timeout: within(inference)})
      await download('edited')
    })
    await action('undo-redo', false, async () => {
      await frame.getByRole('button', {name: 'Undo', exact: true}).click()
      await download('undo')
      await frame.getByRole('button', {name: 'Redo', exact: true}).click()
      await download('redo')
    })
    await action('reload', false, async () => {
      await session.page.reload()
      await session.attachLocal()
      frame = await open()
      await download('reload')
    })
    await action('restart', false, async () => {
      await session.close()
      await session.launch()
      await session.attachLocal()
      frame = await open()
      await download('restart')
    })
    await action('resume', true, async () => {
      await select(4)
      await send('Change only the selected slide title to exactly: Ready after restart. Keep every other field and every other slide unchanged. Apply the edit now.')
      await expect(frame.getByRole('textbox', {name: 'Slide title', exact: true})).toHaveValue('Ready after restart', {timeout: within(inference)})
      await download('resumed')
    })
    report.stage = 'validation'
    validatePresentationDocuments(report.documents)
    report.status = 'passed'; report.stage = 'complete'
  } catch (error) {
    report.error = error instanceof Error ? error.message : String(error)
    throw error
  } finally {
    await session.evidence.json('presentation/report', report)
  }
}
