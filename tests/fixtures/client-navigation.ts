import type {Page as ClientPage} from '../../clients/app/node_modules/playwright-core/index.js'
import type {Page as HarnessPage} from 'playwright-core'

type Page = ClientPage | HarnessPage

export async function allAgents(page: Page) {
  await page.getByRole('button', {name: 'Home', exact: true}).click()
  await page.getByRole('button', {name: 'All agents', exact: true}).click()
}

export async function history(page: Page) {
  await page.getByRole('button', {name: 'Home', exact: true}).click()
  await page.getByRole('button', {name: 'History', exact: true}).click()
}

export async function options(page: Page) {
  await page.getByRole('button', {name: 'More options', exact: true}).click()
}

// Select an existing view; this helper cannot launch a replacement instance.
export async function switchTo(page: Page, title: string) {
  await page.getByTestId('taskbar').waitFor()
  const entry = page.getByTestId('taskbar').getByRole('button', {name: `Switch to ${title}`, exact: true})
  if (await entry.isVisible()) await entry.click()
  else {
    await page.getByRole('button', {name: /^(All open|Open)$/}).click()
    await page.getByRole('dialog', {name: 'Open agents & tools', exact: true}).getByRole('button', {name: `Switch to ${title}`, exact: true}).click()
  }
}

export async function startupView(page: Page) {
  await page.getByRole('button', {name: 'Home', exact: true}).waitFor()
  await page.getByTestId('taskbar').getByRole('button', {name: /^Switch to /}).first().click()
}
