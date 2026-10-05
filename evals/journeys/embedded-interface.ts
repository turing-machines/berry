import {history} from '../../tests/fixtures/client-navigation.ts'
import type {DesktopSession} from '../windows/session.ts'

export default async function run(session: DesktopSession) {
  const {page, expect} = session
  await history(page)
  await page.getByRole('button', {name: 'Tools', exact: true}).click()
  await page.getByTestId('service-service:frame-witness').getByRole('button', {name: 'Open Embedding witness', exact: true}).click()
  const alert = page.getByRole('alert').filter({hasText: 'This interface could not open'})
  await expect(alert).toBeVisible()
  const blocked = await alert.innerText()
  await session.evidence.save('embedded-blocked.png', await page.screenshot(), 'image/png')
  await session.api.resource('services', session.signal, {allow: true})
  await page.getByRole('button', {name: 'Retry interface', exact: true}).click()
  const frame = page.frameLocator('iframe[title="Embedding witness"]')
  await expect(frame.getByRole('heading', {name: 'Embedded application ready', exact: true})).toBeVisible()
  await expect(alert).toHaveCount(0)
  await session.evidence.save('embedded-recovered.png', await page.screenshot(), 'image/png')
  await session.evidence.json('embedded-interface', {blocked, recovered: true})
}
