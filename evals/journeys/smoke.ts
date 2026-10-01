import type {DesktopSession} from '../windows/session.ts'

export default async function run(session: DesktopSession) {
  const {page, expect} = session
  const composer = page.getByRole('textbox', {name: 'Message', exact: true})
  await expect(composer).toBeEditable()
  await composer.fill('READY'); await composer.press('Enter')
  const answer = page.getByText('assistant: READY', {exact: true})
  await expect(answer).toBeVisible()
  await composer.fill('Retained draft')
  const opened = session.app.waitForEvent('window')
  await page.getByRole('button', {name: 'Open in new window', exact: true}).click()
  const child = await opened
  await expect(child.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable()
  await expect(child.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('')
  await expect(child.getByRole('button', {name: 'Agents', exact: true})).toHaveCount(0)
  await expect(child.getByText('assistant: READY', {exact: true})).toBeVisible()
  await child.close()
  await expect(composer).toHaveValue('Retained draft')
  await session.evidence.json('result', {answer: await answer.innerText(), isolatedDraft: await composer.inputValue() === 'Retained draft',
    instances: (await session.api.instances(session.signal)).length})
}
